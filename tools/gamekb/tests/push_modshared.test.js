'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../../..');
const scriptPath = path.join(repoRoot, 'suite', 'tools', 'push_modshared.ps1');

let paramBlockVerified = false;

function assertScriptAstAndParams() {
  const escapedPath = scriptPath.replace(/'/g, "''");
  const psCmd = [
    '$tokens = $null; $errors = $null;',
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${escapedPath}', [ref]$tokens, [ref]$errors);`,
    'if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
    "if (-not $ast.ParamBlock) { Write-Error 'Missing top-level param() block'; exit 2 }",
    "$hasCmdletBinding = @($ast.ParamBlock.Attributes | Where-Object { $_.TypeName.Name -ieq 'CmdletBinding' }).Count -gt 0;",
    "if (-not $hasCmdletBinding) { Write-Error 'Missing [CmdletBinding()] attribute'; exit 3 }",
    '$paramNames = @($ast.ParamBlock.Parameters | ForEach-Object { $_.Name.VariablePath.UserPath });',
    "foreach ($req in @('CopyOnly', 'Root', 'Source')) {",
    "  if ($paramNames -notcontains $req) { Write-Error ('Missing parameter: ' + $req); exit 4 }",
    '}',
  ].join(' ');
  const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `PS 5.1 AST / ParamBlock 校验失败: ${res.stderr}\n${res.stdout}`);
  paramBlockVerified = true;
}

function runPushModShared(args) {
  if (!paramBlockVerified) {
    assertScriptAstAndParams();
  }
  return spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath, ...args],
    { encoding: 'utf8' }
  );
}

function runGit(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function initGitRepo(dir, files) {
  fs.mkdirSync(dir, { recursive: true });
  runGit(dir, ['init']);
  runGit(dir, ['config', 'user.name', 'Test User']);
  runGit(dir, ['config', 'user.email', 'test@example.com']);
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
  runGit(dir, ['add', '-A']);
  runGit(dir, ['commit', '-m', 'init']);
}

test('push_modshared.ps1 纯 ASCII 且通过 PS 5.1 AST 语法解析及 ParamBlock 合约校验', () => {
  const buf = fs.readFileSync(scriptPath);
  for (let i = 0; i < buf.length; i++) {
    assert.ok(buf[i] < 0x80, `发现非 ASCII 字节 0x${buf[i].toString(16)} at offset ${i}`);
  }

  assertScriptAstAndParams();
});

test('-CopyOnly 模式镜像 CleanMod、跳过 DirtyMod、忽略无引用仓且排除 game-contract.json', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'push-modshared-test-'));
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const srcDir = path.join(tmpRoot, 'suite', 'ModShared');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'WelcomeTip.cs'), '// v2 updated\n', 'utf8');
  fs.writeFileSync(path.join(srcDir, 'game-contract.json'), '{"contract":1}\n', 'utf8');

  const cleanRepo = path.join(tmpRoot, 'CleanMod');
  initGitRepo(cleanRepo, {
    'SurvivalLog.CleanMod/SurvivalLog.CleanMod.csproj':
      '<Project><ItemGroup><Compile Include="..\\ModShared\\WelcomeTip.cs" /></ItemGroup></Project>\n',
    'ModShared/WelcomeTip.cs': '// v1\n',
  });
  const cleanHeadBefore = runGit(cleanRepo, ['rev-parse', 'HEAD']);

  const dirtyRepo = path.join(tmpRoot, 'DirtyMod');
  initGitRepo(dirtyRepo, {
    'SurvivalLog.DirtyMod/SurvivalLog.DirtyMod.csproj':
      '<Project><ItemGroup><Compile Include="../ModShared/WelcomeTip.cs" /></ItemGroup></Project>\n',
    'ModShared/WelcomeTip.cs': '// v1\n',
  });
  fs.writeFileSync(path.join(dirtyRepo, 'ModShared', 'WelcomeTip.cs'), '// dirty local edit\n', 'utf8');

  const otherRepo = path.join(tmpRoot, 'OtherMod');
  initGitRepo(otherRepo, {
    'SurvivalLog.OtherMod/SurvivalLog.OtherMod.csproj':
      '<Project><ItemGroup><Compile Include="Plugin.cs" /></ItemGroup></Project>\n',
    'SurvivalLog.OtherMod/Plugin.cs': '// other\n',
  });

  const res = runPushModShared(['-CopyOnly', '-Root', tmpRoot, '-Source', srcDir]);

  assert.equal(res.status, 0, `期望 exit 0，实际 ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.equal(
    fs.readFileSync(path.join(cleanRepo, 'ModShared', 'WelcomeTip.cs'), 'utf8'),
    '// v2 updated\n',
    'CleanMod\\ModShared\\WelcomeTip.cs 应更新为新内容'
  );
  assert.equal(
    runGit(cleanRepo, ['rev-parse', 'HEAD']),
    cleanHeadBefore,
    '-CopyOnly 不得在 CleanMod 产生新 commit'
  );
  assert.equal(
    runGit(cleanRepo, ['diff', '--cached', '--name-only']),
    '',
    '-CopyOnly 不得在 CleanMod 执行 git add'
  );
  assert.equal(
    fs.readFileSync(path.join(dirtyRepo, 'ModShared', 'WelcomeTip.cs'), 'utf8'),
    '// dirty local edit\n',
    'DirtyMod\\ModShared\\WelcomeTip.cs 不得被覆盖'
  );
  assert.match(res.stdout, /DIRTY_SKIP:\s*DirtyMod/);
  assert.match(res.stdout, /copied:\s*1\b/);
  assert.match(res.stdout, /up to date:\s*0\b/);
  assert.match(res.stdout, /dirty_skipped:\s*1\b/);
  assert.match(res.stdout, /failed:\s*0\b/);
  assert.equal(
    fs.existsSync(path.join(otherRepo, 'ModShared')),
    false,
    'OtherMod 不引用 ModShared，不应创建 ModShared'
  );
  assert.equal(
    fs.existsSync(path.join(cleanRepo, 'ModShared', 'game-contract.json')),
    false,
    'game-contract.json 应被 /XF 排除，不得复制到 CleanMod'
  );
});

test('动态发现函数在真实工作区发现 >= 20 个 ModShared 引用仓且只读无副作用', () => {
  const psCmd = [
    '$tokens = $null; $errors = $null;',
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile('${scriptPath.replace(/'/g, "''")}', [ref]$tokens, [ref]$errors);`,
    '$fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq "Get-ModSharedConsumerRepos" }, $false) | Select-Object -First 1;',
    'if (-not $fn) { Write-Error "Get-ModSharedConsumerRepos not found"; exit 2 }',
    '. ([scriptblock]::Create($fn.Extent.Text));',
    `$repos = @(Get-ModSharedConsumerRepos -RootDir '${repoRoot.replace(/'/g, "''")}');`,
    '$repos -join "`n"',
  ].join(' ');

  const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `调用 Get-ModSharedConsumerRepos 失败: ${res.stderr}\n${res.stdout}`);

  const repos = res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  assert.ok(repos.length >= 20, `期望发现 >= 20 个仓，实际 ${repos.length}: ${repos.join(', ')}`);
  for (const excluded of ['suite', 'survivallog-skills', 'survivallog-workshop-mods']) {
    assert.equal(repos.includes(excluded), false, `不应包含排除目录: ${excluded}`);
  }
  for (const expected of ['ModCenter', 'FridgeChill', 'AircraftCarrier']) {
    assert.ok(repos.includes(expected), `应包含活跃 ModShared 仓: ${expected}`);
  }
  for (const nonConsumer of ['CodexHint', 'CookQueue']) {
    assert.equal(repos.includes(nonConsumer), false, `不应包含未引用 ModShared 的仓: ${nonConsumer}`);
  }
});

test('-CopyOnly 对已同步仓报告 up to date 并保留目标仓既有 game-contract.json', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'push-modshared-uptodate-'));
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const srcDir = path.join(tmpRoot, 'suite', 'ModShared');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'WelcomeTip.cs'), '// v2\n', 'utf8');

  const upRepo = path.join(tmpRoot, 'UpToDateMod');
  initGitRepo(upRepo, {
    'SurvivalLog.UpToDateMod/SurvivalLog.UpToDateMod.csproj':
      '<Project><ItemGroup><Compile Include="..\\ModShared\\WelcomeTip.cs" /></ItemGroup></Project>\n',
    'ModShared/WelcomeTip.cs': '// v2\n',
    'ModShared/game-contract.json': '{"localOnly":true}\n',
  });

  const res = runPushModShared(['-CopyOnly', '-Root', tmpRoot, '-Source', srcDir]);

  assert.equal(res.status, 0, `期望 exit 0，实际 ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  assert.match(res.stdout, /up to date:\s*UpToDateMod/);
  assert.match(res.stdout, /copied:\s*0\b/);
  assert.match(res.stdout, /up to date:\s*1\b/);
  assert.match(res.stdout, /dirty_skipped:\s*0\b/);
  assert.match(res.stdout, /failed:\s*0\b/);
  assert.equal(
    fs.readFileSync(path.join(upRepo, 'ModShared', 'game-contract.json'), 'utf8'),
    '{"localOnly":true}\n',
    '目标仓既有 game-contract.json 应被保留'
  );
});

test('robocopy 失败时计入 failed: 1 并以非零退出码终止', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'push-modshared-robofail-'));
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const srcDir = path.join(tmpRoot, 'suite', 'ModShared');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(path.join(srcDir, 'WelcomeTip.cs'), '// v2\n', 'utf8');

  // Target ModShared is a committed regular file, blocking directory mirroring (robocopy exit >= 8).
  const blockedRepo = path.join(tmpRoot, 'BlockedMod');
  initGitRepo(blockedRepo, {
    'SurvivalLog.BlockedMod/SurvivalLog.BlockedMod.csproj':
      '<Project><ItemGroup><Compile Include="../ModShared/WelcomeTip.cs" /></ItemGroup></Project>\n',
    ModShared: 'blocking file\n',
  });

  const res = runPushModShared(['-CopyOnly', '-Root', tmpRoot, '-Source', srcDir]);

  assert.notEqual(res.status, 0, `robocopy 失败时必须非零退出，实际 exit ${res.status}\nstdout:\n${res.stdout}`);
  assert.match(res.stdout, /ROBOCOPY FAIL \(\d+\):\s*BlockedMod/);
  assert.match(res.stdout, /failed:\s*1\b/);
});

test('-Source 校验拒绝非目录路径并容忍含空格目录的尾部斜杠', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'push-modshared-src check-'));
  t.after(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  const srcDir = path.join(tmpRoot, 'suite dir', 'ModShared');
  fs.mkdirSync(srcDir, { recursive: true });
  const srcFile = path.join(srcDir, 'WelcomeTip.cs');
  fs.writeFileSync(srcFile, '// v2 trimmed\n', 'utf8');

  const okRepo = path.join(tmpRoot, 'SpaceMod');
  initGitRepo(okRepo, {
    'SurvivalLog.SpaceMod/SurvivalLog.SpaceMod.csproj':
      '<Project><ItemGroup><Compile Include="../ModShared/WelcomeTip.cs" /></ItemGroup></Project>\n',
    'ModShared/WelcomeTip.cs': '// v1\n',
  });

  const badRes = runPushModShared(['-CopyOnly', '-Root', tmpRoot, '-Source', srcFile]);
  assert.notEqual(badRes.status, 0, `-Source 指向文件时必须报错退出，实际 ${badRes.status}`);
  assert.match(
    badRes.stderr,
    /ModShared source missing or not a directory/,
    `-Source 非目录应在 robocopy 前被 Container 校验拦截，实际 stderr:\n${badRes.stderr}`
  );

  const slashRes = runPushModShared(['-CopyOnly', '-Root', tmpRoot, '-Source', srcDir + '\\']);
  assert.equal(
    slashRes.status,
    0,
    `含空格 -Source 带尾部反斜杠应成功，实际 ${slashRes.status}\nstdout:\n${slashRes.stdout}\nstderr:\n${slashRes.stderr}`
  );
  assert.equal(
    fs.readFileSync(path.join(okRepo, 'ModShared', 'WelcomeTip.cs'), 'utf8'),
    '// v2 trimmed\n',
    '尾部斜杠裁剪后应成功镜像到 SpaceMod'
  );
});
