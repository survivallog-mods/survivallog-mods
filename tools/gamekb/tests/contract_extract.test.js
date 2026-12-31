'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const toolsDir = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(toolsDir, '../../..');
const rosterCfgPath = path.join(toolsDir, 'suite-roster.json');
const rosterLibPath = path.join(toolsDir, 'lib', 'roster.js');
const csHooksLibPath = path.join(toolsDir, 'lib', 'cs_hooks.js');
const extractScriptPath = path.join(toolsDir, 'contract_extract.js');
const realGamekbDir = path.join(workspaceRoot, 'gamekb', '2026-12-25_27649819');
const realGuideDir = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log\\Mods\\_Guide';

function mkTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTmp(base, rel, content) {
  const full = path.join(base, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const text = typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n';
  fs.writeFileSync(full, text, 'utf8');
  return full;
}

function assertNoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must be UTF-8 without BOM`);
  return buf.toString('utf8');
}

function countPhysicalLines(filePath) {
  return assertNoBom(filePath).split(/\r?\n/).length;
}

test('Test 1: discoverRoster discovers active BepInEx repos, workshop mods, ModShared consumers, modIcons, and applies all exclusions', (t) => {
  const { discoverRoster } = require(rosterLibPath);
  const roster = discoverRoster(workspaceRoot, rosterCfgPath);

  const bepNames = roster.bepinex.map((b) => b.name);
  assert.ok(bepNames.length >= 26, `expected >= 26 active BepInEx repos, got ${bepNames.length}`);

  for (const excluded of ['suite', 'survivallog-skills', 'survivallog-workshop-mods', 'BackpackExpand', 'CabinetBurden', 'CabinetSize']) {
    assert.equal(bepNames.includes(excluded), false, `must exclude ${excluded}`);
  }
  for (const b of roster.bepinex) {
    assert.equal(b.modKind, 'bepinex');
    assert.equal(b.name.endsWith('.Tests'), false, `must not treat tests project as mod: ${b.name}`);
    assert.equal(b.csprojPath, path.join(b.repoDir, `SurvivalLog.${b.name}`, `SurvivalLog.${b.name}.csproj`));
    assert.equal(b.contractPath, path.join(b.projDir, 'game-contract.json'));
    assert.equal(b.releaseDir, path.join(b.repoDir, 'release'));
    assert.equal(b.binDllPath, path.join(b.projDir, 'bin', 'Release', `SurvivalLog.${b.name}.dll`));
    assert.ok(Array.isArray(b.csprojInfo.compileFiles));
  }

  const withTests = roster.bepinex.filter((b) => b.testsCsprojPath !== null).map((b) => b.name);
  assert.ok(withTests.length >= 6, `expected >= 6 test projects, got ${withTests.length}`);
  for (const expectedTestMod of ['AircraftCarrier', 'CodexHint', 'DailySurprise', 'EndlessGuard', 'RedAlertTowers', 'SaveMgr']) {
    assert.ok(withTests.includes(expectedTestMod), `expected testsCsprojPath for ${expectedTestMod}`);
  }

  const wsNames = roster.workshop.map((w) => w.name);
  assert.deepEqual(wsNames, [
    'challenge_pact',
    'collegegirl_look_cards',
    'collegegirl_look_replace',
    'difficulty_overclock_hardcore',
    'lucky_slots',
  ]);
  for (const w of roster.workshop) {
    assert.equal(w.modKind, 'workshop');
    assert.equal(w.contractPath, path.join(w.repoDir, 'contracts', `${w.name}.game-contract.json`));
  }
  const wsByName = new Map(roster.workshop.map((w) => [w.name, w]));
  assert.ok(wsByName.get('challenge_pact').testScriptPath.endsWith(path.join('tests', 'challenge_pact', 'run.py')));
  assert.ok(wsByName.get('collegegirl_look_cards').testScriptPath.endsWith(path.join('tests', 'collegegirl_look_cards', 'run.py')));
  assert.ok(wsByName.get('lucky_slots').testScriptPath.endsWith(path.join('tests', 'lucky_slots', 'run.py')));
  assert.equal(wsByName.get('collegegirl_look_replace').testScriptPath, null);
  assert.equal(wsByName.get('difficulty_overclock_hardcore').testScriptPath, null);

  assert.equal(roster.modShared.name, 'ModShared');
  assert.equal(roster.modShared.modKind, 'shared');
  assert.equal(roster.modShared.srcDir, path.join(workspaceRoot, 'suite', 'ModShared'));
  assert.equal(roster.modShared.contractPath, path.join(workspaceRoot, 'suite', 'tools', 'gamekb', 'modshared-contract.json'));
  assert.ok(roster.modShared.consumers.length >= 20, `expected >= 20 ModShared consumers, got ${roster.modShared.consumers.length}`);
  assert.ok(roster.modShared.consumers.includes('ModCenter'));
  assert.ok(roster.modShared.consumers.includes('AircraftCarrier'));
  assert.equal(roster.modShared.consumers.includes('CodexHint'), false);

  assert.ok(roster.modIcons instanceof Set);
  assert.ok(roster.modIcons.has('ac_aircraft_carrier.png'), 'modIcons must include ac_aircraft_carrier.png');
  assert.ok(roster.modIcons.has('eg_tesla_coil.png'), 'modIcons must include eg_tesla_coil.png');

  // Synthetic temp workspace verifying every exclusion rule deterministically
  const tmpWs = mkTmp(t, 'roster-excl-');
  const tmpCfg = writeTmp(tmpWs, 'suite/tools/gamekb/suite-roster.json', {
    archived: ['OldMod'],
    workshopRepo: 'ws-repo',
    sharedContracts: ['suite/tools/gamekb/modshared-contract.json'],
  });
  writeTmp(tmpWs, 'suite/ModShared/WelcomeTip.cs', 'namespace SurvivalLog.ModShared {}');
  writeTmp(tmpWs, 'suite/SurvivalLog.suite/SurvivalLog.suite.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'survivallog-skills/SurvivalLog.survivallog-skills/SurvivalLog.survivallog-skills.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'OldMod/SurvivalLog.OldMod/SurvivalLog.OldMod.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'NoExactProj/Other.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'TestsOnly/SurvivalLog.TestsOnly.Tests/SurvivalLog.TestsOnly.Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'ArchivedByContract/SurvivalLog.ArchivedByContract/SurvivalLog.ArchivedByContract.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'ArchivedByContract/SurvivalLog.ArchivedByContract/game-contract.json', { contractSpec: 1, verifiedGamekb: '', modScope: 'archived' });
  writeTmp(tmpWs, 'GoodMod/SurvivalLog.GoodMod/SurvivalLog.GoodMod.csproj',
    '<Project Sdk="Microsoft.NET.Sdk"><ItemGroup><Compile Include="../ModShared/WelcomeTip.cs" /><EmbeddedResource Include="Resources\\Good_Icon.PNG" /></ItemGroup></Project>');
  writeTmp(tmpWs, 'GoodMod/SurvivalLog.GoodMod/Plugin.cs', 'class P {}');
  writeTmp(tmpWs, 'GoodMod/SurvivalLog.GoodMod.Tests/SurvivalLog.GoodMod.Tests.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmpWs, 'ws-repo/mods/demo_ws/mod.json', { format: 23 });
  writeTmp(tmpWs, 'ws-repo/tests/demo_ws/run.py', 'print("ok")\n');

  const tmpRoster = discoverRoster(tmpWs, tmpCfg);
  assert.deepEqual(tmpRoster.bepinex.map((b) => b.name), ['GoodMod']);
  assert.ok(tmpRoster.bepinex[0].testsCsprojPath.endsWith('SurvivalLog.GoodMod.Tests.csproj'));
  assert.deepEqual(tmpRoster.modShared.consumers, ['GoodMod']);
  assert.ok(tmpRoster.modIcons.has('good_icon.png'));
  assert.deepEqual(tmpRoster.workshop.map((w) => w.name), ['demo_ws']);
  assert.ok(tmpRoster.workshop[0].testScriptPath.endsWith('run.py'));
});

test('Test 2: RedAlertTowers excludes PrismHitSound.cs from compileFiles and reports it in disabledSources', () => {
  const { discoverRoster } = require(rosterLibPath);
  const { extractModCandidates, checkContractDrift } = require(extractScriptPath);
  const roster = discoverRoster(workspaceRoot, rosterCfgPath);
  const rat = roster.bepinex.find((b) => b.name === 'RedAlertTowers');
  assert.ok(rat, 'RedAlertTowers must be discovered');

  const compileBases = rat.csprojInfo.compileFiles.map((f) => path.basename(f));
  assert.equal(compileBases.includes('PrismHitSound.cs'), false, 'PrismHitSound.cs must not be in compileFiles');

  const cand = extractModCandidates(rat, realGamekbDir, {
    migrateModdeps: path.join(toolsDir, 'moddeps.json'),
  });
  assert.ok(cand.disabledSources.includes('PrismHitSound.cs'), `expected PrismHitSound.cs in disabledSources, got ${JSON.stringify(cand.disabledSources)}`);
  assert.ok(cand.legacyModdeps && Array.isArray(cand.legacyModdeps.harmony), 'legacyModdeps must be attached when migrateModdeps provided');

  const hasFireDevice = cand.hooks.some((h) => h.member === 'FireDevice' && h.kind === 'harmony');
  const hasTakeHp = cand.hooks.some((h) => h.member === 'TakeHpDamage' && h.kind === 'harmony');
  assert.ok(hasFireDevice, 'must extract FireDevice from parameterless [HarmonyPatch] TargetMethod()');
  assert.ok(hasTakeHp, 'must extract TakeHpDamage from parameterless [HarmonyPatch] TargetMethod()');
  assert.ok(cand.tables.some((t) => t.table === 'Config_TowerDevice'), 'must extract Config_TowerDevice');

  const driftRes = checkContractDrift(rat, { contractSpec: 1, verifiedGamekb: '' }, realGamekbDir);
  assert.ok(driftRes.disabledSources.includes('PrismHitSound.cs'), 'checkContractDrift must also surface disabledSources');

  // Verify ModShared extraction from suite/ModShared/*.cs
  const msCand = extractModCandidates(roster.modShared, realGamekbDir);
  assert.equal(msCand.modKind, 'shared');
  assert.ok(msCand.tables.some((t) => t.table === 'Config_Bag'), 'ModShared must extract Config_Bag');
  assert.ok(msCand.tables.some((t) => t.table === 'Config_Furniture'), 'ModShared must extract Config_Furniture');
});

test('Test 3: JS selector intersection with webui/ drops mod-created selectors and never triggers DRIFT', (t) => {
  const { extractModCandidates, checkContractDrift } = require(extractScriptPath);
  const { parseCsproj } = require(path.join(toolsDir, 'lib', 'fs_helpers.js'));

  const tmp = mkTmp(t, 'webui-intersect-');
  const projDir = path.join(tmp, 'DemoMod', 'SurvivalLog.DemoMod');
  const csprojPath = writeTmp(tmp, 'DemoMod/SurvivalLog.DemoMod/SurvivalLog.DemoMod.csproj', [
    '<Project Sdk="Microsoft.NET.Sdk">',
    '  <ItemGroup><EmbeddedResource Include="shop.js" /></ItemGroup>',
    '</Project>',
  ].join('\n'));
  writeTmp(tmp, 'DemoMod/SurvivalLog.DemoMod/Plugin.cs', 'namespace SurvivalLog.DemoMod { class P {} }');
  writeTmp(tmp, 'DemoMod/SurvivalLog.DemoMod/shop.js', [
    'const s = document.getElementById("srShopNative");',
    'const c = document.querySelector(".shop-container");',
    'const m = document.querySelectorAll("#ce-rail");',
    'const a = document.getElementById("app");',
    'const x = document.querySelector(".shop-container .ce-custom-child");',
  ].join('\n'));

  const gamekbDir = path.join(tmp, 'gamekb');
  writeTmp(gamekbDir, 'webui/Root.html', '<div id="app"></div>');
  writeTmp(gamekbDir, 'webui/UI/ShopUI/ShopUI.html', '<style>.shop-container { display: flex; }</style><div class="shop-container"></div>');

  const entry = {
    name: 'DemoMod',
    modKind: 'bepinex',
    repoDir: path.join(tmp, 'DemoMod'),
    projDir,
    csprojPath,
    contractPath: path.join(projDir, 'game-contract.json'),
    csprojInfo: parseCsproj(csprojPath),
  };

  const cand = extractModCandidates(entry, gamekbDir);
  assert.ok(cand.webuiSelectors.includes('.shop-container'), 'official .shop-container must be kept');
  assert.ok(cand.webuiSelectors.includes('#app'), 'official #app must be kept');
  assert.equal(cand.webuiSelectors.includes('#srShopNative'), false, 'mod-created #srShopNative must be dropped');
  assert.equal(cand.webuiSelectors.includes('#ce-rail'), false, 'mod-created #ce-rail must be dropped');
  assert.equal(cand.webuiSelectors.includes('.shop-container .ce-custom-child'), false, 'selector with non-official class must be dropped');

  // Also verify against real gamekb webui
  const realCand = extractModCandidates(entry, realGamekbDir);
  assert.ok(realCand.webuiSelectors.includes('.shop-container'), 'official .shop-container must be kept against real webui');
  assert.equal(realCand.webuiSelectors.includes('#srShopNative'), false, '#srShopNative must be dropped against real webui');

  // JS selectors must NEVER trigger DRIFT
  const driftRes = checkContractDrift(entry, { contractSpec: 1, verifiedGamekb: '' }, gamekbDir);
  assert.equal(driftRes.drift.length, 0, `JS selectors must not trigger DRIFT, got ${JSON.stringify(driftRes.drift)}`);
  assert.equal(driftRes.stale.length, 0);
});

test('Test 4: Cross-mod reflection excluded, ignoreDrift wildcard honored, high-confidence DRIFT & STALE detected', (t) => {
  const { checkContractDrift } = require(extractScriptPath);
  const { parseCsproj } = require(path.join(toolsDir, 'lib', 'fs_helpers.js'));

  const tmp = mkTmp(t, 'drift-bep-');
  const projDir = path.join(tmp, 'DriftMod', 'SurvivalLog.DriftMod');
  const csprojPath = writeTmp(tmp, 'DriftMod/SurvivalLog.DriftMod/SurvivalLog.DriftMod.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmp, 'DriftMod/SurvivalLog.DriftMod/Hooks.cs', [
    'using System;',
    'using HarmonyLib;',
    'using GameCore.HotUpdate;',
    'namespace SurvivalLog.DriftMod {',
    '  [HarmonyPatch(typeof(GameCore.HotUpdate.Battle.Logic.Zombie), "TakeHpDamage")]',
    '  static class ZombiePatch { static void Prefix() {} }',
    '  [HarmonyPatch]',
    '  static class PowerPatch {',
    '    static object TargetMethod() => AccessTools.Method(typeof(GameCore.HotUpdate.Battle.Logic.PowerManager), "ConsumeStoredPower", new[] { typeof(float) });',
    '  }',
    '  static class Helper {',
    '    static void Init() {',
    '      var cross = AccessTools.TypeByName("SurvivalLog.CabinetBase.CabinetApi");',
    '      var mCross = AccessTools.Method(typeof(SurvivalLog.CabinetBase.CabinetApi), "GetContainers");',
    '      var bcl = AccessTools.Method(typeof(System.String), "Trim");',
    '      var ignored = AccessTools.Method(typeof(GameCore.HotUpdate.IgnoredBridge), "Ping");',
    '      var web = AccessTools.Method(typeof(Vuplex.WebView.Internal.BaseWebView), "HandleMessageEmitted", new[] { typeof(string) });',
    '      var d1 = cm._Config_Foo_Dict;',
    '      var d2 = cm._Config_Bar_Dict;',
    '      var n = EnumNotify_Cooking.CookingStart;',
    '      var ac = Ac_ToolTable_RefreshBag.SendAction();',
    '    }',
    '  }',
    '}',
  ].join('\n'));

  const entry = {
    name: 'DriftMod',
    modKind: 'bepinex',
    repoDir: path.join(tmp, 'DriftMod'),
    projDir,
    csprojPath,
    contractPath: path.join(projDir, 'game-contract.json'),
    csprojInfo: parseCsproj(csprojPath),
  };

  const contract = {
    contractSpec: 1,
    verifiedGamekb: '',
    ignoreDrift: ['SurvivalLog.CabinetBase.*', 'GameCore.HotUpdate.IgnoredBridge.*'],
    hooks: [
      { type: 'GameCore.HotUpdate.Battle.Logic.OldDeleted', member: 'GoneMethod', kind: 'harmony' },
    ],
    tables: [
      { table: 'Config_Bar', cols: '*' },
      { table: 'Config_OldRemoved', cols: ['ID'] },
    ],
    events: [
      { kind: 'notify', name: 'GameCore.HotUpdate.EnumNotify_Old.RemovedEvent' },
    ],
  };

  const res = checkContractDrift(entry, contract, path.join(tmp, 'empty-kb'));
  const driftItems = res.drift.map((d) => `${d.category}:${d.item}`);
  const staleItems = res.stale.map((s) => `${s.category}:${s.item}`);

  assert.ok(driftItems.some((x) => x.includes('hooks:') && x.includes('Zombie.TakeHpDamage')), `expected Zombie.TakeHpDamage DRIFT, got ${JSON.stringify(driftItems)}`);
  assert.ok(driftItems.some((x) => x.includes('hooks:') && x.includes('PowerManager.ConsumeStoredPower')), `expected PowerManager.ConsumeStoredPower DRIFT, got ${JSON.stringify(driftItems)}`);
  assert.ok(driftItems.some((x) => x.includes('hooks:') && x.includes('BaseWebView.HandleMessageEmitted')), `expected BaseWebView.HandleMessageEmitted DRIFT, got ${JSON.stringify(driftItems)}`);
  assert.ok(driftItems.includes('tables:Config_Foo'), `expected Config_Foo DRIFT, got ${JSON.stringify(driftItems)}`);
  assert.ok(driftItems.includes('events:EnumNotify_Cooking.CookingStart'), `expected EnumNotify_Cooking.CookingStart DRIFT, got ${JSON.stringify(driftItems)}`);

  assert.equal(driftItems.some((x) => x.includes('CabinetApi')), false, 'SurvivalLog.CabinetBase.CabinetApi must NOT trigger DRIFT');
  assert.equal(driftItems.some((x) => x.includes('IgnoredBridge')), false, 'ignoreDrift wildcard must suppress IgnoredBridge');
  assert.equal(driftItems.some((x) => x.includes('System.String')), false, 'System.* BCL reflection must NOT trigger DRIFT');
  assert.equal(driftItems.some((x) => x.includes('Config_Bar')), false, 'Config_Bar with cols:"*" must NOT trigger DRIFT');
  assert.equal(driftItems.some((x) => x.includes('Ac_ToolTable_RefreshBag')), false, 'Ac_* must NOT trigger DRIFT');

  assert.ok(staleItems.some((x) => x.includes('hooks:') && x.includes('OldDeleted.GoneMethod')), `expected OldDeleted.GoneMethod STALE, got ${JSON.stringify(staleItems)}`);
  assert.ok(staleItems.includes('tables:Config_OldRemoved'), `expected Config_OldRemoved STALE, got ${JSON.stringify(staleItems)}`);
  assert.ok(staleItems.some((x) => x.includes('events:') && x.includes('EnumNotify_Old.RemovedEvent')), `expected EnumNotify_Old.RemovedEvent STALE, got ${JSON.stringify(staleItems)}`);
});

test('Test 5: Workshop challenge_pact Lua whitelist filtering, workshop DRIFT/STALE, and CLI --extract / --check-drift', (t) => {
  const { discoverRoster } = require(rosterLibPath);
  const { extractModCandidates, checkContractDrift } = require(extractScriptPath);

  const roster = discoverRoster(workspaceRoot, rosterCfgPath);
  const cp = roster.workshop.find((w) => w.name === 'challenge_pact');
  assert.ok(cp, 'challenge_pact must be discovered');

  const cand = extractModCandidates(cp, realGamekbDir, { guideFallbackDir: realGuideDir });
  assert.equal(cand.format, 23);
  assert.equal(cand.api, 10);
  for (const blk of ['buffs', 'items', 'recipes', 'texts', 'windows']) {
    assert.ok(cand.blocks.includes(blk), `expected block ${blk}`);
  }
  assert.equal(cand.blocks.includes('$schema'), false, '$schema must be excluded');

  assert.ok(cand.luaApis.includes('event.on'), 'must extract official event.on');
  assert.ok(cand.luaApis.includes('time.day'), 'must extract official time.day');
  assert.equal(cand.luaApis.includes('diag.log'), false, 'local diag.log must be filtered out');
  assert.equal(cand.luaApis.includes('St.get'), false, 'local St.get must be filtered out');

  assert.ok(cand.luaEvents.includes('game_start'), 'must extract official game_start');
  assert.ok(cand.luaEvents.includes('day_start'), 'must extract official day_start');
  assert.ok(cand.luaEvents.includes('on_ui'), 'must extract official callback on_ui');
  assert.equal(cand.luaEvents.includes('on_ban'), false, 'local helper on_ban must be filtered out');

  // Workshop DRIFT & STALE check on temp fixture
  const tmp = mkTmp(t, 'ws-drift-');
  const modDir = path.join(tmp, 'mods', 'mini_ws');
  const modJsonPath = writeTmp(modDir, 'mod.json', { format: 23, api: 12 });
  writeTmp(modDir, 'data/content.json', { $schema: 'x', items: [], buffs: [] });
  writeTmp(modDir, 'scripts/main.lua', [
    'local diag = require("diag")',
    'event.on("game_start", function() diag.log("hi"); time.day() end)',
    'event.on("day_start", function() end)',
    'local function on_ban() end',
    'function M.on_ui(e) end',
  ].join('\n'));
  const wsEntry = {
    name: 'mini_ws',
    modKind: 'workshop',
    repoDir: tmp,
    modDir,
    modJsonPath,
    contractPath: path.join(tmp, 'contracts', 'mini_ws.game-contract.json'),
    testScriptPath: null,
  };
  const wsContract = {
    contractSpec: 1,
    modKind: 'workshop',
    verifiedGamekb: '',
    workshop: {
      format: 23,
      api: 10,
      blocks: ['items', 'removed_block'],
      luaEvents: ['game_start', 'removed_event'],
    },
  };
  const wsGamekbDir = path.join(tmp, 'ws-kb');
  writeTmp(wsGamekbDir, 'workshop_api/types/zh/slgame_mod_api.lua', [
    '---@alias SL.WorldEventName "game_start"|"day_start"',
    '---@class SL.Event.window.on_ui',
    'function event.on(name, fn) end',
    'function time.day() end',
  ].join('\n'));
  const wsDrift = checkContractDrift(wsEntry, wsContract, wsGamekbDir);
  const wsDriftItems = wsDrift.drift.map((d) => `${d.category}:${d.item}`);
  const wsStaleItems = wsDrift.stale.map((s) => `${s.category}:${s.item}`);
  assert.ok(wsDriftItems.includes('workshop:api:12'), `expected api drift, got ${JSON.stringify(wsDriftItems)}`);
  assert.ok(wsDriftItems.includes('workshop:block:buffs'), `expected buffs block drift, got ${JSON.stringify(wsDriftItems)}`);
  assert.ok(wsDriftItems.includes('workshop:luaEvent:day_start'), `expected day_start drift, got ${JSON.stringify(wsDriftItems)}`);
  assert.ok(wsDriftItems.includes('workshop:luaEvent:on_ui'), `expected on_ui drift, got ${JSON.stringify(wsDriftItems)}`);
  assert.ok(wsStaleItems.includes('workshop:block:removed_block'), `expected removed_block stale, got ${JSON.stringify(wsStaleItems)}`);
  assert.ok(wsStaleItems.includes('workshop:luaEvent:removed_event'), `expected removed_event stale, got ${JSON.stringify(wsStaleItems)}`);

  // CLI smoke: --extract --out & --check-drift --out
  const cliOut = path.join(tmp, 'out_extract.json');
  const r1 = spawnSync(process.execPath, [
    extractScriptPath,
    '--extract', 'RedAlertTowers',
    '--gamekb', realGamekbDir,
    '--migrate-moddeps', path.join(toolsDir, 'moddeps.json'),
    '--out', cliOut,
  ], { encoding: 'utf8' });
  assert.equal(r1.status, 0, `CLI --extract failed: ${r1.stderr}\n${r1.stdout}`);
  const outObj = JSON.parse(assertNoBom(cliOut));
  assert.equal(outObj.name, 'RedAlertTowers');
  assert.ok(outObj.disabledSources.includes('PrismHitSound.cs'));

  const cliDriftOut = path.join(tmp, 'out_drift.json');
  const r2 = spawnSync(process.execPath, [
    extractScriptPath,
    '--check-drift', 'challenge_pact',
    '--gamekb', realGamekbDir,
    '--out', cliDriftOut,
  ], { encoding: 'utf8' });
  assert.equal(r2.status, 0, `CLI --check-drift failed: ${r2.stderr}\n${r2.stdout}`);
  const driftOutObj = JSON.parse(assertNoBom(cliDriftOut));
  assert.equal(driftOutObj.name, 'challenge_pact');
  assert.ok(Array.isArray(driftOutObj.drift));

  const cliAllOut = path.join(tmp, 'out_all.json');
  const r3 = spawnSync(process.execPath, [
    extractScriptPath,
    '--extract', '--all',
    '--gamekb', realGamekbDir,
    '--out', cliAllOut,
  ], { encoding: 'utf8' });
  assert.equal(r3.status, 0, `CLI --extract --all failed: ${r3.stderr}\n${r3.stdout}`);
  const allArr = JSON.parse(assertNoBom(cliAllOut));
  assert.ok(Array.isArray(allArr) && allArr.length >= 32, `expected >= 32 entries from --all, got ${allArr.length}`);
});

test('Test 6: Physical line limits (roster.js <= 300, contract_extract.js <= 500) and UTF-8 without BOM', () => {
  const rosterJsonText = assertNoBom(rosterCfgPath);
  const rosterCfg = JSON.parse(rosterJsonText);
  assert.deepEqual(rosterCfg.archived, ['BackpackExpand', 'CabinetBurden', 'CabinetSize']);
  assert.equal(rosterCfg.workshopRepo, 'survivallog-workshop-mods');
  assert.deepEqual(rosterCfg.sharedContracts, ['suite/tools/gamekb/modshared-contract.json']);

  const rosterLines = countPhysicalLines(rosterLibPath);
  assert.ok(rosterLines <= 300, `lib/roster.js physical lines = ${rosterLines} > 300`);

  const csHooksLines = countPhysicalLines(csHooksLibPath);
  assert.ok(csHooksLines <= 300, `lib/cs_hooks.js physical lines = ${csHooksLines} > 300`);

  const extractLines = countPhysicalLines(extractScriptPath);
  assert.ok(extractLines <= 500, `contract_extract.js physical lines = ${extractLines} > 500`);
});

test('Test 7 (Fix Round 1): GetDeclaredMethods vs contract, reflect-type non-masking of Harmony, MakeByRefType sig, and cross-mod HarmonyPatch exclusion', (t) => {
  const { discoverRoster } = require(rosterLibPath);
  const { extractModCandidates, checkContractDrift } = require(extractScriptPath);
  const { parseCsproj } = require(path.join(toolsDir, 'lib', 'fs_helpers.js'));

  const tmp = mkTmp(t, 'fix-r1-');
  const projDir = path.join(tmp, 'FixMod', 'SurvivalLog.FixMod');
  const csprojPath = writeTmp(tmp, 'FixMod/SurvivalLog.FixMod/SurvivalLog.FixMod.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmp, 'FixMod/SurvivalLog.FixMod/Patches.cs', [
    'using HarmonyLib;',
    'using GameCore.HotUpdate.Battle.Logic;',
    'namespace SurvivalLog.FixMod {',
    '  [HarmonyPatch(typeof(SurvivalLog.OtherMod.Api), "Foo")]',
    '  static class CrossModPatch { static void Prefix() {} }',
    '  [HarmonyPatch]',
    '  static class ByRefPatch {',
    '    static object TargetMethod() => AccessTools.Method(typeof(EndlessManager), "FallMapPoint", new[] { typeof(int), typeof(string).MakeByRefType(), typeof(bool) });',
    '  }',
    '  static class BulkScan {',
    '    static void Init() {',
    '      var ms = AccessTools.GetDeclaredMethods(typeof(DropItemManager));',
    '    }',
    '  }',
    '}',
  ].join('\n'));

  const entry = {
    name: 'FixMod',
    modKind: 'bepinex',
    repoDir: path.join(tmp, 'FixMod'),
    projDir,
    csprojPath,
    contractPath: path.join(projDir, 'game-contract.json'),
    csprojInfo: parseCsproj(csprojPath),
  };

  // 1) MakeByRefType -> ref string; cross-mod [HarmonyPatch(typeof(SurvivalLog.OtherMod.Api), "Foo")] excluded
  const cand = extractModCandidates(entry, path.join(tmp, 'empty-kb'));
  const byRefHook = cand.hooks.find((h) => h.member === 'FallMapPoint');
  assert.ok(byRefHook, 'FallMapPoint hook must be extracted');
  assert.equal(byRefHook.sig, '(int,ref string,bool)', `expected ref string in sig, got ${byRefHook.sig}`);
  assert.equal(cand.hooks.some((h) => h.type.includes('SurvivalLog.OtherMod')), false, 'cross-mod HarmonyPatch must be excluded');

  // Verify live EndlessGuard FallBlocker.cs produces ref string
  const roster = discoverRoster(workspaceRoot, rosterCfgPath);
  const eg = roster.bepinex.find((b) => b.name === 'EndlessGuard');
  const egCand = extractModCandidates(eg, realGamekbDir);
  const egFall = egCand.hooks.find((h) => h.member === 'FallMapPoint');
  assert.ok(egFall && egFall.sig && egFall.sig.includes('ref string'), `EndlessGuard FallMapPoint must include ref string, got ${JSON.stringify(egFall)}`);

  // 2) GetDeclaredMethods(typeof(DropItemManager)) matches concrete contract DropItemManager.DropItemFromBagAt with 0 DRIFT & 0 STALE
  const okContract = {
    contractSpec: 1,
    verifiedGamekb: '',
    hooks: [
      { type: 'GameCore.HotUpdate.Battle.Logic.EndlessManager', member: 'FallMapPoint', kind: 'harmony' },
      { type: 'GameCore.HotUpdate.Battle.Logic.DropItemManager', member: 'DropItemFromBagAt', kind: 'reflect-method' },
    ],
  };
  const okDrift = checkContractDrift(entry, okContract, path.join(tmp, 'empty-kb'));
  assert.deepEqual(okDrift.drift, [], `expected 0 DRIFT, got ${JSON.stringify(okDrift.drift)}`);
  assert.deepEqual(okDrift.stale, [], `expected 0 STALE, got ${JSON.stringify(okDrift.stale)}`);

  // 3) Contract reflect-type must NOT mask a newly added [HarmonyPatch]
  const maskContract = {
    contractSpec: 1,
    verifiedGamekb: '',
    hooks: [
      { type: 'GameCore.HotUpdate.Battle.Logic.EndlessManager', member: '*', kind: 'reflect-type' },
      { type: 'GameCore.HotUpdate.Battle.Logic.DropItemManager', member: 'DropItemFromBagAt', kind: 'reflect-method' },
    ],
  };
  const maskDrift = checkContractDrift(entry, maskContract, path.join(tmp, 'empty-kb'));
  assert.ok(
    maskDrift.drift.some((d) => d.category === 'hooks' && d.item.includes('EndlessManager.FallMapPoint')),
    `contract reflect-type must NOT mask HarmonyPatch FallMapPoint, got ${JSON.stringify(maskDrift.drift)}`
  );
});

test('Test 8 (P1-6): ignoreStale filters STALE only and NEVER masks DRIFT, while ignoreDrift stays backwards compatible', (t) => {
  const { checkContractDrift } = require(extractScriptPath);
  const { parseCsproj } = require(path.join(toolsDir, 'lib', 'fs_helpers.js'));

  const tmp = mkTmp(t, 'ignore-stale-');
  const projDir = path.join(tmp, 'StaleMod', 'SurvivalLog.StaleMod');
  const csprojPath = writeTmp(tmp, 'StaleMod/SurvivalLog.StaleMod/SurvivalLog.StaleMod.csproj', '<Project Sdk="Microsoft.NET.Sdk"></Project>');
  writeTmp(tmp, 'StaleMod/SurvivalLog.StaleMod/Hooks.cs', [
    'using HarmonyLib;',
    'using GameCore.HotUpdate;',
    'namespace SurvivalLog.StaleMod {',
    '  [HarmonyPatch(typeof(GameCore.HotUpdate.RealDrifted), "LiveMethod")]',
    '  static class LivePatch { static void Prefix() {} }',
    '  [HarmonyPatch(typeof(GameCore.HotUpdate.LegacyIgnored), "SkipBoth")]',
    '  static class SkipPatch { static void Prefix() {} }',
    '  static class Tables { static void Use() { var d = cm._Config_LiveTable_Dict; } }',
    '}',
  ].join('\n'));

  const entry = {
    name: 'StaleMod',
    modKind: 'bepinex',
    repoDir: path.join(tmp, 'StaleMod'),
    projDir,
    csprojPath,
    contractPath: path.join(projDir, 'game-contract.json'),
    csprojInfo: parseCsproj(csprojPath),
  };

  const contract = {
    contractSpec: 1,
    verifiedGamekb: '',
    ignoreDrift: ['hooks:GameCore.HotUpdate.LegacyIgnored.*'],
    ignoreStale: [
      'hooks:GameCore.HotUpdate.DynamicLoop.*',
      'hooks:GameCore.HotUpdate.RealDrifted.LiveMethod',
      'tables:Config_LiveTable',
      'tables:Config_DynamicOnly',
    ],
    hooks: [
      { type: 'GameCore.HotUpdate.DynamicLoop', member: 'PatchedInLoop', kind: 'harmony' },
      { type: 'GameCore.HotUpdate.LegacyIgnored', member: 'OldRemoved', kind: 'harmony' },
      { type: 'GameCore.HotUpdate.TrulyStale', member: 'Gone', kind: 'harmony' },
    ],
    tables: [
      { table: 'Config_DynamicOnly', cols: ['ID'] },
    ],
  };

  const res = checkContractDrift(entry, contract, path.join(tmp, 'empty-kb'));
  const driftItems = res.drift.map((d) => `${d.category}:${d.item}`);
  const staleItems = res.stale.map((s) => `${s.category}:${s.item}`);

  // ignoreStale MUST NOT mask DRIFT even when matching RealDrifted.LiveMethod or Config_LiveTable
  assert.ok(driftItems.includes('hooks:GameCore.HotUpdate.RealDrifted.LiveMethod'), `ignoreStale must NOT mask hook drift: ${JSON.stringify(driftItems)}`);
  assert.ok(driftItems.includes('tables:Config_LiveTable'), `ignoreStale must NOT mask table drift: ${JSON.stringify(driftItems)}`);
  // ignoreDrift continues to mask both drift and stale
  assert.equal(driftItems.some((x) => x.includes('LegacyIgnored')), false, 'ignoreDrift must still mask drift');
  assert.equal(staleItems.some((x) => x.includes('LegacyIgnored')), false, 'ignoreDrift must still mask stale');
  // ignoreStale suppresses matching stale entries without suppressing non-matching stale
  assert.equal(staleItems.some((x) => x.includes('DynamicLoop')), false, 'ignoreStale must suppress matching hook stale');
  assert.equal(staleItems.some((x) => x.includes('Config_DynamicOnly')), false, 'ignoreStale must suppress matching table stale');
  assert.ok(staleItems.includes('hooks:GameCore.HotUpdate.TrulyStale.Gone'), `unmatched stale must remain: ${JSON.stringify(staleItems)}`);

  // Workshop ignoreStale: suppresses stale block/luaEvent without masking drift
  const modDir = path.join(tmp, 'mods', 'ws_stale');
  const modJsonPath = writeTmp(modDir, 'mod.json', { format: 23, api: 10 });
  writeTmp(modDir, 'data/c.json', { items: [], drifted_block: [] });
  const wsEntry = { name: 'ws_stale', modKind: 'workshop', repoDir: tmp, modDir, modJsonPath, contractPath: path.join(tmp, 'c.json') };
  const wsRes = checkContractDrift(wsEntry, {
    contractSpec: 1,
    modKind: 'workshop',
    ignoreStale: ['block:drifted_block', 'block:dynamic_stale_block'],
    workshop: { format: 23, api: 10, blocks: ['items', 'dynamic_stale_block'] },
  }, path.join(tmp, 'empty-kb'));
  assert.ok(wsRes.drift.some((d) => d.item === 'block:drifted_block'), 'workshop ignoreStale must NOT mask block drift');
  assert.deepEqual(wsRes.stale, [], 'workshop ignoreStale must suppress matching stale block');
});
