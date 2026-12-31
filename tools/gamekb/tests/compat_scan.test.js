'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const gamekbDir = path.resolve(__dirname, '..');
const contractEvalPath = path.join(gamekbDir, 'lib', 'contract_eval.js');
const workshopEvalPath = path.join(gamekbDir, 'lib', 'workshop_eval.js');
const compatScanPath = path.join(gamekbDir, 'compat_scan.js');

function writeText(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text, 'utf8');
}

function writeJsonFile(p, obj) {
  writeText(p, JSON.stringify(obj, null, 2) + '\n');
}

function hasUtf8Bom(filePath) {
  const buf = fs.readFileSync(filePath);
  return buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
}

function createBaseGameDir(root, hashes = { ga: 'aaa111', gm: 'bbb222' }) {
  const gameDir = path.join(root, 'game');
  writeText(path.join(gameDir, 'winhttp.dll'), 'stub');
  writeText(path.join(gameDir, 'doorstop_config.ini'), '[General]\nenabled=true\n');
  fs.mkdirSync(path.join(gameDir, 'dotnet'), { recursive: true });
  writeText(path.join(gameDir, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll'), 'stub');
  writeJsonFile(path.join(gameDir, 'BepInEx', 'interop', '.gamekb-stamp.json'), {
    gameAssemblySha256: hashes.ga,
    globalMetadataSha256: hashes.gm,
  });
  return gameDir;
}

function createBaseVerDir(root, name, opts = {}) {
  const verDir = path.join(root, 'gamekb', name);
  const hashes = opts.hashes || { ga: 'aaa111', gm: 'bbb222' };
  writeJsonFile(path.join(verDir, 'meta.json'), {
    buildid: opts.buildid || 27783103,
    runtime_assets_version: '1.3.26018',
    unity_version: opts.unityVersion ?? '6000.2.7f2',
    workshop_format_max: opts.formatMax ?? 23,
    workshop_api_max: opts.apiMax ?? 18,
    sha256: {
      'GameAssembly.dll': hashes.ga,
      'global-metadata.dat': hashes.gm,
    },
    partial: opts.partial ?? false,
  });
  if (!opts.skipTablesDone) {
    writeText(path.join(verDir, 'tables', '_DONE.txt'), 'ok\n');
  }
  writeText(path.join(verDir, 'il2cpp', 'dump.cs'), opts.dumpCs || '// Namespace: GameCore.HotUpdate\npublic class ConfigManager\n{\n}\n');
  fs.mkdirSync(path.join(verDir, 'webui', 'UI'), { recursive: true });
  fs.mkdirSync(path.join(verDir, 'diffs'), { recursive: true });
  return verDir;
}

function createBepInExMod(wsRoot, name, opts = {}) {
  const repoDir = path.join(wsRoot, name);
  const projDir = path.join(repoDir, `SurvivalLog.${name}`);
  const modSharedRef = opts.usesModShared
    ? '  <ItemGroup><Compile Include="..\\ModShared\\WelcomeTip.cs" /></ItemGroup>\n'
    : '';
  writeText(
    path.join(projDir, `SurvivalLog.${name}.csproj`),
    `<Project Sdk="Microsoft.NET.Sdk">\n${modSharedRef}</Project>\n`
  );
  writeText(path.join(projDir, 'Plugin.cs'), opts.csSource || `namespace SurvivalLog.${name} { public class Plugin {} }\n`);
  if (opts.contract) {
    writeJsonFile(path.join(projDir, 'game-contract.json'), opts.contract);
  }
  if (opts.releaseZips) {
    for (const z of opts.releaseZips) {
      writeText(path.join(repoDir, 'release', z), 'PKstub');
    }
  }
  if (opts.binDll) {
    writeText(path.join(projDir, 'bin', 'Release', `SurvivalLog.${name}.dll`), 'MZstub');
  }
  return { repoDir, projDir };
}

function initGitRepo(dir) {
  execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'core.autocrlf', 'false'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['add', '-A'], { cwd: dir, stdio: 'ignore' });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir, stdio: 'ignore' });
}

function buildMiniPeWithIl2Cpp(payloadBytes, slotFloat) {
  // Minimal valid PE with 1 section named "il2cpp" at rawPtr=0x200, virtAddr=0x1000
  const buf = Buffer.alloc(0x400, 0);
  buf.writeUInt32LE(0x80, 0x3c); // e_lfanew
  buf.write('PE\0\0', 0x80, 'latin1');
  buf.writeUInt16LE(1, 0x80 + 6); // NumberOfSections = 1
  buf.writeUInt16LE(0, 0x80 + 20); // SizeOfOptionalHeader = 0
  const secOff = 0x80 + 24;
  buf.write('il2cpp\0\0', secOff, 'latin1');
  buf.writeUInt32LE(0x200, secOff + 8); // VirtualSize
  buf.writeUInt32LE(0x1000, secOff + 12); // VirtualAddress
  buf.writeUInt32LE(0x200, secOff + 16); // SizeOfRawData
  buf.writeUInt32LE(0x200, secOff + 20); // PointerToRawData
  payloadBytes.copy(buf, 0x200);
  buf.writeFloatLE(slotFloat, 0x280); // slotRVA = 0x1080
  return buf;
}

test('测试 1（Gate 0）：partial 快照、interop SHA256 不匹配与注入链缺失均触发 PARTIAL_SCAN 并阻断 Pass 1 假绿', (t) => {
  const { runCompatScan } = require(compatScanPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-gate0-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const ws = path.join(tmp, 'ws');
  createBepInExMod(ws, 'AlphaMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });

  // 1a: interop SHA256 mismatch
  const gameDirBadStamp = createBaseGameDir(path.join(tmp, 'case1a'), { ga: 'OLD_HASH', gm: 'bbb222' });
  const verDir1a = createBaseVerDir(path.join(tmp, 'case1a'), '2026-12-30_27783103', {
    hashes: { ga: 'NEW_HASH', gm: 'bbb222' },
  });
  let abiCalled = false;
  const rep1a = runCompatScan({
    verDir: verDir1a,
    gameDir: gameDirBadStamp,
    workspace: ws,
    runAbiCheck: () => {
      abiCalled = true;
      return { target: '', dlls: [{ name: 'SurvivalLog.AlphaMod.dll', totalRefs: 1, unresolved: [] }] };
    },
  });
  assert.equal(rep1a.gate0.interopFresh, false);
  assert.equal(rep1a.gate0.partialScan, true);
  assert.equal(abiCalled, false, 'Pass 1 AbiCheck must NOT run when interop SHA256 mismatches');
  const alpha1a = rep1a.units.find((u) => u.name === 'AlphaMod');
  assert.notEqual(alpha1a.level, 'GREEN', 'stale interop must never yield false GREEN');
  assert.equal(alpha1a.level, 'BLOCK');
  const md1a = fs.readFileSync(path.join(verDir1a, 'compat_report.md'), 'utf8');
  assert.match(md1a, /PARTIAL_SCAN/);

  // 1b: meta.json.partial === true
  const gameDir1b = createBaseGameDir(path.join(tmp, 'case1b'));
  const verDir1b = createBaseVerDir(path.join(tmp, 'case1b'), '2026-12-30_27783103', { partial: true });
  const rep1b = runCompatScan({
    verDir: verDir1b,
    gameDir: gameDir1b,
    workspace: ws,
    runAbiCheck: () => ({ target: '', dlls: [{ name: 'SurvivalLog.AlphaMod.dll', totalRefs: 1, unresolved: [] }] }),
  });
  assert.equal(rep1b.gate0.partialScan, true);
  assert.equal(rep1b.gate0.snapshotComplete, false);
  const md1b = fs.readFileSync(path.join(verDir1b, 'compat_report.md'), 'utf8');
  assert.match(md1b, /PARTIAL_SCAN/);

  // 1c: Unity version changed triggers L3 on unitySensitive mod
  const wsUnity = path.join(tmp, 'ws-unity');
  createBepInExMod(wsUnity, 'TowerMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '', assets: { unitySensitive: true } },
  });
  const gameDir1c = createBaseGameDir(path.join(tmp, 'case1c'));
  const prevVer1c = createBaseVerDir(path.join(tmp, 'case1c'), '2026-12-25_27649819', { unityVersion: '6000.1.0f1' });
  const curVer1c = createBaseVerDir(path.join(tmp, 'case1c'), '2026-12-30_27783103', { unityVersion: '6000.2.7f2' });
  const rep1c = runCompatScan({
    verDir: curVer1c,
    prevVerDir: prevVer1c,
    gameDir: gameDir1c,
    workspace: wsUnity,
    runAbiCheck: () => ({ target: '', dlls: [{ name: 'SurvivalLog.TowerMod.dll', totalRefs: 1, unresolved: [] }] }),
  });
  assert.equal(rep1c.gate0.unityVersionChanged, true);
  const tower = rep1c.units.find((u) => u.name === 'TowerMod');
  assert.equal(tower.level, 'L3');
});

test('测试 2（§5.4 四条 L1→L3 硬升级红线）：逐条触发 L3，纯末尾追加可选参数保持 L1', () => {
  const { classifyAbiChange } = require(contractEvalPath);

  // Rule 1a: void -> bool
  const r1a = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Shop',
      member: 'BuyItem',
      expectedRet: 'void',
      reason: 'return-type-changed',
      actualCandidates: [{ sig: '(int)', ret: 'bool', hasThis: true, addedOptionalCount: 0, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    {}
  );
  assert.equal(r1a.level, 'L3');
  assert.equal(r1a.upgradedByRule, 'rule1_return_or_predicate');

  // Rule 1b: void -> int status code
  const r1b = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Shop',
      member: 'ApplyOrder',
      expectedRet: 'void',
      reason: 'return-type-changed',
      actualCandidates: [{ sig: '(int)', ret: 'int', hasThis: true, addedOptionalCount: 0, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    {}
  );
  assert.equal(r1b.level, 'L3');
  assert.equal(r1b.upgradedByRule, 'rule1_return_or_predicate');

  // Rule 1c: predicate name TryAddItem
  const r1c = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Bag',
      member: 'TryAddItem',
      expectedRet: 'bool',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(int,bool)', ret: 'bool', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    {}
  );
  assert.equal(r1c.level, 'L3');
  assert.equal(r1c.upgradedByRule, 'rule1_return_or_predicate');

  // Rule 2a: defaultValuesChanged
  const r2a = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.DropItemManager',
      member: 'DropItemFromBagAt',
      expectedRet: 'bool',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(int,bool)', ret: 'bool', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: true, insertedNonTrailing: false }],
    },
    null,
    {}
  );
  assert.equal(r2a.level, 'L3');
  assert.equal(r2a.upgradedByRule, 'rule2_default_or_non_trailing');

  // Rule 2b: insertedNonTrailing
  const r2b = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.DropItemManager',
      member: 'DropItemFromBagAt',
      expectedRet: 'bool',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(int,bool,string)', ret: 'bool', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: true }],
    },
    null,
    {}
  );
  assert.equal(r2b.level, 'L3');
  assert.equal(r2b.upgradedByRule, 'rule2_default_or_non_trailing');

  // Rule 3: Harmony target class adds <Fire>d__9 state machine
  const r3 = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Tower',
      member: 'Fire',
      expectedRet: 'void',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(int,bool)', ret: 'void', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    { changed: { 'GameCore.HotUpdate.Tower': { addedLines: [], removedLines: [], newStateMachines: ['<Fire>d__9'] } } },
    { hooks: [{ type: 'GameCore.HotUpdate.Tower', member: 'Fire', kind: 'harmony' }] }
  );
  assert.equal(r3.level, 'L3');
  assert.equal(r3.upgradedByRule, 'rule3_async_state_machine');

  // Rule 4a: hits contract hooks[]
  const r4a = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Tower',
      member: 'Charge',
      expectedRet: 'void',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(float,bool)', ret: 'void', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    { hooks: [{ type: 'GameCore.HotUpdate.Tower', member: 'Charge', kind: 'harmony' }] }
  );
  assert.equal(r4a.level, 'L3');
  assert.equal(r4a.upgradedByRule, 'rule4_contract_hook_or_chain');

  // Rule 4b: hits contract chains[]
  const r4b = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.PowerGrid',
      member: 'ConsumeStoredPower',
      expectedRet: 'void',
      reason: 'return-type-changed',
      actualCandidates: [{ sig: '(float)', ret: 'float', hasThis: true, addedOptionalCount: 0, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    { chains: ['FireDevice -> ConsumeStoredPower（仅依赖扣电副作用）'] }
  );
  assert.equal(r4b.level, 'L3');
  assert.equal(r4b.upgradedByRule, 'rule4_contract_hook_or_chain');

  // Pure trailing optional param added, none of 4 rules hit -> L1
  const cleanL1 = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.Battle.Logic.DropItemManager',
      member: 'DropItemFromBagAt',
      expectedRet: 'bool',
      reason: 'optional-param-added',
      actualCandidates: [{ sig: '(int,int,int,bool,bool)', ret: 'bool', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    { hooks: [], chains: [] }
  );
  assert.equal(cleanL1.level, 'L1');
  assert.equal(cleanL1.upgradedByRule, null);

  // Non-L1 reasons: static-mismatch (single cand -> L2), missing-member (0 cand -> L3)
  const smL2 = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.TrapManager',
      member: 'GetTrapHudStatus',
      expectedRet: 'int',
      reason: 'static-mismatch',
      actualCandidates: [{ sig: '(int)', ret: 'int', hasThis: false }],
    },
    null,
    {}
  );
  assert.equal(smL2.level, 'L2');

  const missL3 = classifyAbiChange(
    {
      kind: 'method',
      declaringType: 'GameCore.HotUpdate.PauseMgr',
      member: 'get__lastPauseStack',
      expectedRet: 'int',
      reason: 'missing-member',
      actualCandidates: [],
    },
    null,
    {}
  );
  assert.equal(missL3.level, 'L3');
});

test('测试 3（脏工作区门禁）：BepInEx 脏 .cs 产出 DIRTY_SKIP(L1)，仅 CHANGELOG 脏放行 L1，工坊按 mods/<slug> 独立判脏', (t) => {
  const { runCompatScan, isRepoDirty } = require(compatScanPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-dirty-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const ws = path.join(tmp, 'ws');
  const dirtyMod = createBepInExMod(ws, 'DirtyMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });
  initGitRepo(dirtyMod.repoDir);
  // Modify compiling .cs file
  writeText(path.join(dirtyMod.projDir, 'Plugin.cs'), 'namespace SurvivalLog.DirtyMod { public class Plugin { int x = 1; } }\n');

  const docOnlyMod = createBepInExMod(ws, 'DocOnlyMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });
  writeText(path.join(docOnlyMod.repoDir, 'CHANGELOG.md'), '# v1\n');
  writeText(path.join(docOnlyMod.repoDir, 'docs', 'note.md'), 'note\n');
  initGitRepo(docOnlyMod.repoDir);
  // Modify only exempt files
  writeText(path.join(docOnlyMod.repoDir, 'CHANGELOG.md'), '# v2\n');
  writeText(path.join(docOnlyMod.repoDir, 'docs', 'note.md'), 'note updated\n');

  // Workshop monorepo with modA dirty and modB clean
  const wsRepo = path.join(ws, 'survivallog-workshop-mods');
  writeJsonFile(path.join(wsRepo, 'mods', 'modA', 'mod.json'), { id: 'a', format: 23 });
  writeJsonFile(path.join(wsRepo, 'mods', 'modB', 'mod.json'), { id: 'b', format: 23 });
  writeJsonFile(path.join(wsRepo, 'contracts', 'modA.game-contract.json'), { contractSpec: 1, modKind: 'workshop', verifiedGamekb: '', workshop: { format: 23 } });
  writeJsonFile(path.join(wsRepo, 'contracts', 'modB.game-contract.json'), { contractSpec: 1, modKind: 'workshop', verifiedGamekb: '', workshop: { format: 23 } });
  initGitRepo(wsRepo);
  writeText(path.join(wsRepo, 'mods', 'modA', 'data', 'x.json'), '{"items":[]}\n');

  assert.equal(isRepoDirty({ modKind: 'workshop', repoDir: wsRepo, name: 'modA' }).isDirty, true);
  assert.equal(isRepoDirty({ modKind: 'workshop', repoDir: wsRepo, name: 'modB' }).isDirty, false);

  const gameDir = createBaseGameDir(tmp);
  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103');
  const l1Issue = {
    kind: 'method',
    declaringType: 'GameCore.HotUpdate.DropItemManager',
    member: 'DropItemFromBagAt',
    expectedSig: '(int)',
    expectedRet: 'bool',
    hasThis: true,
    reason: 'optional-param-added',
    actualCandidates: [{ sig: '(int,bool)', ret: 'bool', hasThis: true, addedOptionalCount: 1, defaultValuesChanged: false, insertedNonTrailing: false }],
  };

  const report = runCompatScan({
    verDir,
    gameDir,
    workspace: ws,
    runAbiCheck: (args) => {
      if (args.includes('--verify-contract')) return { hooks: [], enums: [] };
      return { target: '', dlls: [{ name: 'mod.dll', totalRefs: 5, unresolved: [l1Issue] }] };
    },
  });

  const uDirty = report.units.find((u) => u.name === 'DirtyMod');
  assert.equal(uDirty.isDirty, true);
  assert.equal(uDirty.level, 'DIRTY_SKIP(L1)', 'dirty BepInEx repo hitting L1 MUST be DIRTY_SKIP(L1), never L1');

  const uDocOnly = report.units.find((u) => u.name === 'DocOnlyMod');
  assert.equal(uDocOnly.isDirty, false);
  assert.equal(uDocOnly.level, 'L1', 'CHANGELOG/docs-only edits must not block L1');

  const uModA = report.units.find((u) => u.name === 'modA');
  const uModB = report.units.find((u) => u.name === 'modB');
  assert.equal(uModA.isDirty, true);
  assert.equal(uModB.isDirty, false);
});

test('测试 4（WebUI REVIEW(UI) 与高级规则 + 维度 3/5）：inject 变更提醒、cssRules/globals/vueState/watchPatterns、rowSemantics 与 nativeSigs', (t) => {
  const { evaluateBepInExContract } = require(contractEvalPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-webui-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103', {
    dumpCs: [
      '// Namespace: GameCore.HotUpdate',
      'public class ConfigManager',
      '{',
      '  public Dictionary<int, Config_DefenseLv> _Config_DefenseLv_Dict;',
      '}',
      'public class Config_DefenseLv',
      '{',
      '  public int ID;',
      '  public string unlock_recipes;',
      '}',
    ].join('\n'),
  });
  const prevVerDir = createBaseVerDir(tmp, '2026-12-25_27649819');

  // WebUI page files
  writeText(
    path.join(verDir, 'webui', 'UI', 'ShopUI', 'index.html'),
    '<div class="shop-container"></div><style>.main-btn { color: #fff; }</style><script>function planBagDrop(a, b) {} const bag = { otherProp: 1 };</script>'
  );
  writeText(
    path.join(verDir, 'webui', 'UI', 'CoreUI1', 'index.js'),
    'document.querySelector(".trap-toggle-row");\n'
  );
  writeText(
    path.join(verDir, 'webui', 'UI', 'NewPage', 'page.js'),
    'document.body.style.zoom = 0.8;\n'
  );

  // Tables for rowSemantics projection diff
  writeJsonFile(path.join(prevVerDir, 'tables', 'Config_DefenseLv.json'), {
    columns: ['ID', 'unlock_recipes', 'desc'],
    data: [{ ID: 1, unlock_recipes: 'A', desc: 'old text' }],
  });
  writeJsonFile(path.join(verDir, 'tables', 'Config_DefenseLv.json'), {
    columns: ['ID', 'unlock_recipes', 'desc'],
    data: [{ ID: 1, unlock_recipes: 'B', desc: 'new text' }],
  });

  // Mini PE for nativeSigs (expectOldSlot mismatch)
  // Signature: F3 0F 10 05 <rel32> C3  (rel32 at byte offset 4, insnRva=0x1000, slotRva=0x1080 -> rel32 = 0x1080 - (0x1000 + 4 + 4) = 0x78)
  const payload = Buffer.from([0xf3, 0x0f, 0x10, 0x05, 0x78, 0x00, 0x00, 0x00, 0xc3]);
  const peBuf = buildMiniPeWithIl2Cpp(payload, 0.25); // expected 0.1 -> mismatch!
  fs.mkdirSync(path.join(verDir, 'binaries'), { recursive: true });
  fs.writeFileSync(path.join(verDir, 'binaries', 'GameAssembly.dll'), peBuf);

  const { parseDump } = require(path.join(gamekbDir, 'dumpdiff.js'));
  const dumpTypes = parseDump(path.join(verDir, 'il2cpp', 'dump.cs'));

  // 4a: mode: "inject" page non-whitespace changed with all anchors alive -> REVIEW(UI)
  const resReview = evaluateBepInExContract(
    { name: 'TrapPickup', modKind: 'bepinex' },
    {
      contractSpec: 1,
      webui: {
        pages: [{ dir: 'CoreUI1', mode: 'inject', anchors: ['.trap-toggle-row'] }],
      },
    },
    {
      verDir,
      dumpTypes,
      diffWebui: {
        baselineMissing: false,
        root: { changed: false, nonWhitespaceChanged: false, files: [], zoomHits: [], addedDomQueries: [], changedGlobals: [] },
        pages: {
          added: [],
          removed: [],
          changed: {
            CoreUI1: {
              files: ['UI/CoreUI1/index.js'],
              nonWhitespaceChanged: true,
              zoomHits: [],
              addedDomQueries: [{ file: 'UI/CoreUI1/index.js', method: 'querySelector', selector: '.new-node', line: 10 }],
              changedGlobals: [],
            },
          },
        },
      },
    }
  );
  assert.equal(resReview.reviewUi, true);
  assert.ok(resReview.tags.includes('REVIEW(UI)'));
  assert.ok(resReview.findings.some((f) => f.code === 'REVIEW_UI' && f.detail.includes('.new-node')));

  // 4b: cssRules missing background -> L2(UI); globals arity mismatch -> L3(UI); vueState missing -> L3(UI); watchPatterns hit -> L3(UI)
  const resAdvanced = evaluateBepInExContract(
    { name: 'ShopMod', modKind: 'bepinex' },
    {
      contractSpec: 1,
      webui: {
        pages: [
          {
            dir: 'ShopUI',
            mode: 'indirect',
            anchors: ['.shop-container'],
            cssRules: ['.main-btn{background}'],
            globals: ['planBagDrop(12)'],
            vueState: ['bag.trunkGridCols'],
          },
        ],
        watchPatterns: ['body\\.style\\.zoom'],
      },
      tables: [
        {
          table: 'Config_DefenseLv',
          cols: ['unlock_recipes'],
          keys: ['1..5'],
          watch: ['schema', 'rowSemantics'],
        },
      ],
      save: { types: ['GameCore.HotUpdate.GameSaveData'] },
      nativeSigs: [
        { name: 'TalentCap', sigHex: 'F30F1005????????C3', rel32ByteOff: 4, expectOldSlot: 0.1, expectHits: 1 },
      ],
    },
    {
      verDir,
      prevVerDir,
      dumpTypes,
      diffIl2cpp: {
        added: [],
        removed: [],
        changed: {
          'GameCore.HotUpdate.GameSaveData': { addedLines: ['public int NewField;'], removedLines: ['public int OldField;'], newStateMachines: [] },
        },
      },
      diffWebui: {
        baselineMissing: false,
        root: { changed: false, nonWhitespaceChanged: false, files: [], zoomHits: [], addedDomQueries: [], changedGlobals: [] },
        pages: {
          added: ['NewPage'],
          removed: [],
          changed: {},
          addedDetails: {
            NewPage: {
              files: ['UI/NewPage/page.js'],
              nonWhitespaceChanged: true,
              zoomHits: [{ file: 'UI/NewPage/page.js', line: 1, keyword: 'body.style.zoom', text: 'document.body.style.zoom = 0.8;' }],
              addedDomQueries: [],
              changedGlobals: [],
            },
          },
        },
      },
    }
  );

  assert.ok(resAdvanced.findings.some((f) => f.code === 'WEBUI_CSS_RULE_MISSING' && f.level === 'L2'));
  assert.ok(resAdvanced.tags.includes('L2(UI)'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'WEBUI_GLOBAL_BROKEN' && f.level === 'L3'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'WEBUI_VUE_STATE_MISSING' && f.level === 'L3'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'WEBUI_WATCH_PATTERN_HIT' && f.level === 'L3'));
  assert.ok(resAdvanced.tags.includes('L3(UI)'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'TABLE_ROW_SEMANTICS_CHANGED' && f.level === 'L3'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'SAVE_TYPE_CHANGED' && f.level === 'L3'));
  assert.ok(resAdvanced.findings.some((f) => f.code === 'NATIVE_SIG_SLOT_MISMATCH' && f.level === 'L3'));
});

test('测试 5（工坊轨道）：CANNOT_VALIDATE 非绿、mod_report_runtime 告警、disabled 官方配方碰撞 L3、generators 干跑差异 L2', (t) => {
  const { evaluateWorkshopContract } = require(workshopEvalPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-ws-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103', { formatMax: 23, apiMax: 18 });
  const gameDir = createBaseGameDir(tmp);
  const wsRepo = path.join(tmp, 'survivallog-workshop-mods');
  const modDir = path.join(wsRepo, 'mods', 'challenge_pact');
  writeJsonFile(path.join(modDir, 'mod.json'), {
    id: 'com.local.survivallog.challenge_pact',
    format: 23,
    api: 18,
  });
  // Mod recipe using integer-array syntax colliding with a disabled:true official recipe (20004 x 1)
  writeJsonFile(path.join(modDir, 'data', 'recipes.json'), {
    recipes: [{ key: 'my_cage', materials: [20004] }],
  });

  // Official recipes including disabled:true
  writeJsonFile(path.join(verDir, 'workshop_api', 'data', 'OfficialRecipes.json'), {
    recipes: [
      { id: 200, materials: [{ id: 20004, count: 1 }], disabled: true },
    ],
  });
  writeJsonFile(path.join(verDir, 'workshop_api', 'data', 'OfficialCooking.json'), {
    recipes: [],
  });

  // Runtime report mentioning our mod id
  writeText(path.join(gameDir, 'Mods', 'mod_report_runtime.txt'), 'ERROR in com.local.survivallog.challenge_pact: lua error\n');

  const entry = {
    name: 'challenge_pact',
    modKind: 'workshop',
    repoDir: wsRepo,
    modDir,
    modJsonPath: path.join(modDir, 'mod.json'),
  };
  const contract = {
    contractSpec: 1,
    modKind: 'workshop',
    workshop: {
      format: 23,
      api: 18,
      blocks: ['recipes'],
      luaApis: ['wave.get'],
      luaEvents: ['day_start'],
      officialRefs: { items: [20004] },
      generators: ['tools/pact_gen_meat_dishes.py'],
    },
  };

  const res = evaluateWorkshopContract(entry, contract, {
    verDir,
    gameDir,
    meta: { workshop_format_max: 23, workshop_api_max: 18 },
    workshopModReport: {
      mods: [{ folder: 'challenge_pact', status: 'CANNOT_VALIDATE', issues: [] }],
    },
    diffWorkshop: {
      baselineMissing: false,
      formatMax: 23,
      apiMax: 18,
      changelogAdded: [],
      schemaChanges: {
        mod: { added: [], removed: [], constraintsChanged: [] },
        content: { added: [], removed: [], constraintsChanged: [] },
      },
      luaApiChanges: { added: [], removed: [], changed: [] },
      officialDataChanges: {
        addedItems: [29999],
        removedItems: [],
        recipeCombosAdded: [],
        recipeCombosRemoved: [],
        cookingCombosAdded: ['2302:1,2527:1'],
        cookingCombosRemoved: [],
      },
    },
    runGenerators: () => ({ changed: true, diffSummary: 'meat_dishes.lua +2 dishes' }),
  });

  assert.ok(res.findings.some((f) => f.code === 'WORKSHOP_CANNOT_VALIDATE' && (f.level === 'BLOCK' || f.level === 'L3')));
  assert.ok(res.findings.some((f) => f.code === 'WORKSHOP_RUNTIME_REPORT' && f.level === 'L3'));
  assert.ok(res.findings.some((f) => f.code === 'WORKSHOP_RECIPE_COLLISION' && f.level === 'L3'));
  assert.ok(res.findings.some((f) => f.code === 'WORKSHOP_GENERATOR_DIFF' && f.level === 'L2'));
});

test('测试 6（SemVer 选包与二进制来源区分）：v1.14.1 > v1.9.0，无 zip 回退 unreleased-bin，报告区分展示', (t) => {
  const { selectBepInExBinary, runCompatScan } = require(compatScanPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-semver-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const ws = path.join(tmp, 'ws');
  const gameDir = createBaseGameDir(tmp);
  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103');

  createBepInExMod(ws, 'ZipMod', {
    releaseZips: ['SurvivalLog.ZipMod_v1.9.0.zip', 'SurvivalLog.ZipMod_v1.14.1.zip'],
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });
  createBepInExMod(ws, 'BinOnlyMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });

  const selZip = selectBepInExBinary(
    {
      name: 'ZipMod',
      releaseDir: path.join(ws, 'ZipMod', 'release'),
      binDllPath: path.join(ws, 'ZipMod', 'SurvivalLog.ZipMod', 'bin', 'Release', 'SurvivalLog.ZipMod.dll'),
    },
    gameDir
  );
  assert.equal(selZip.binSource, 'zip:v1.14.1');
  assert.match(selZip.binPath, /v1\.14\.1\.zip$/);

  const selBin = selectBepInExBinary(
    {
      name: 'BinOnlyMod',
      releaseDir: path.join(ws, 'BinOnlyMod', 'release'),
      binDllPath: path.join(ws, 'BinOnlyMod', 'SurvivalLog.BinOnlyMod', 'bin', 'Release', 'SurvivalLog.BinOnlyMod.dll'),
    },
    gameDir
  );
  assert.equal(selBin.binSource, 'unreleased-bin');

  const rep = runCompatScan({
    verDir,
    gameDir,
    workspace: ws,
    runAbiCheck: (args) => (args.includes('--verify-contract') ? { hooks: [], enums: [] } : { target: '', dlls: [] }),
  });
  const md = fs.readFileSync(path.join(verDir, 'compat_report.md'), 'utf8');
  assert.match(md, /zip:v1\.14\.1/);
  assert.match(md, /unreleased-bin/);
  assert.equal(rep.units.find((u) => u.name === 'ZipMod').binSource, 'zip:v1.14.1');
  assert.equal(rep.units.find((u) => u.name === 'BinOnlyMod').binSource, 'unreleased-bin');
});

test('测试 7（物理行数上限、无 BOM 与 CLI 退出码）：lib/*.js <= 300，compat_scan.js <= 500，报告 UTF-8 无 BOM', (t) => {
  const countLines = (p) => fs.readFileSync(p, 'utf8').split(/\r?\n/).length;

  assert.ok(fs.existsSync(contractEvalPath), 'lib/contract_eval.js must exist');
  assert.ok(countLines(contractEvalPath) <= 300, `lib/contract_eval.js has ${countLines(contractEvalPath)} lines (> 300)`);
  const webuiEvalPath = path.join(gamekbDir, 'lib', 'webui_eval.js');
  if (fs.existsSync(webuiEvalPath)) {
    assert.ok(countLines(webuiEvalPath) <= 300, `lib/webui_eval.js has ${countLines(webuiEvalPath)} lines (> 300)`);
  }
  if (fs.existsSync(workshopEvalPath)) {
    assert.ok(countLines(workshopEvalPath) <= 300, `lib/workshop_eval.js has ${countLines(workshopEvalPath)} lines (> 300)`);
  }
  assert.ok(fs.existsSync(compatScanPath), 'compat_scan.js must exist');
  assert.ok(countLines(compatScanPath) <= 500, `compat_scan.js has ${countLines(compatScanPath)} lines (> 500)`);

  // CLI error exit code 2 on missing verDir
  const badRes = spawnSync(process.execPath, [compatScanPath], { encoding: 'utf8' });
  assert.equal(badRes.status, 2);

  // CLI exit 0 on all-green minimal workspace + UTF-8 no BOM output files
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-cli-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const ws = path.join(tmp, 'ws');
  const gameDir = createBaseGameDir(tmp);
  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103');
  const wsRepo = path.join(ws, 'survivallog-workshop-mods');
  writeJsonFile(path.join(wsRepo, 'mods', 'clean_ws', 'mod.json'), { id: 'clean', format: 23 });
  writeJsonFile(path.join(wsRepo, 'contracts', 'clean_ws.game-contract.json'), {
    contractSpec: 1,
    modKind: 'workshop',
    verifiedGamekb: '2026-12-30_27783103',
    workshop: { format: 23 },
  });
  writeJsonFile(path.join(ws, 'suite', 'tools', 'gamekb', 'modshared-contract.json'), {
    contractSpec: 1,
    verifiedGamekb: '2026-12-30_27783103',
  });
  fs.mkdirSync(path.join(ws, 'suite', 'ModShared'), { recursive: true });

  const okRes = spawnSync(
    process.execPath,
    [compatScanPath, verDir, '--game-dir', gameDir, '--workspace', ws],
    { encoding: 'utf8' }
  );
  assert.equal(okRes.status, 0, `Expected CLI exit 0, got ${okRes.status}\nstderr: ${okRes.stderr}`);
  const jsonOut = path.join(verDir, 'compat_report.json');
  const mdOut = path.join(verDir, 'compat_report.md');
  assert.ok(fs.existsSync(jsonOut));
  assert.ok(fs.existsSync(mdOut));
  assert.equal(hasUtf8Bom(jsonOut), false, 'compat_report.json must not have UTF-8 BOM');
  assert.equal(hasUtf8Bom(mdOut), false, 'compat_report.md must not have UTF-8 BOM');
});

test('测试 8（补充覆盖）：ModShared 传播、cols="*" 与投影免误报、typeWatch/enums.watchNew/modIcons、工坊边界与 CLI exit 1', (t) => {
  const { runCompatScan, selectBepInExBinary } = require(compatScanPath);
  const { evaluateBepInExContract } = require(contractEvalPath);
  const { evaluateWorkshopContract } = require(workshopEvalPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-extra-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // 8a: ModShared consumer propagation + non-consumer isolation + MISSING_CONTRACT
  const ws = path.join(tmp, 'ws');
  const gameDir = createBaseGameDir(tmp);
  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103', {
    dumpCs: [
      '// Namespace: GameCore.HotUpdate',
      'public class ConfigManager { public Dictionary<int, Config_Item> _Config_Item_Dict; }',
      'public class Config_Item { public int ID; public string Name; }',
      'public enum TrapStatus { Armed = 0, Prey = 1 }',
    ].join('\n'),
  });
  const prevVerDir = createBaseVerDir(tmp, '2026-12-25_27649819');
  writeText(path.join(ws, 'suite', 'ModShared', 'WelcomeTip.cs'), 'public class WelcomeTip {}\n');
  writeJsonFile(path.join(ws, 'suite', 'tools', 'gamekb', 'modshared-contract.json'), {
    contractSpec: 1,
    verifiedGamekb: '',
    hooks: [{ type: 'GameCore.HotUpdate.MissingSharedType', member: 'Foo', kind: 'harmony' }],
  });
  createBepInExMod(ws, 'ConsumerMod', {
    usesModShared: true,
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });
  createBepInExMod(ws, 'SoloMod', {
    usesModShared: false,
    binDll: true,
  }); // intentionally no contract -> MISSING_CONTRACT

  const rep = runCompatScan({
    verDir,
    prevVerDir,
    gameDir,
    workspace: ws,
    runAbiCheck: (args) => (args.includes('--verify-contract') ? { hooks: [{ index: 0, ok: false, reason: 'missing-type', actual: null }], enums: [] } : { target: '', dlls: [] }),
  });
  const uConsumer = rep.units.find((u) => u.name === 'ConsumerMod');
  const uSolo = rep.units.find((u) => u.name === 'SoloMod');
  assert.equal(uConsumer.level, 'L3');
  assert.ok(uConsumer.findings.some((f) => f.code.startsWith('MODSHARED_')));
  assert.equal(uSolo.level, 'GREEN');
  assert.ok(uSolo.tags.includes('MISSING_CONTRACT'));

  // 8b: cols:"*" passes, unrelated col edit does NOT trigger rowSemantics, watchNew + typeWatch trigger L3, modIcons excluded
  writeJsonFile(path.join(prevVerDir, 'tables', 'Config_Item.json'), {
    columns: ['ID', 'Name', 'Desc'],
    data: [{ ID: 1, Name: 'Apple', Desc: 'old' }],
  });
  writeJsonFile(path.join(verDir, 'tables', 'Config_Item.json'), {
    columns: ['ID', 'Name', 'Desc'],
    data: [{ ID: 1, Name: 'Apple', Desc: 'new typo fix' }],
  });
  const { parseDump } = require(path.join(gamekbDir, 'dumpdiff.js'));
  const dumpTypes = parseDump(path.join(verDir, 'il2cpp', 'dump.cs'));
  const evRes = evaluateBepInExContract(
    { name: 'SoloMod', modKind: 'bepinex' },
    {
      contractSpec: 1,
      typeWatch: [{ pattern: '*Component$' }],
      tables: [
        { table: 'Config_Item', cols: '*', watch: ['schema'] },
        { table: 'Config_Item', cols: ['Name'], keys: [1], watch: ['rowSemantics'] },
      ],
      enums: [{ type: 'GameCore.HotUpdate.TrapStatus', used: [1], watchNew: true }],
      assets: { icons: ['Res/Item/my_custom_icon.png'] },
    },
    {
      verDir,
      prevVerDir,
      dumpTypes,
      modIcons: new Set(['my_custom_icon.png']),
      diffIl2cpp: {
        added: ['GameCore.HotUpdate.NewOvenComponent'],
        removed: [],
        changed: {
          'GameCore.HotUpdate.TrapStatus': {
            addedLines: [],
            removedLines: [],
            enumChanges: { added: [{ name: 'Pet', value: 4 }], removed: [], valueChanged: [] },
            newStateMachines: [],
          },
        },
      },
    }
  );
  assert.ok(!evRes.findings.some((f) => f.code === 'TABLE_ROW_SEMANTICS_CHANGED'), 'unrelated column edit must not trigger rowSemantics');
  assert.ok(!evRes.findings.some((f) => f.code === 'ASSET_ICON_MISSING'), 'modIcons must be excluded from official icon check');
  assert.ok(evRes.findings.some((f) => f.code === 'TYPE_WATCH_HIT' && f.level === 'L3'));
  assert.ok(evRes.findings.some((f) => f.code === 'ENUM_NEW_MEMBER' && f.level === 'L3'));

  // 8c: deployed-plugin & no-prior-dll fallback
  writeText(path.join(gameDir, 'BepInEx', 'plugins', 'SurvivalLog.PlugOnly.dll'), 'MZ');
  assert.equal(selectBepInExBinary({ name: 'PlugOnly', releaseDir: path.join(tmp, 'none'), binDllPath: path.join(tmp, 'none.dll') }, gameDir).binSource, 'deployed-plugin');
  assert.equal(selectBepInExBinary({ name: 'NoBin', releaseDir: path.join(tmp, 'none'), binDllPath: path.join(tmp, 'none.dll') }, gameDir).binSource, 'no-prior-dll');

  // 8d: Workshop format exceeds max + luaApi removed
  const wsRes = evaluateWorkshopContract(
    { name: 'bad_ws', modKind: 'workshop', modDir: path.join(tmp, 'none') },
    { contractSpec: 1, modKind: 'workshop', workshop: { format: 25, luaApis: ['wave.old'], officialRefs: { items: [999] } } },
    {
      modJson: { id: 'bad', format: 25, api: 19 },
      meta: { workshop_format_max: 23, workshop_api_max: 18 },
      diffWorkshop: {
        baselineMissing: false,
        formatMax: 23,
        apiMax: 18,
        changelogAdded: [],
        schemaChanges: { mod: { added: [], removed: [], constraintsChanged: [] }, content: { added: [], removed: [], constraintsChanged: [] } },
        luaApiChanges: { added: [], removed: [{ kind: 'function', name: 'wave.old', signature: '()' }], changed: [] },
        officialDataChanges: { addedItems: [], removedItems: [999], recipeCombosAdded: [], recipeCombosRemoved: [], cookingCombosAdded: [], cookingCombosRemoved: [] },
      },
    }
  );
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_FORMAT_EXCEEDS_MAX'));
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_API_EXCEEDS_MAX'));
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_LUA_API_CHANGED'));
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_OFFICIAL_ITEM_REMOVED'));

  // 8e: Default isolated Python generator dry-run detects diff without mutating real repo
  const pyRepo = path.join(tmp, 'py-ws-repo');
  const pyModDir = path.join(pyRepo, 'mods', 'gen_demo');
  writeJsonFile(path.join(pyModDir, 'mod.json'), { id: 'gen_demo', format: 23 });
  const origGenFile = path.join(pyModDir, 'scripts', 'out.lua');
  writeText(origGenFile, 'return { [1] = true }\n');
  writeText(
    path.join(pyRepo, 'tools', 'gen_out.py'),
    'from pathlib import Path\nROOT = Path(__file__).resolve().parents[1]\n(ROOT / "mods" / "gen_demo" / "scripts" / "out.lua").write_text("return { [1] = true, [2] = true }\\n", encoding="utf-8")\n'
  );
  const pyRes = evaluateWorkshopContract(
    { name: 'gen_demo', modKind: 'workshop', repoDir: pyRepo, modDir: pyModDir, modJsonPath: path.join(pyModDir, 'mod.json') },
    { contractSpec: 1, modKind: 'workshop', workshop: { format: 23, generators: ['tools/gen_out.py'] } },
    { verDir, forceRunGenerators: true }
  );
  assert.ok(pyRes.findings.some((f) => f.code === 'WORKSHOP_GENERATOR_DIFF' && f.level === 'L2'));
  assert.equal(fs.readFileSync(origGenFile, 'utf8'), 'return { [1] = true }\n', 'default generator dry-run must NOT mutate real repo');

  // 8f: CLI exits 1 when actionable findings exist (partialScan=true)
  const verPartial = createBaseVerDir(tmp, '2026-12-31_27783104', { partial: true });
  const failRes = spawnSync(process.execPath, [compatScanPath, verPartial, '--game-dir', gameDir, '--workspace', ws, '--mod', 'ModShared'], { encoding: 'utf8' });
  assert.equal(failRes.status, 1);
});

test('测试 9（Fix Round 1 回归）：Redux 全名/短名与 Show 命名空间、工坊本地目录优先于订阅副本、game-contract 豁免脏树、字段改型升 L3', (t) => {
  const { classifyAbiChange, evaluateBepInExContract } = require(contractEvalPath);
  const { evaluateWorkshopContract } = require(workshopEvalPath);
  const { isRepoDirty, checkGate0 } = require(compatScanPath);
  const { parseDump } = require(path.join(gamekbDir, 'dumpdiff.js'));
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-fixr1-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  // Important #1A & #1B: Full Redux Action class name + short Redux/Show namespace suffix scan
  const dumpPath = path.join(tmp, 'dump.cs');
  writeText(dumpPath, [
    '// Namespace: GameCore.HotUpdate.ReduxUI',
    'public class Ac_Achievement_Open',
    '{',
    '  public int Id;',
    '}',
    '// Namespace: GameCore.HotUpdate.Battle.Show',
    'public class TowerDefenseShowManager',
    '{',
    '  public void PlayDeviceHitSfx(int id) {}',
    '}',
  ].join('\n'));
  const dumpTypes = parseDump(dumpPath);
  const evCtx = { dumpTypes };
  const evRes = evaluateBepInExContract(
    { name: 'RedAlertTowers', modKind: 'bepinex' },
    {
      contractSpec: 1,
      events: [
        { kind: 'redux', name: 'GameCore.HotUpdate.ReduxUI.Ac_Achievement_Open' },
        { kind: 'redux', name: 'Ac_Achievement_Open' },
      ],
      assets: {
        sfx: ['TowerDefenseShowManager.PlayDeviceHitSfx'],
      },
    },
    evCtx
  );
  assert.deepEqual(evRes.findings, [], `Expected 0 findings for Redux class & Battle.Show sfx, got: ${JSON.stringify(evRes.findings)}`);

  // Important #2: Workshop report prefers slug/folder match over earlier Steam-subscribed id match
  const wsRes = evaluateWorkshopContract(
    { name: 'challenge_pact', modKind: 'workshop', modDir: path.join(tmp, 'none') },
    { contractSpec: 1, modKind: 'workshop', workshop: { format: 23 } },
    {
      modJson: { id: 'com.local.survivallog.challenge_pact', format: 23 },
      workshopModReport: {
        mods: [
          { folder: '3858738237', id: 'com.local.survivallog.challenge_pact', status: 'loaded', problems: 0, issues: [] },
          { folder: 'challenge_pact', id: 'com.local.survivallog.challenge_pact', status: 'failed', problems: 2, issues: [{ msg: 'bad' }] },
        ],
      },
    }
  );
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_REPORT_STATUS' && f.level === 'L3'));
  assert.ok(wsRes.findings.some((f) => f.code === 'WORKSHOP_REPORT_ISSUES' && f.level === 'L3'));

  // Important #3: Untracked game-contract.json & README.md do NOT mark clean BepInEx repo as dirty
  const ws = path.join(tmp, 'ws');
  const mod = createBepInExMod(ws, 'ContractExemptMod', { binDll: true });
  initGitRepo(mod.repoDir);
  writeJsonFile(path.join(mod.projDir, 'game-contract.json'), { contractSpec: 1, verifiedGamekb: '' });
  writeText(path.join(mod.repoDir, 'README.md'), '# doc\n');
  const dirtyRes = isRepoDirty({ modKind: 'bepinex', repoDir: mod.repoDir, name: 'ContractExemptMod' });
  assert.equal(dirtyRes.isDirty, false, `game-contract.json/README.md must be exempt from dirty check, got: ${JSON.stringify(dirtyRes.dirtyFiles)}`);

  // Important #4: Field return-type-changed MUST be L3 (never L1)
  const fieldRes = classifyAbiChange(
    {
      kind: 'field',
      declaringType: 'GameCore.HotUpdate.Foo',
      member: 'Bar',
      expectedRet: 'float',
      reason: 'return-type-changed',
      actualCandidates: [{ sig: '', ret: 'double', hasThis: true, addedOptionalCount: 0, defaultValuesChanged: false, insertedNonTrailing: false }],
    },
    null,
    {}
  );
  assert.equal(fieldRes.level, 'L3', 'field type change must never classify as L1');

  // Minors: findPrevVerDir does not pick newer sibling; checkGate0 requires global-metadata.dat ref; _peCache persists on ctx
  const g0Root = path.join(tmp, 'g0');
  const gameDir = createBaseGameDir(g0Root);
  const olderVer = createBaseVerDir(g0Root, '2026-12-25_27649819');
  createBaseVerDir(g0Root, '2026-12-30_27783103');
  const g0Older = checkGate0(olderVer, gameDir, null);
  assert.equal(g0Older.prevVerDir, null, 'older snapshot must not pick newer sibling as prevVerDir');

  const noGmVer = path.join(g0Root, 'gamekb', '2026-12-31_27783104');
  writeJsonFile(path.join(noGmVer, 'meta.json'), { sha256: { 'GameAssembly.dll': 'aaa111' }, partial: false });
  writeText(path.join(noGmVer, 'tables', '_DONE.txt'), 'ok\n');
  assert.equal(checkGate0(noGmVer, gameDir, null).interopFresh, false, 'missing global-metadata.dat reference hash must fail interopFresh');

  const peCtx = { peBuffer: buildMiniPeWithIl2Cpp(Buffer.from([0xf3, 0x0f, 0x10, 0x05, 0x78, 0x00, 0x00, 0x00, 0xc3]), 0.1) };
  evaluateBepInExContract(
    { name: 'SigMod', modKind: 'bepinex' },
    { contractSpec: 1, nativeSigs: [{ name: 'OkSig', sigHex: 'F30F1005????????C3', rel32ByteOff: 4, expectOldSlot: 0.1, expectHits: 1 }] },
    peCtx
  );
  assert.ok(peCtx._peCache, '_peCache must persist on original ctx');
});

test('测试 10（冷启动实战优化回归 P0/P1/P2）：diffLines watchPatterns、Root/files 过滤、--mod 不覆写、baselineMissing 干跑、SAVE_TYPE_ADDED_ONLY、diffSummary/stdout、GREEN DIRTY 与豁免', (t) => {
  const { runCompatScan, isRepoDirty } = require(compatScanPath);
  const { evaluateBepInExContract } = require(contractEvalPath);
  const { evaluateWorkshopContract } = require(workshopEvalPath);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'compat-opt-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const verDir = createBaseVerDir(tmp, '2026-12-30_27783103');
  writeText(path.join(verDir, 'webui', 'Root.html'), '<div id="iframe-container"></div>\n');
  writeText(path.join(verDir, 'webui', 'webui-seal.js'), 'window.drawSeal = function() {};\n');
  writeText(path.join(verDir, 'webui', 'UI', 'ShopUI', 'ShopUI.html'), '<script>document.body.style.zoom = 0.85; const x = 1;</script>\n');
  writeText(path.join(verDir, 'webui', 'UI', 'ToolTable', 'ToolTable.html'), '<div class="tt"></div>\n');
  writeText(path.join(verDir, 'webui', 'UI', 'BrandNew', 'BrandNew.html'), '<script>createViewportFit({});</script>\n');

  // P0-1 + P1-5 + P1-7 via evaluateBepInExContract
  const evNoFalseHit = evaluateBepInExContract(
    { name: 'TestUiMod', modKind: 'bepinex' },
    {
      contractSpec: 1,
      webui: {
        pages: [
          { dir: 'Root', mode: 'inject', anchors: ['id="iframe-container"'] },
          { dir: 'ToolTable', mode: 'inject', files: ['ToolTable.html'], anchors: ['.tt'] },
        ],
        watchPatterns: ['body\\.style\\.zoom', 'createViewportFit'],
      },
      save: { types: ['GameCore.HotUpdate.GameSaveData', 'GameCore.HotUpdate.GameSaveManager'] },
    },
    {
      verDir,
      diffIl2cpp: {
        added: [],
        removed: [],
        changed: {
          'GameCore.HotUpdate.GameSaveData': {
            addedLines: [
              '[CompilerGenerated]',
              'private int <VanillaState>k__BackingField;',
              'public int VanillaState { get; set; }',
              'public int get_VanillaState() { }',
              'public int ExtraA { get; set; }',
            ],
            removedLines: [],
            newStateMachines: [],
          },
          'GameCore.HotUpdate.GameSaveManager': {
            addedLines: ['public void NewFn() { }'],
            removedLines: ['private const int OldConst = 4;'],
            newStateMachines: [],
          },
        },
      },
      diffWebui: {
        baselineMissing: false,
        root: {
          changed: true,
          nonWhitespaceChanged: true,
          files: ['webui-seal.js'],
          addedFiles: ['webui-seal.js'],
          modifiedFiles: [],
          removedFiles: [],
          diffLines: ['window.drawSeal = function() {};'],
          zoomHits: [],
          addedDomQueries: [],
          changedGlobals: [],
        },
        pages: {
          added: [],
          removed: [],
          changed: {
            ShopUI: {
              files: ['UI/ShopUI/ShopUI.html'],
              addedFiles: [],
              modifiedFiles: ['UI/ShopUI/ShopUI.html'],
              removedFiles: [],
              nonWhitespaceChanged: true,
              diffLines: ['const x = 1;'],
              zoomHits: [],
              addedDomQueries: [],
              changedGlobals: [],
            },
            ToolTable: {
              files: ['UI/ToolTable/ToolTable_FurniturePlan.js'],
              addedFiles: [],
              modifiedFiles: ['UI/ToolTable/ToolTable_FurniturePlan.js'],
              removedFiles: [],
              nonWhitespaceChanged: true,
              diffLines: ['const plan = 2;'],
              zoomHits: [],
              addedDomQueries: [],
              changedGlobals: [],
            },
          },
        },
      },
    }
  );
  assert.equal(evNoFalseHit.findings.some((f) => f.code === 'WEBUI_WATCH_PATTERN_HIT'), false, 'unchanged body.style.zoom on disk must NOT trigger when diffLines has no match');
  assert.equal(evNoFalseHit.findings.some((f) => f.code === 'REVIEW_UI'), false, 'Root added-only and non-matching page.files must NOT emit REVIEW_UI');
  const saveAddOnly = evNoFalseHit.findings.find((f) => f.code === 'SAVE_TYPE_ADDED_ONLY');
  assert.ok(saveAddOnly && saveAddOnly.level === 'REVIEW', 'additive-only save type must emit REVIEW SAVE_TYPE_ADDED_ONLY');
  assert.match(saveAddOnly.detail, /VanillaState/);
  assert.match(saveAddOnly.detail, /ExtraA/);
  assert.doesNotMatch(saveAddOnly.detail, /CompilerGenerated/);
  assert.ok(evNoFalseHit.findings.some((f) => f.code === 'SAVE_TYPE_CHANGED' && f.level === 'L3'), 'save type with removedLines must stay L3 SAVE_TYPE_CHANGED');

  // Verify watchPatterns STILL catches real diffLines match AND brand-new page on disk, and page.files match triggers REVIEW_UI
  const evRealHit = evaluateBepInExContract(
    { name: 'TestUiMod', modKind: 'bepinex' },
    {
      contractSpec: 1,
      webui: {
        pages: [{ dir: 'ToolTable', mode: 'inject', files: ['ToolTable.html'] }],
        watchPatterns: ['body\\.style\\.zoom', 'createViewportFit'],
      },
    },
    {
      verDir,
      diffWebui: {
        baselineMissing: false,
        root: { changed: false, nonWhitespaceChanged: false, files: [], addedFiles: [], modifiedFiles: [], removedFiles: [], diffLines: [], zoomHits: [], addedDomQueries: [], changedGlobals: [] },
        pages: {
          added: ['BrandNew'],
          removed: [],
          changed: {
            ToolTable: {
              files: ['UI/ToolTable/ToolTable.html'],
              addedFiles: [],
              modifiedFiles: ['UI/ToolTable/ToolTable.html'],
              removedFiles: [],
              nonWhitespaceChanged: true,
              diffLines: ['document.body.style.zoom = 0.9;'],
              zoomHits: [],
              addedDomQueries: [],
              changedGlobals: [],
            },
          },
          addedDetails: { BrandNew: { files: ['UI/BrandNew/BrandNew.html'], nonWhitespaceChanged: true, zoomHits: [], addedDomQueries: [], changedGlobals: [] } },
        },
      },
    }
  );
  assert.ok(evRealHit.findings.some((f) => f.code === 'REVIEW_UI'), 'matching page.files must emit REVIEW_UI');
  assert.ok(evRealHit.findings.some((f) => f.code === 'WEBUI_WATCH_PATTERN_HIT' && f.detail.includes('UI/ToolTable')), 'real diffLines match must hit');
  assert.ok(evRealHit.findings.some((f) => f.code === 'WEBUI_WATCH_PATTERN_HIT' && f.detail.includes('UI/BrandNew(added)')), 'brand-new page must still scan full disk text');

  // P0-3: workshop_eval runs generators when diffWorkshop.baselineMissing === true (and skips when baseline exists with 0 changes unless forced)
  let genRuns = 0;
  const wsEntry = { name: 'gen_ws', modKind: 'workshop', modDir: path.join(tmp, 'none') };
  const wsCtr = { contractSpec: 1, modKind: 'workshop', workshop: { format: 23, generators: ['tools/g.py'] } };
  evaluateWorkshopContract(wsEntry, wsCtr, {
    diffWorkshop: { baselineMissing: true, officialDataChanges: {} },
    runGenerators: () => { genRuns++; return { changed: false }; },
  });
  assert.equal(genRuns, 1, 'generators MUST run when diffWorkshop.baselineMissing === true');

  evaluateWorkshopContract(wsEntry, wsCtr, {
    diffWorkshop: { baselineMissing: false, officialDataChanges: { addedItems: [], removedItems: [] } },
    runGenerators: () => { genRuns++; return { changed: false }; },
  });
  assert.equal(genRuns, 1, 'generators should not run when baseline exists and officialDataChanges is empty');

  evaluateWorkshopContract(wsEntry, wsCtr, {
    diffWorkshop: { baselineMissing: false, officialDataChanges: { addedItems: [], removedItems: [] } },
    forceRunGenerators: true,
    runGenerators: () => { genRuns++; return { changed: false }; },
  });
  assert.equal(genRuns, 2, 'generators MUST run when forceRunGenerators === true');

  // P2-10: VERIFY.md and 发版物料/ are exempt from dirty detection; P2-9: GREEN dirty units get DIRTY tag
  const exemptWs = path.join(tmp, 'ws-exempt');
  const exemptMod = createBepInExMod(exemptWs, 'ExemptMod', {
    binDll: true,
    contract: { contractSpec: 1, verifiedGamekb: '' },
  });
  initGitRepo(exemptMod.repoDir);
  writeText(path.join(exemptMod.projDir, 'VERIFY.md'), '# verify\n');
  writeText(path.join(exemptMod.repoDir, '发版物料', '01.png'), 'png');
  assert.equal(isRepoDirty({ modKind: 'bepinex', repoDir: exemptMod.repoDir, name: 'ExemptMod' }).isDirty, false, 'VERIFY.md and 发版物料/ must be exempt');

  const ws = path.join(tmp, 'ws');
  const gameDir = createBaseGameDir(tmp);
  const wsRepo = path.join(ws, 'survivallog-workshop-mods');
  writeJsonFile(path.join(wsRepo, 'mods', 'dirty_ws', 'mod.json'), { id: 'dws', format: 23 });
  writeJsonFile(path.join(wsRepo, 'contracts', 'dirty_ws.game-contract.json'), { contractSpec: 1, modKind: 'workshop', verifiedGamekb: '', workshop: { format: 23 } });
  initGitRepo(wsRepo);
  writeText(path.join(wsRepo, 'mods', 'dirty_ws', 'data', 'wip.json'), '{}');

  writeJsonFile(path.join(ws, 'suite', 'tools', 'gamekb', 'modshared-contract.json'), { contractSpec: 1, verifiedGamekb: '' });
  fs.mkdirSync(path.join(ws, 'suite', 'ModShared'), { recursive: true });

  // Write 4 diff JSONs for diffSummary & CLI stdout check
  writeJsonFile(path.join(verDir, 'diffs', 'diff_il2cpp.json'), { added: ['A'], removed: [], changed: { B: { addedLines: ['x'], removedLines: [] } } });
  writeJsonFile(path.join(verDir, 'diffs', 'diff_webui.json'), { baselineMissing: false, root: { changed: false, zoomHits: [] }, pages: { added: ['P1'], removed: [], changed: {} } });
  writeJsonFile(path.join(verDir, 'diffs', 'diff_tables.json'), { baselineMissing: true, addedTables: [], removedTables: [], changedTables: {} });
  writeJsonFile(path.join(verDir, 'diffs', 'diff_workshop_api.json'), { baselineMissing: true, formatMax: 23, apiMax: 18, changelogAdded: [] });

  // P0-2 + P2-8 + P2-9: Full CLI scan writes compat_report.{json,md} with diffSummary & prints stdout; --mod does NOT overwrite!
  const fullCli = spawnSync(process.execPath, [compatScanPath, verDir, '--game-dir', gameDir, '--workspace', ws, '--run-generators'], { encoding: 'utf8' });
  assert.equal(fullCli.status, 0, `full CLI expected exit 0, got ${fullCli.status}\nstderr: ${fullCli.stderr}`);
  assert.match(fullCli.stdout, /\[compat_scan\]/);
  assert.match(fullCli.stdout, /il2cpp \(\+1\/-0\/~1\)/);
  assert.match(fullCli.stdout, /compat_report\.md/);

  const fullJsonRaw = fs.readFileSync(path.join(verDir, 'compat_report.json'), 'utf8');
  const fullMdRaw = fs.readFileSync(path.join(verDir, 'compat_report.md'), 'utf8');
  const fullJson = JSON.parse(fullJsonRaw);
  assert.equal(fullJson.diffSummary.il2cpp.added, 1);
  assert.equal(fullJson.diffSummary.webui.pagesAdded, 1);
  assert.equal(fullJson.diffSummary.tables.baselineMissing, true);
  assert.equal(fullJson.diffSummary.workshopApi.formatMax, 23);
  assert.match(fullMdRaw, /- 四层 diff：/);
  const dirtyWsUnit = fullJson.units.find((u) => u.name === 'dirty_ws');
  assert.equal(dirtyWsUnit.level, 'GREEN');
  assert.ok(dirtyWsUnit.tags.includes('DIRTY'), 'GREEN dirty unit must carry DIRTY tag');

  const modCli = spawnSync(process.execPath, [compatScanPath, verDir, '--game-dir', gameDir, '--workspace', ws, '--mod', 'dirty_ws'], { encoding: 'utf8' });
  assert.equal(modCli.status, 0, `--mod CLI expected exit 0, stderr: ${modCli.stderr}`);
  assert.match(modCli.stdout, /\[compat_scan --mod dirty_ws\]/);
  assert.match(modCli.stdout, /level=GREEN/);
  assert.match(modCli.stdout, /tags=\[DIRTY\]/);
  assert.equal(fs.readFileSync(path.join(verDir, 'compat_report.json'), 'utf8'), fullJsonRaw, '--mod MUST NOT overwrite compat_report.json');
  assert.equal(fs.readFileSync(path.join(verDir, 'compat_report.md'), 'utf8'), fullMdRaw, '--mod MUST NOT overwrite compat_report.md');
});
