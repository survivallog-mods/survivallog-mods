'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../../..');
const dotnetExe = path.join(repoRoot, 'sdk', 'dotnet', 'dotnet.exe');
const abiCheckDir = path.join(repoRoot, 'suite', 'tools', 'gamekb', 'AbiCheck');
const abiCheckExe = path.join(abiCheckDir, 'bin', 'Release', 'AbiCheck.exe');
const abiCheckDll = path.join(abiCheckDir, 'bin', 'Release', 'AbiCheck.dll');

const gameDir = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log';
const interopDir = path.join(gameDir, 'BepInEx', 'interop');
const coreDir = path.join(gameDir, 'BepInEx', 'core');
const gameDotnetDir = path.join(gameDir, 'dotnet');

function runAbiCheck(args) {
  assert.ok(fs.existsSync(abiCheckExe), `AbiCheck.exe not found: ${abiCheckExe}`);
  const res = spawnSync(abiCheckExe, args, { encoding: null });
  const stdoutBuf = res.stdout || Buffer.alloc(0);
  const stderr = (res.stderr || Buffer.alloc(0)).toString('utf8');
  if (stdoutBuf.length >= 3) {
    const hasBom = stdoutBuf[0] === 0xef && stdoutBuf[1] === 0xbb && stdoutBuf[2] === 0xbf;
    assert.equal(hasBom, false, 'AbiCheck stdout must be UTF-8 without BOM');
  }
  const stdout = stdoutBuf.toString('utf8');
  return { status: res.status, stdout, stderr };
}

function findLatestZip(releaseDir) {
  const files = fs.readdirSync(releaseDir).filter((f) => f.toLowerCase().endsWith('.zip'));
  assert.ok(files.length > 0, `No zip found in ${releaseDir}`);
  const parseVer = (name) => {
    const m = name.match(/v(\d+)\.(\d+)\.(\d+)/i);
    return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
  };
  files.sort((a, b) => {
    const va = parseVer(a);
    const vb = parseVer(b);
    for (let i = 0; i < 3; i++) {
      if (va[i] !== vb[i]) return vb[i] - va[i];
    }
    return b.localeCompare(a);
  });
  return path.join(releaseDir, files[0]);
}

function writeCsproj(dir, name, body) {
  fs.mkdirSync(dir, { recursive: true });
  const xml = [
    '<Project Sdk="Microsoft.NET.Sdk">',
    '  <PropertyGroup>',
    '    <TargetFramework>net6.0</TargetFramework>',
    `    <AssemblyName>${name}</AssemblyName>`,
    '    <AppendTargetFrameworkToOutputPath>false</AppendTargetFrameworkToOutputPath>',
    '    <ProduceReferenceAssembly>false</ProduceReferenceAssembly>',
    '    <ImplicitUsings>disable</ImplicitUsings>',
    '    <Nullable>disable</Nullable>',
    '  </PropertyGroup>',
    body || '',
    '</Project>',
  ].join('\n');
  const p = path.join(dir, `${name}.csproj`);
  fs.writeFileSync(p, xml, 'utf8');
  return p;
}

test('用例 1：扫描真实 PreDisasterLoot v1.0.0 zip 命中 DropItemFromBagAt (optional-param-added)', () => {
  const targetZip = path.join(repoRoot, 'PreDisasterLoot', 'release', 'SurvivalLog.PreDisasterLoot_v1.0.0.zip');
  assert.ok(fs.existsSync(targetZip), `Missing fixture: ${targetZip}`);

  const res = runAbiCheck([
    '--target', targetZip,
    '--interop', interopDir,
    '--core', coreDir,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  assert.equal(res.stderr.includes('AssemblyResolutionException'), false, `Unexpected AssemblyResolutionException:\n${res.stderr}`);

  const report = JSON.parse(res.stdout);
  assert.equal(report.dlls.length, 1);
  assert.equal(report.dlls[0].name, 'SurvivalLog.PreDisasterLoot.dll');
  assert.ok(report.dlls[0].totalRefs > 0);

  const hit = report.dlls[0].unresolved.find((u) => u.member === 'DropItemFromBagAt');
  assert.ok(hit, `Expected DropItemFromBagAt in unresolved, got: ${JSON.stringify(report.dlls[0].unresolved)}`);
  assert.equal(hit.kind, 'method');
  assert.equal(hit.declaringType, 'GameCore.HotUpdate.Battle.Logic.DropItemManager');
  assert.equal(hit.reason, 'optional-param-added');
  assert.equal(hit.hasThis, true);
  assert.equal(hit.expectedRet, 'bool');
  assert.ok(Array.isArray(hit.actualCandidates) && hit.actualCandidates.length > 0);
  const optCand = hit.actualCandidates.find((c) => c.addedOptionalCount > 0);
  assert.ok(optCand, `Expected candidate with addedOptionalCount > 0: ${JSON.stringify(hit.actualCandidates)}`);
  assert.equal(optCand.addedOptionalCount, 1);
  assert.equal(optCand.defaultValuesChanged, false);
  assert.equal(optCand.insertedNonTrailing, false);
});

test('用例 2：扫描真实 CraftQueue v1.0.2 zip 命中 get__lastPauseStack (missing-member)', () => {
  const targetZip = path.join(repoRoot, 'CraftQueue', 'release', 'SurvivalLog.CraftQueue_v1.0.2.zip');
  assert.ok(fs.existsSync(targetZip), `Missing fixture: ${targetZip}`);

  const res = runAbiCheck([
    '--target', targetZip,
    '--interop', interopDir,
    '--core', coreDir,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.dlls.length, 1);

  const hit = report.dlls[0].unresolved.find((u) => u.member === 'get__lastPauseStack');
  assert.ok(hit, `Expected get__lastPauseStack in unresolved, got: ${JSON.stringify(report.dlls[0].unresolved)}`);
  assert.equal(hit.kind, 'method');
  assert.equal(hit.reason, 'missing-member');
});

test('用例 3：扫描真实 ModCenter 最新 zip 覆盖双 DLL (MCShell.dll + SurvivalLog.ModCenter.dll)', () => {
  const latestZip = findLatestZip(path.join(repoRoot, 'ModCenter', 'release'));
  const res = runAbiCheck([
    '--target', latestZip,
    '--interop', interopDir,
    '--core', coreDir,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.dlls.length, 2, `Expected 2 DLLs, got: ${JSON.stringify(report.dlls.map((d) => d.name))}`);
  const names = report.dlls.map((d) => d.name).sort();
  assert.deepEqual(names, ['MCShell.dll', 'SurvivalLog.ModCenter.dll']);
});

test('用例 4：动态编译双版本夹具精准检出 static-mismatch / return-type-changed / optional-param-added 与 insertedNonTrailing', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abicheck-fixture-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const targetV1Dir = path.join(tmpDir, 'TargetV1');
  const targetV2Dir = path.join(tmpDir, 'TargetV2');
  const callerDir = path.join(tmpDir, 'Caller');
  const fakeInterop = path.join(tmpDir, 'interop_v2');
  const fakeCore = path.join(tmpDir, 'core');
  fs.mkdirSync(fakeInterop, { recursive: true });
  fs.mkdirSync(fakeCore, { recursive: true });

  const v1Proj = writeCsproj(targetV1Dir, 'TargetFixture');
  fs.writeFileSync(
    path.join(targetV1Dir, 'Target.cs'),
    [
      'namespace DemoGame {',
      '  public class Api {',
      '    public static void Flip(int x) {}',
      '    public static void RetChange(int x) {}',
      '    public static void OptAdd(int x) {}',
      '    public static void MidInsert(int a, string b) {}',
      '  }',
      '}',
    ].join('\n'),
    'utf8'
  );
  execFileSync(dotnetExe, ['build', v1Proj, '-c', 'Release', '--nologo'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const targetV1Dll = path.join(targetV1Dir, 'bin', 'Release', 'TargetFixture.dll');

  const callerProj = writeCsproj(
    callerDir,
    'CallerFixture',
    `  <ItemGroup><Reference Include="TargetFixture"><HintPath>${targetV1Dll}</HintPath><Private>false</Private></Reference></ItemGroup>`
  );
  fs.writeFileSync(
    path.join(callerDir, 'Caller.cs'),
    [
      'using DemoGame;',
      'namespace DemoMod {',
      '  public static class Entry {',
      '    public static void Run() {',
      '      Api.Flip(1);',
      '      Api.RetChange(2);',
      '      Api.OptAdd(3);',
      '      Api.MidInsert(4, "ok");',
      '    }',
      '  }',
      '}',
    ].join('\n'),
    'utf8'
  );
  execFileSync(dotnetExe, ['build', callerProj, '-c', 'Release', '--nologo'], { stdio: ['ignore', 'pipe', 'pipe'] });
  const callerDll = path.join(callerDir, 'bin', 'Release', 'CallerFixture.dll');

  const v2Proj = writeCsproj(targetV2Dir, 'TargetFixture');
  fs.writeFileSync(
    path.join(targetV2Dir, 'Target.cs'),
    [
      'namespace DemoGame {',
      '  public class Api {',
      '    public void Flip(int x) {}',
      '    public static bool RetChange(int x) => true;',
      '    public static void OptAdd(int x, bool flag = false) {}',
      '    public static void MidInsert(int a, bool extra, string b) {}',
      '  }',
      '}',
    ].join('\n'),
    'utf8'
  );
  execFileSync(dotnetExe, ['build', v2Proj, '-c', 'Release', '--nologo'], { stdio: ['ignore', 'pipe', 'pipe'] });
  fs.copyFileSync(path.join(targetV2Dir, 'bin', 'Release', 'TargetFixture.dll'), path.join(fakeInterop, 'TargetFixture.dll'));

  const res = runAbiCheck([
    '--target', callerDll,
    '--interop', fakeInterop,
    '--core', fakeCore,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  const report = JSON.parse(res.stdout);
  assert.equal(report.dlls.length, 1);
  const byMember = new Map(report.dlls[0].unresolved.map((u) => [u.member, u]));

  const flip = byMember.get('Flip');
  assert.ok(flip, `Expected Flip static-mismatch, got: ${JSON.stringify(report.dlls[0].unresolved)}`);
  assert.equal(flip.reason, 'static-mismatch');
  assert.equal(flip.hasThis, false);
  assert.ok(flip.actualCandidates.some((c) => c.hasThis === true));

  const retChange = byMember.get('RetChange');
  assert.ok(retChange, 'Expected RetChange return-type-changed');
  assert.equal(retChange.reason, 'return-type-changed');
  assert.equal(retChange.expectedRet, 'void');
  assert.ok(retChange.actualCandidates.some((c) => c.ret === 'bool'));

  const optAdd = byMember.get('OptAdd');
  assert.ok(optAdd, 'Expected OptAdd optional-param-added');
  assert.equal(optAdd.reason, 'optional-param-added');
  assert.ok(optAdd.actualCandidates.some((c) => c.addedOptionalCount === 1 && c.insertedNonTrailing === false));

  const midInsert = byMember.get('MidInsert');
  assert.ok(midInsert, 'Expected MidInsert param-mismatch');
  assert.equal(midInsert.reason, 'param-mismatch');
  assert.ok(midInsert.actualCandidates.some((c) => c.insertedNonTrailing === true));
});

test('用例 5：--verify-contract 核对 Zombie.TakeHpDamage 与嵌套静态常量类 TrapManager.TrapHudStatus（含 + 写法）', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abicheck-contract-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const contractPath = path.join(tmpDir, 'game-contract.json');
  const contract = {
    contractSpec: 1,
    verifiedGamekb: '',
    hooks: [
      {
        type: 'GameCore.HotUpdate.Battle.Logic.Zombie',
        member: 'TakeHpDamage',
        kind: 'harmony',
        sig: '(int,float)',
      },
    ],
    enums: [
      {
        type: 'TrapManager.TrapHudStatus',
        used: [1, 3],
        watchNew: true,
      },
      {
        type: 'GameCore.HotUpdate.Battle.Logic.TrapManager+TrapHudStatus',
        used: [1, 3],
        watchNew: true,
      },
    ],
  };
  fs.writeFileSync(contractPath, JSON.stringify(contract, null, 2), 'utf8');

  const res = runAbiCheck([
    '--verify-contract', contractPath,
    '--interop', interopDir,
    '--core', coreDir,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  const out = JSON.parse(res.stdout);

  assert.equal(out.hooks.length, 1);
  assert.equal(out.hooks[0].index, 0);
  assert.equal(out.hooks[0].ok, true);
  assert.equal(out.hooks[0].reason, null);
  assert.ok(typeof out.hooks[0].actual === 'string' && out.hooks[0].actual.includes('TakeHpDamage'));

  assert.equal(out.enums.length, 2);
  for (let i = 0; i < 2; i++) {
    const e = out.enums[i];
    assert.equal(e.index, i);
    assert.equal(e.ok, true, `enums[${i}] expected ok=true, got: ${JSON.stringify(e)}`);
    assert.deepEqual(e.missingUsed, []);
    const pet = e.allMembers.find((m) => m.name === 'PetCollecting' && m.value === 4);
    assert.ok(pet, `enums[${i}].allMembers must include PetCollecting=4, got: ${JSON.stringify(e.allMembers)}`);
    assert.ok(e.allMembers.some((m) => m.name === 'Armed' && m.value === 0));
    assert.ok(e.allMembers.some((m) => m.name === 'Prey' && m.value === 1));
    assert.ok(e.allMembers.some((m) => m.name === 'Halted' && m.value === 3));
  }

  assert.ok(fs.existsSync(abiCheckDll), `AbiCheck.dll should exist alongside AbiCheck.exe: ${abiCheckDll}`);
});

test('用例 6：.ctor 不沿 BaseType 继承匹配 System.Object..ctor()', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abicheck-ctor-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  const libDir = path.join(tmpDir, 'CtorLib');
  const fakeInterop = path.join(tmpDir, 'interop');
  const fakeCore = path.join(tmpDir, 'core');
  fs.mkdirSync(fakeInterop, { recursive: true });
  fs.mkdirSync(fakeCore, { recursive: true });

  const proj = writeCsproj(libDir, 'CtorFixture');
  fs.writeFileSync(
    path.join(libDir, 'OnlyIntCtor.cs'),
    [
      'namespace DemoCtor {',
      '  public class OnlyIntCtor {',
      '    public OnlyIntCtor(int x) {}',
      '  }',
      '}',
    ].join('\n'),
    'utf8'
  );
  execFileSync(dotnetExe, ['build', proj, '-c', 'Release', '--nologo'], { stdio: ['ignore', 'pipe', 'pipe'] });
  fs.copyFileSync(path.join(libDir, 'bin', 'Release', 'CtorFixture.dll'), path.join(fakeInterop, 'CtorFixture.dll'));

  const contractPath = path.join(tmpDir, 'game-contract.json');
  fs.writeFileSync(
    contractPath,
    JSON.stringify({
      contractSpec: 1,
      hooks: [
        { type: 'DemoCtor.OnlyIntCtor', member: '.ctor', kind: 'harmony', sig: '()' },
        { type: 'DemoCtor.OnlyIntCtor', member: '.ctor', kind: 'harmony', sig: '(int)' },
      ],
    }),
    'utf8'
  );

  const res = runAbiCheck([
    '--verify-contract', contractPath,
    '--interop', fakeInterop,
    '--core', fakeCore,
    '--dotnet', gameDotnetDir,
  ]);

  assert.equal(res.status, 0, `Expected exit 0, got ${res.status}\nstderr:\n${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.hooks.length, 2);
  assert.equal(out.hooks[0].ok, false, `Expected .ctor() to fail, got: ${JSON.stringify(out.hooks[0])}`);
  assert.equal(out.hooks[0].reason, 'param-mismatch');
  assert.equal(out.hooks[1].ok, true, `Expected .ctor(int) to pass, got: ${JSON.stringify(out.hooks[1])}`);
});

test('用例 7：损坏/截断的 global-metadata.dat 触发优雅降级（exit 0 且常规 hook/enum 仍正常校验）', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abicheck-badmeta-'));
  t.after(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Valid magic (0xFAB11BAF), version 31, tdSize=88 (divisible by 88), but out-of-bounds tdOff=0x100000.
  const badMeta = Buffer.alloc(256);
  badMeta.writeUInt32LE(0xfab11baf, 0);
  badMeta.writeInt32LE(31, 4);
  badMeta.writeInt32LE(0x100000, 40 * 4);
  badMeta.writeInt32LE(88, 41 * 4);
  const badMetaPath = path.join(tmpDir, 'global-metadata.dat');
  fs.writeFileSync(badMetaPath, badMeta);

  const contractPath = path.join(tmpDir, 'game-contract.json');
  fs.writeFileSync(
    contractPath,
    JSON.stringify({
      contractSpec: 1,
      hooks: [
        { type: 'GameCore.HotUpdate.Battle.Logic.Zombie', member: 'TakeHpDamage', kind: 'harmony', sig: '(int,float)' },
      ],
      enums: [
        { type: 'GameCore.HotUpdate.CompressFlavor', used: [0, 1] },
        { type: 'TrapManager.TrapHudStatus', used: [1, 3] },
      ],
    }),
    'utf8'
  );

  const res = runAbiCheck([
    '--verify-contract', contractPath,
    '--interop', interopDir,
    '--core', coreDir,
    '--dotnet', gameDotnetDir,
    '--metadata', badMetaPath,
  ]);

  assert.equal(res.status, 0, `Expected exit 0 graceful fallback, got ${res.status}\nstderr:\n${res.stderr}`);
  const out = JSON.parse(res.stdout);
  assert.equal(out.hooks[0].ok, true);
  assert.equal(out.enums[0].ok, true);
  assert.ok(out.enums[0].allMembers.length > 0);
  assert.equal(out.enums[1].ok, false);
  assert.deepEqual(out.enums[1].allMembers, []);
});
