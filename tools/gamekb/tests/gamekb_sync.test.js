'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../../..');
const gamekbToolsDir = path.join(repoRoot, 'suite', 'tools', 'gamekb');
const syncScriptPath = path.join(gamekbToolsDir, 'gamekb_sync.ps1');
const libScriptPath = path.join(gamekbToolsDir, 'gamekb_sync_lib.ps1');
const realGameDir = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log';

let paramBlockVerified = false;

function psQuote(s) {
  return "'" + String(s).replace(/'/g, "''") + "'";
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex').toUpperCase();
}

function assertAsciiAndLineLimit(filePath, maxLines, label) {
  const buf = fs.readFileSync(filePath);
  assert.ok(!(buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf), `${label} must not have UTF-8 BOM`);
  for (let i = 0; i < buf.length; i++) {
    assert.ok(buf[i] < 0x80, `${label} contains non-ASCII byte 0x${buf[i].toString(16)} at offset ${i}`);
  }
  const text = buf.toString('ascii');
  assert.doesNotMatch(text, /Tee-Object\b[^\r\n]*-Append/i, `${label} must not use Tee-Object -Append`);
  const lineCount = text.split(/\r?\n/).length;
  assert.ok(lineCount <= maxLines, `${label} physical lines ${lineCount} > ${maxLines}`);
  return text;
}

function assertAstValid(filePath, label) {
  const psCmd = [
    '$tokens = $null; $errors = $null;',
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile(${psQuote(filePath)}, [ref]$tokens, [ref]$errors);`,
    'if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
    'exit 0',
  ].join(' ');
  const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { encoding: 'utf8' });
  assert.equal(res.status, 0, `${label} PS 5.1 AST parse failed:\n${res.stderr}\n${res.stdout}`);
}

function assertSyncParamBlock() {
  const psCmd = [
    '$tokens = $null; $errors = $null;',
    `$ast = [System.Management.Automation.Language.Parser]::ParseFile(${psQuote(syncScriptPath)}, [ref]$tokens, [ref]$errors);`,
    'if ($errors -and $errors.Count -gt 0) { $errors | ForEach-Object { Write-Error $_.Message }; exit 1 }',
    "if (-not $ast.ParamBlock) { Write-Error 'Missing top-level param() block'; exit 2 }",
    "$hasCB = @($ast.ParamBlock.Attributes | Where-Object { $_.TypeName.Name -ieq 'CmdletBinding' }).Count -gt 0;",
    "if (-not $hasCB) { Write-Error 'Missing [CmdletBinding()] attribute'; exit 3 }",
    '$params = @{};',
    'foreach ($p in $ast.ParamBlock.Parameters) {',
    '  $n = $p.Name.VariablePath.UserPath;',
    '  $params[$n] = if ($p.DefaultValue) { $p.DefaultValue.Extent.Text } else { "" };',
    '}',
    "foreach ($req in @('AutoProbe', 'SkipWorkshopValidate', 'KeepVersions', 'GameDir', 'KbRoot', 'Stamp')) {",
    "  if (-not $params.ContainsKey($req)) { Write-Error ('Missing parameter: ' + $req); exit 4 }",
    '}',
    "if ($params['KeepVersions'] -ne '2') { Write-Error ('KeepVersions default expected 2, got: ' + $params['KeepVersions']); exit 5 }",
    'exit 0',
  ].join(' ');
  const res = spawnSync('powershell', ['-NoProfile', '-Command', psCmd], { encoding: 'utf8' });
  assert.equal(res.status, 0, `PS 5.1 AST / ParamBlock check failed:\n${res.stderr}\n${res.stdout}`);
  paramBlockVerified = true;
}

function runLibJson(psBody) {
  assert.ok(fs.existsSync(libScriptPath), 'gamekb_sync_lib.ps1 must exist for library tests');
  assertAstValid(libScriptPath, 'gamekb_sync_lib.ps1');
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `. ${psQuote(libScriptPath)}`,
    psBody,
  ].join('\n');
  const res = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', script], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `PS lib invocation failed (exit ${res.status}):\nstderr:\n${res.stderr}\nstdout:\n${res.stdout}`);
  return JSON.parse(res.stdout.trim());
}

function runSyncFile(args) {
  if (!paramBlockVerified) {
    assertSyncParamBlock();
  }
  return spawnSync(
    'powershell',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', syncScriptPath, ...args],
    { encoding: 'utf8' }
  );
}

test('1. ASCII-only, no Tee-Object -Append, line limits, PS 5.1 AST and ParamBlock contract', () => {
  assertAsciiAndLineLimit(syncScriptPath, 500, 'gamekb_sync.ps1');
  assertSyncParamBlock();
  if (fs.existsSync(libScriptPath)) {
    assertAsciiAndLineLimit(libScriptPath, 300, 'gamekb_sync_lib.ps1');
    assertAstValid(libScriptPath, 'gamekb_sync_lib.ps1');
  }
});

test('2. Review Focus #1: Restore-SyncHoldPlugins recovers nested crash residue without losing existing files', (t) => {
  const tmpGame = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-hold-'));
  t.after(() => fs.rmSync(tmpGame, { recursive: true, force: true }));

  const pluginsDir = path.join(tmpGame, 'BepInEx', 'plugins');
  const holdDir = path.join(tmpGame, 'BepInEx', 'plugins._sync_hold');
  fs.mkdirSync(path.join(holdDir, 'Sub'), { recursive: true });
  fs.mkdirSync(path.join(pluginsDir, 'Sub'), { recursive: true });

  fs.writeFileSync(path.join(holdDir, 'A.dll'), 'held-A-bytes', 'utf8');
  fs.writeFileSync(path.join(holdDir, 'Sub', 'B.dll'), 'held-B-bytes', 'utf8');
  fs.writeFileSync(path.join(pluginsDir, 'Sub', 'Existing.dll'), 'existing-sub-bytes', 'utf8');
  fs.writeFileSync(path.join(pluginsDir, 'Conflict.dll'), 'new-conflict-bytes', 'utf8');
  fs.writeFileSync(path.join(holdDir, 'Conflict.dll'), 'held-conflict-bytes', 'utf8');
  fs.writeFileSync(path.join(pluginsDir, 'Same.dll'), 'same-bytes', 'utf8');
  fs.writeFileSync(path.join(holdDir, 'Same.dll'), 'same-bytes', 'utf8');

  const out = runLibJson(`
    $count = Restore-SyncHoldPlugins -GameDir ${psQuote(tmpGame)}
    @{ count = $count } | ConvertTo-Json -Compress
  `);

  assert.ok(out.count >= 3, `expected >= 3 restored entries, got ${out.count}`);
  assert.equal(fs.existsSync(holdDir), false, '_sync_hold directory must be deleted after recovery');
  assert.equal(fs.readFileSync(path.join(pluginsDir, 'A.dll'), 'utf8'), 'held-A-bytes');
  assert.equal(fs.readFileSync(path.join(pluginsDir, 'Sub', 'B.dll'), 'utf8'), 'held-B-bytes');
  assert.equal(fs.readFileSync(path.join(pluginsDir, 'Sub', 'Existing.dll'), 'utf8'), 'existing-sub-bytes');
  assert.equal(fs.readFileSync(path.join(pluginsDir, 'Conflict.dll'), 'utf8'), 'new-conflict-bytes');
  assert.equal(fs.readFileSync(path.join(pluginsDir, 'Same.dll'), 'utf8'), 'same-bytes');

  const recoveredFiles = fs.readdirSync(pluginsDir).filter((f) => f.startsWith('Conflict.dll.sync_hold_recovered'));
  assert.equal(recoveredFiles.length, 1, 'conflicting held file must be preserved without overwriting existing file');
  assert.equal(fs.readFileSync(path.join(pluginsDir, recoveredFiles[0]), 'utf8'), 'held-conflict-bytes');

  // Also verify Move-PluginsToSyncHold isolates non-probe plugins while leaving ConfigDumpProbe.dll in place
  fs.writeFileSync(path.join(pluginsDir, 'SurvivalLog.ConfigDumpProbe.dll'), 'probe', 'utf8');
  const holdOut = runLibJson(`
    $moved = Move-PluginsToSyncHold -GameDir ${psQuote(tmpGame)}
    @{ moved = $moved } | ConvertTo-Json -Compress
  `);
  assert.ok(holdOut.moved >= 4);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'SurvivalLog.ConfigDumpProbe.dll')), true, 'probe DLL must stay in plugins');
  assert.equal(fs.existsSync(path.join(pluginsDir, 'A.dll')), false, 'user plugin A.dll must move to _sync_hold');
  assert.equal(fs.existsSync(path.join(holdDir, 'A.dll')), true, 'user plugin A.dll must exist in _sync_hold');
  runLibJson(`$null = Restore-SyncHoldPlugins -GameDir ${psQuote(tmpGame)}; @{ ok = $true } | ConvertTo-Json -Compress`);
  assert.equal(fs.existsSync(path.join(pluginsDir, 'A.dll')), true, 'round-trip restore must bring A.dll back');
  assert.equal(fs.existsSync(holdDir), false, 'round-trip restore must remove _sync_hold');
});

test('3. Review Focus #3: 5-tuple resume vs .hotfix-prev, baseline selection, and KeepVersions=2 pruning', (t) => {
  const tmpKb = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-prune-'));
  t.after(() => fs.rmSync(tmpKb, { recursive: true, force: true }));

  const mkDir = (rel) => {
    const p = path.join(tmpKb, rel);
    fs.mkdirSync(p, { recursive: true });
    return p;
  };
  const writeMeta = (dir, buildid, ga, gm, ra, guide, partial) => {
    fs.writeFileSync(
      path.join(dir, 'meta.json'),
      JSON.stringify({
        buildid,
        runtime_assets_version: ra,
        sha256: {
          'GameAssembly.dll': ga,
          'global-metadata.dat': gm,
          'Mods/_Guide/ChangeLog_zh.md': guide,
        },
        partial,
      }, null, 2),
      'utf8'
    );
  };

  const d1 = mkDir('2026-12-20_100');
  const d2 = mkDir('2026-12-25_200');
  const d3 = mkDir('2026-12-30_300');
  const dHotOld = mkDir('2026-12-30_300.hotfix-prev');
  const dShots = mkDir('steam_shots');
  fs.writeFileSync(path.join(dShots, 'shot.png'), 'png', 'utf8');

  writeMeta(d1, 100, 'GA1', 'GM1', '1.0.1', 'GD1', false);
  writeMeta(d2, 200, 'GA2', 'GM2', '1.0.2', 'GD2', false);
  fs.mkdirSync(path.join(d2, 'tables'), { recursive: true });
  fs.writeFileSync(path.join(d2, 'tables', '_DONE.txt'), 'ok\n', 'utf8');
  fs.writeFileSync(path.join(d2, 'tables', '_index.json'), '{}', 'utf8');

  // Same 5-tuple as tupleA, missing tables/_DONE.txt => resume
  writeMeta(d3, 300, 'GA3', 'GM3', '1.0.3', 'GD3', true);
  fs.writeFileSync(path.join(dHotOld, 'marker.txt'), 'old-hotfix', 'utf8');

  const resResume = runLibJson(`
    $t = @{ BuildId = 300; GaSha = 'ga3'; GmSha = 'gm3'; RaVer = '1.0.3'; GuideSha = 'gd3' }
    $p = Resolve-SyncAction -KbRoot ${psQuote(tmpKb)} -Stamp '2026-12-30' -Tuple $t
    @{ action = $p.Action; dirName = $p.DirName } | ConvertTo-Json -Compress
  `);
  assert.equal(resResume.action, 'resume');
  assert.equal(resResume.dirName, '2026-12-30_300');

  // Changed 5-tuple (GuideSha changed) => old 2026-12-30_300 renamed to .hotfix-prev, action=hotfix
  fs.writeFileSync(path.join(d3, 'origin.txt'), 'from-d3', 'utf8');
  const resHotfix = runLibJson(`
    $t = @{ BuildId = 300; GaSha = 'GA3'; GmSha = 'GM3'; RaVer = '1.0.3'; GuideSha = 'GD3_NEW' }
    $p = Resolve-SyncAction -KbRoot ${psQuote(tmpKb)} -Stamp '2026-12-30' -Tuple $t
    @{ action = $p.Action; dirName = $p.DirName; hotfixPrev = $p.HotfixPrevDir } | ConvertTo-Json -Compress
  `);
  assert.equal(resHotfix.action, 'hotfix');
  assert.equal(fs.existsSync(d3), false, 'old same-day dir must have been moved to .hotfix-prev');
  assert.equal(fs.readFileSync(path.join(dHotOld, 'origin.txt'), 'utf8'), 'from-d3', 'new .hotfix-prev should replace old .hotfix-prev');

  // Recreate fresh 2026-12-30_300 and verify baseline lookup prioritizes .hotfix-prev, falls back for missing tables
  fs.mkdirSync(path.join(dHotOld, 'webui'), { recursive: true });
  fs.mkdirSync(d3, { recursive: true });
  writeMeta(d3, 300, 'GA3', 'GM3', '1.0.3', 'GD3_NEW', false);

  const baselines = runLibJson(`
    $bWeb = Find-BaselineForLayer -KbRoot ${psQuote(tmpKb)} -CurrentDirName '2026-12-30_300' -LayerSubPath 'webui' -HotfixPrevDir ${psQuote(dHotOld)}
    $bTab = Find-BaselineForLayer -KbRoot ${psQuote(tmpKb)} -CurrentDirName '2026-12-30_300' -LayerSubPath 'tables' -HotfixPrevDir ${psQuote(dHotOld)}
    $bWs  = Find-BaselineForLayer -KbRoot ${psQuote(tmpKb)} -CurrentDirName '2026-12-30_300' -LayerSubPath 'workshop_api' -HotfixPrevDir ${psQuote(dHotOld)}
    @{ webui = $bWeb; tables = $bTab; workshop = $bWs } | ConvertTo-Json -Compress
  `);
  assert.equal(baselines.webui, path.join(dHotOld, 'webui'));
  assert.equal(baselines.tables, path.join(d2, 'tables'));
  assert.equal(baselines.workshop, '');

  // Incomplete 2026-12-30_300 (no tables/_DONE.txt yet) must NOT prune anything
  const pruneIncomplete = runLibJson(`
    $r = Invoke-PruneGamekb -KbRoot ${psQuote(tmpKb)} -KeepVersions 2
    @{ pruned = $r.Pruned } | ConvertTo-Json -Compress
  `);
  assert.equal(pruneIncomplete.pruned, false);
  assert.equal(fs.existsSync(d1), true);
  assert.equal(fs.existsSync(dHotOld), true);

  // Mark 2026-12-30_300 complete (tables/_DONE.txt + all 4 diffs/diff_*.json)
  fs.mkdirSync(path.join(d3, 'tables'), { recursive: true });
  fs.writeFileSync(path.join(d3, 'tables', '_DONE.txt'), 'ok\n', 'utf8');
  fs.mkdirSync(path.join(d3, 'diffs'), { recursive: true });
  for (const f of ['diff_il2cpp.json', 'diff_webui.json', 'diff_tables.json', 'diff_workshop_api.json']) {
    fs.writeFileSync(path.join(d3, 'diffs', f), '{}', 'utf8');
  }

  // Verify noop once complete & 5-tuple matches
  const resNoop = runLibJson(`
    $t = @{ BuildId = 300; GaSha = 'GA3'; GmSha = 'GM3'; RaVer = '1.0.3'; GuideSha = 'GD3_NEW' }
    $p = Resolve-SyncAction -KbRoot ${psQuote(tmpKb)} -Stamp '2026-12-30' -Tuple $t
    @{ action = $p.Action } | ConvertTo-Json -Compress
  `);
  assert.equal(resNoop.action, 'noop');

  // Prune with KeepVersions=2: removes .hotfix-prev and 2026-12-20_100, keeps 2026-12-30_300, 2026-12-25_200, steam_shots
  const pruneRes = runLibJson(`
    $r = Invoke-PruneGamekb -KbRoot ${psQuote(tmpKb)} -KeepVersions 2
    @{ pruned = $r.Pruned; removed = @($r.Removed) } | ConvertTo-Json -Compress
  `);
  assert.equal(pruneRes.pruned, true);
  assert.equal(fs.existsSync(dHotOld), false, '.hotfix-prev must be unconditionally deleted');
  assert.equal(fs.existsSync(d1), false, 'oldest formal dir 2026-12-20_100 must be pruned');
  assert.equal(fs.existsSync(d2), true, 'second newest formal dir 2026-12-25_200 must be kept');
  assert.equal(fs.existsSync(d3), true, 'newest formal dir 2026-12-30_300 must be kept');
  assert.equal(fs.existsSync(dShots), true, 'non-version dir steam_shots must never be deleted');
});

test('4. Read-UnityVersion (Player.log fallback) and Read-WorkshopApiLimits (real mod.schema.json)', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-meta-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const fakeLog = path.join(tmpDir, 'Player.log');
  fs.writeFileSync(
    fakeLog,
    [
      'Input System module state changed to: Initialized.',
      '[Physics::Module] Initialized fallback backend.',
      '[Physics::Module] Id: 0xdecafbad',
      'Loading player data from data.unity3d',
      'Initialize engine version: 6000.2.7f2 (9f600a1b48e4)',
      'GfxDevice: creating device client',
    ].join('\n'),
    'utf8'
  );

  const realGuideDir = path.join(realGameDir, 'Mods', '_Guide');
  assert.ok(fs.existsSync(path.join(realGuideDir, 'schema', 'mod.schema.json')), 'real Mods/_Guide/schema/mod.schema.json must exist');

  const out = runLibJson(`
    $uvFallback = Read-UnityVersion -GameDir ${psQuote(tmpDir)} -PlayerLogPath ${psQuote(fakeLog)}
    $uvReal = Read-UnityVersion -GameDir ${psQuote(realGameDir)} -PlayerLogPath ${psQuote(fakeLog)}
    $lim = Read-WorkshopApiLimits -GuideDir ${psQuote(realGuideDir)}
    $limMissing = Read-WorkshopApiLimits -GuideDir ${psQuote(tmpDir)}
    @{
      uvFallback = $uvFallback
      uvReal = $uvReal
      formatMax = $lim.FormatMax
      apiMax = $lim.ApiMax
      missingFormat = $limMissing.FormatMax
    } | ConvertTo-Json -Compress
  `);

  assert.equal(out.uvFallback, '6000.2.7f2 (9f600a1b48e4)');
  assert.match(out.uvReal, /^6000\./);
  assert.equal(out.formatMax, 23);
  assert.equal(out.apiMax, 18);
  assert.equal(out.missingFormat, null);
});

test('5. Sandbox security markers, Clear-StaleInteropHash, and Merge-WorkshopValidateResult (exitCode=2 never reads stale JSON)', (t) => {
  const combinedSrc = fs.readFileSync(syncScriptPath, 'ascii') + '\n' + fs.readFileSync(libScriptPath, 'ascii');
  assert.match(combinedSrc, /DOORSTOP_DISABLE[^\r\n]*TRUE/, 'must inject DOORSTOP_DISABLE=TRUE');
  assert.match(combinedSrc, /SurvivalLog\.exe[^\r\n]*-nomods/, 'must launch SurvivalLog.exe directly with -nomods (avoids Steam URL arg confirmation popup)');
  assert.match(combinedSrc, /steam_appid\.txt/, 'must guard steam_appid.txt for direct SurvivalLog.exe launch');
  assert.match(combinedSrc, /\.gamekb-stamp\.json/, 'must read/write .gamekb-stamp.json');
  assert.match(combinedSrc, /assembly-hash\.txt/, 'must delete stale assembly-hash.txt');
  assert.match(combinedSrc, /CANNOT_VALIDATE/, 'must emit CANNOT_VALIDATE on validator exitCode 2 / timeout');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-val-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Test Clear-StaleInteropHash
  const interopDir = path.join(tmpDir, 'BepInEx', 'interop');
  fs.mkdirSync(interopDir, { recursive: true });
  const hashFile = path.join(interopDir, 'assembly-hash.txt');
  const stampFile = path.join(interopDir, '.gamekb-stamp.json');

  // Case A: mismatched globalMetadataSha256 => deletes assembly-hash.txt
  fs.writeFileSync(hashFile, 'OLD_HASH', 'utf8');
  fs.writeFileSync(stampFile, JSON.stringify({ gameAssemblySha256: 'GA1', globalMetadataSha256: 'GM_OLD' }), 'utf8');
  runLibJson(`$null = Clear-StaleInteropHash -GameDir ${psQuote(tmpDir)} -GaSha 'GA1' -GmSha 'GM_NEW'; @{ ok = $true } | ConvertTo-Json -Compress`);
  assert.equal(fs.existsSync(hashFile), false, 'stale assembly-hash.txt must be deleted when metadata SHA changes');

  // Case B: matching both SHAs => preserves assembly-hash.txt
  fs.writeFileSync(hashFile, 'NEW_HASH', 'utf8');
  fs.writeFileSync(stampFile, JSON.stringify({ gameAssemblySha256: 'GA1', globalMetadataSha256: 'GM_NEW' }), 'utf8');
  runLibJson(`$null = Clear-StaleInteropHash -GameDir ${psQuote(tmpDir)} -GaSha 'GA1' -GmSha 'GM_NEW'; @{ ok = $true } | ConvertTo-Json -Compress`);
  assert.equal(fs.existsSync(hashFile), true, 'fresh assembly-hash.txt must be preserved when both SHAs match');

  // Test Merge-WorkshopValidateResult: exitCode=2 MUST NOT read stale mod_report.json on disk
  const staleReportPath = path.join(tmpDir, 'mod_report.json');
  fs.writeFileSync(
    staleReportPath,
    JSON.stringify({
      reportFormat: 1,
      mods: [{ folder: 'mod_stale', id: 'com.stale', status: 'loaded', problems: 0, issues: [] }],
    }),
    'utf8'
  );

  const exit2Res = runLibJson(`
    $m = @{}
    $r = Merge-WorkshopValidateResult -MergedByFolder $m -ExitCode 2 -ReportPath ${psQuote(staleReportPath)} -TargetSlug 'mod_stale'
    @{
      ok = $r.Ok
      status = $r.Status
      readDisk = $r.ReadDiskReport
      entry = $m['mod_stale']
    } | ConvertTo-Json -Depth 5 -Compress
  `);
  assert.equal(exit2Res.ok, false);
  assert.equal(exit2Res.status, 'CANNOT_VALIDATE');
  assert.equal(exit2Res.readDisk, false, 'exitCode=2 must NEVER read stale disk mod_report.json');
  assert.equal(exit2Res.entry.status, 'CANNOT_VALIDATE');
  assert.equal(exit2Res.entry.exitCode, 2);

  const timeoutRes = runLibJson(`
    $m = @{}
    $r = Merge-WorkshopValidateResult -MergedByFolder $m -ExitCode 3 -ReportPath ${psQuote(staleReportPath)} -TimedOut $true
    @{ ok = $r.Ok; status = $r.Status; readDisk = $r.ReadDiskReport; entry = $m['__all__'] } | ConvertTo-Json -Depth 5 -Compress
  `);
  assert.equal(timeoutRes.ok, false);
  assert.equal(timeoutRes.status, 'CANNOT_VALIDATE');
  assert.equal(timeoutRes.readDisk, false, 'timeout must NEVER read stale disk mod_report.json');
  assert.equal(timeoutRes.entry.reason, 'timeout');

  // Test Merge-WorkshopValidateResult: multi-mod merge by folder (single-mod follow-up does not clobber loaded mods with notChecked)
  const run1Path = path.join(tmpDir, 'report1.json');
  const run2Path = path.join(tmpDir, 'report2.json');
  fs.writeFileSync(
    run1Path,
    JSON.stringify({
      reportFormat: 1,
      gameVersion: '1.3.26018',
      mods: [
        { folder: 'mod_a', source: 'external', id: 'com.a', status: 'loaded', problems: 0, resourceProblems: 0, issues: [] },
        { folder: 'mod_b', source: 'external', id: 'com.b', status: 'disabled', problems: 0, resourceProblems: 0, issues: [] },
      ],
    }),
    'utf8'
  );
  fs.writeFileSync(
    run2Path,
    JSON.stringify({
      reportFormat: 1,
      gameVersion: '1.3.26018',
      mods: [
        { folder: 'mod_a', source: 'external', id: 'com.a', status: 'notChecked', problems: 0, resourceProblems: 0, issues: [] },
        { folder: 'mod_b', source: 'external', id: 'com.b', status: 'loaded', problems: 1, resourceProblems: 0, issues: [{ level: 'warning', text: 'warn1' }] },
      ],
    }),
    'utf8'
  );

  const merged = runLibJson(`
    $m = @{}
    $null = Merge-WorkshopValidateResult -MergedByFolder $m -ExitCode 0 -ReportPath ${psQuote(run1Path)}
    $null = Merge-WorkshopValidateResult -MergedByFolder $m -ExitCode 4 -ReportPath ${psQuote(run2Path)} -TargetSlug 'mod_b'
    @{
      mod_a = $m['mod_a']
      mod_b = $m['mod_b']
    } | ConvertTo-Json -Depth 6 -Compress
  `);
  assert.equal(merged.mod_a.status, 'loaded', 'single-mod run notChecked must not overwrite already-loaded mod_a');
  assert.equal(merged.mod_b.status, 'loaded', 'single-mod run must update disabled mod_b');
  assert.equal(merged.mod_b.problems, 1);
  assert.equal(merged.mod_b.issues.length, 1);
});

test('6. Isolated -File CLI smoke: 5-tuple noop exits 0 and Gate 0 missing refuses -AutoProbe (zero real-dir writes)', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-cli-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  const steamApps = path.join(tmpRoot, 'steamapps');
  const tmpGame = path.join(steamApps, 'common', 'Survival Log');
  const tmpKb = path.join(tmpRoot, 'gamekb');
  fs.mkdirSync(path.join(tmpGame, 'SurvivalLog_Data', 'il2cpp_data', 'Metadata'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'SurvivalLog_Data', 'StreamingAssets', 'PackageManifest', 'MainPackage'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'Mods', '_Guide'), { recursive: true });

  fs.writeFileSync(path.join(steamApps, 'appmanifest_4164790.acf'), '"AppState"\n{\n  "buildid" "99999"\n}\n', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'GameAssembly.dll'), 'GA_BIN', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'SurvivalLog_Data', 'il2cpp_data', 'Metadata', 'global-metadata.dat'), 'GM_BIN', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'SurvivalLog_Data', 'StreamingAssets', 'PackageManifest', 'MainPackage', 'RuntimeAssets_MainPackage.version'), '1.3.999', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'Mods', '_Guide', 'ChangeLog_zh.md'), '# changelog\n', 'utf8');

  // Gate 0 missing + -AutoProbe must refuse launch with GATE0_INJECTION_MISSING
  const gateFail = runSyncFile(['-AutoProbe', '-GameDir', tmpGame, '-KbRoot', tmpKb, '-Stamp', '2026-12-30']);
  assert.notEqual(gateFail.status, 0, 'missing Gate 0 files must refuse -AutoProbe');
  assert.match(gateFail.stdout, /GATE0_INJECTION_MISSING/);

  // Populate Gate 0 files + matching complete snapshot => noop exit 0
  fs.writeFileSync(path.join(tmpGame, 'winhttp.dll'), 'w', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'doorstop_config.ini'), 'd', 'utf8');
  fs.mkdirSync(path.join(tmpGame, 'dotnet'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'BepInEx', 'core'), { recursive: true });
  fs.writeFileSync(path.join(tmpGame, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll'), 'b', 'utf8');

  const verDir = path.join(tmpKb, '2026-12-30_99999');
  fs.mkdirSync(path.join(verDir, 'tables'), { recursive: true });
  fs.writeFileSync(path.join(verDir, 'tables', '_DONE.txt'), 'ok\n', 'utf8');
  fs.writeFileSync(
    path.join(verDir, 'meta.json'),
    JSON.stringify({
      buildid: 99999,
      runtime_assets_version: '1.3.999',
      sha256: {
        'GameAssembly.dll': sha256Text('GA_BIN'),
        'global-metadata.dat': sha256Text('GM_BIN'),
        'Mods/_Guide/ChangeLog_zh.md': sha256Text('# changelog\n'),
      },
      partial: false,
    }, null, 2),
    'utf8'
  );

  const noopRes = runSyncFile(['-GameDir', tmpGame, '-KbRoot', tmpKb, '-Stamp', '2026-12-30']);
  assert.equal(noopRes.status, 0, `noop expected exit 0, got ${noopRes.status}\nstdout:\n${noopRes.stdout}\nstderr:\n${noopRes.stderr}`);
  assert.match(noopRes.stdout, /no update/i);
});

test('7. Fix Round 1 regressions: Update-MetaJson, resume HotfixPrevDir, fail-closed prune, non-AutoProbe stamp guard, single-mod args', (t) => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-r1-'));
  t.after(() => fs.rmSync(tmpRoot, { recursive: true, force: true }));

  // 7a. Update-MetaJson extracted from gamekb_sync.ps1 preserves interop_assembly_hash when -InteropHash omitted
  const metaDir = path.join(tmpRoot, 'meta_case');
  fs.mkdirSync(metaDir, { recursive: true });
  fs.writeFileSync(
    path.join(metaDir, 'meta.json'),
    JSON.stringify({ buildid: 1, interop_assembly_hash: 'KEEP_HASH_123', partial: false }, null, 2),
    'utf8'
  );
  const updOut = runLibJson(`
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile(${psQuote(syncScriptPath)}, [ref]$tokens, [ref]$errors)
    $fn = $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Update-MetaJson' }, $false) | Select-Object -First 1
    . ([scriptblock]::Create($fn.Extent.Text))
    Update-MetaJson -VerDir ${psQuote(metaDir)} -Partial $true
    $afterOmit = Read-Utf8Json -Path ${psQuote(path.join(metaDir, 'meta.json'))}
    Update-MetaJson -VerDir ${psQuote(metaDir)} -InteropHash 'UPDATED_HASH' -Partial $false
    $afterSet = Read-Utf8Json -Path ${psQuote(path.join(metaDir, 'meta.json'))}
    @{
      omitHash = $afterOmit.interop_assembly_hash
      omitPartial = $afterOmit.partial
      setHash = $afterSet.interop_assembly_hash
      setPartial = $afterSet.partial
    } | ConvertTo-Json -Compress
  `);
  assert.equal(updOut.omitHash, 'KEEP_HASH_123', 'omitting -InteropHash must preserve existing interop_assembly_hash');
  assert.equal(updOut.omitPartial, true);
  assert.equal(updOut.setHash, 'UPDATED_HASH');
  assert.equal(updOut.setPartial, false);

  // 7b. Resolve-SyncAction on resume populates HotfixPrevDir when <DirName>.hotfix-prev exists
  const kbResume = path.join(tmpRoot, 'kb_resume');
  const dCur = path.join(kbResume, '2026-12-30_500');
  const dHf = path.join(kbResume, '2026-12-30_500.hotfix-prev');
  fs.mkdirSync(dCur, { recursive: true });
  fs.mkdirSync(dHf, { recursive: true });
  fs.writeFileSync(
    path.join(dCur, 'meta.json'),
    JSON.stringify({
      buildid: 500,
      runtime_assets_version: '1.3.5',
      sha256: { 'GameAssembly.dll': 'GA5', 'global-metadata.dat': 'GM5', 'Mods/_Guide/ChangeLog_zh.md': 'GD5' },
      partial: true,
    }),
    'utf8'
  );
  const resSameDay = runLibJson(`
    $t = @{ BuildId = 500; GaSha = 'GA5'; GmSha = 'GM5'; RaVer = '1.3.5'; GuideSha = 'GD5' }
    $p = Resolve-SyncAction -KbRoot ${psQuote(kbResume)} -Stamp '2026-12-30' -Tuple $t
    @{ action = $p.Action; hotfixPrev = $p.HotfixPrevDir } | ConvertTo-Json -Compress
  `);
  assert.equal(resSameDay.action, 'resume');
  assert.equal(resSameDay.hotfixPrev, dHf, 'same-day resume must populate HotfixPrevDir when .hotfix-prev exists');

  const resCrossDay = runLibJson(`
    $t = @{ BuildId = 500; GaSha = 'GA5'; GmSha = 'GM5'; RaVer = '1.3.5'; GuideSha = 'GD5' }
    $p = Resolve-SyncAction -KbRoot ${psQuote(kbResume)} -Stamp '2026-12-31' -Tuple $t
    @{ action = $p.Action; hotfixPrev = $p.HotfixPrevDir } | ConvertTo-Json -Compress
  `);
  assert.equal(resCrossDay.action, 'resume');
  assert.equal(resCrossDay.hotfixPrev, dHf, 'cross-day resume must also populate HotfixPrevDir when .hotfix-prev exists');

  // 7c. Invoke-PruneGamekb fails closed when newest meta.json is missing or corrupt
  const kbPrune = path.join(tmpRoot, 'kb_prune_fc');
  const oldVer = path.join(kbPrune, '2026-12-20_100');
  const midVer = path.join(kbPrune, '2026-12-25_200');
  const newVer = path.join(kbPrune, '2026-12-30_300');
  const strayHf = path.join(kbPrune, '2026-12-30_300.hotfix-prev');
  for (const d of [oldVer, midVer, newVer, strayHf]) fs.mkdirSync(d, { recursive: true });
  fs.mkdirSync(path.join(newVer, 'tables'), { recursive: true });
  fs.writeFileSync(path.join(newVer, 'tables', '_DONE.txt'), 'ok\n', 'utf8');
  fs.mkdirSync(path.join(newVer, 'diffs'), { recursive: true });
  for (const f of ['diff_il2cpp.json', 'diff_webui.json', 'diff_tables.json', 'diff_workshop_api.json']) {
    fs.writeFileSync(path.join(newVer, 'diffs', f), '{}', 'utf8');
  }
  const pruneMissingMeta = runLibJson(`
    $r = Invoke-PruneGamekb -KbRoot ${psQuote(kbPrune)} -KeepVersions 2
    @{ pruned = $r.Pruned } | ConvertTo-Json -Compress
  `);
  assert.equal(pruneMissingMeta.pruned, false, 'missing meta.json must fail-closed and skip pruning');
  assert.equal(fs.existsSync(oldVer), true);
  assert.equal(fs.existsSync(strayHf), true);

  fs.writeFileSync(path.join(newVer, 'meta.json'), '{not-valid-json', 'utf8');
  const pruneCorruptMeta = runLibJson(`
    $r = Invoke-PruneGamekb -KbRoot ${psQuote(kbPrune)} -KeepVersions 2
    @{ pruned = $r.Pruned } | ConvertTo-Json -Compress
  `);
  assert.equal(pruneCorruptMeta.pruned, false, 'corrupt meta.json must fail-closed and skip pruning');
  assert.equal(fs.existsSync(oldVer), true);

  // 7d. Static checks: non-AutoProbe branch never writes .gamekb-stamp.json; single-mod uses full path without redundant -validate-mods; Process check precedes Restore-SyncHoldPlugins
  const syncSrc = fs.readFileSync(syncScriptPath, 'ascii');
  const nonAutoIdx = syncSrc.indexOf('} elseif (-not $tablesCollected -and (Test-Path -LiteralPath $doneMarker');
  const wsSectionIdx = syncSrc.indexOf('# ---- 5. Official workshop validation');
  assert.ok(nonAutoIdx > 0 && wsSectionIdx > nonAutoIdx, 'non-AutoProbe branch must be locatable');
  const nonAutoBranch = syncSrc.slice(nonAutoIdx, wsSectionIdx);
  assert.doesNotMatch(nonAutoBranch, /Write-Utf8NoBom[^\r\n]*\.gamekb-stamp\.json/, 'non-AutoProbe branch must NEVER write .gamekb-stamp.json');
  assert.match(nonAutoBranch, /\$stampMatches/, 'non-AutoProbe branch must verify existing stamp matches current binary SHAs');

  assert.match(
    syncSrc,
    /-validate-mods-strict -modpath "\{0\}" -validate-mods="\{1\}"/,
    'single-mod re-validate must omit redundant -validate-mods and quote full path'
  );
  assert.doesNotMatch(
    syncSrc,
    /-validate-mods -validate-mods-strict -modpath "\{0\}" -validate-mods=/,
    'single-mod re-validate must not pass redundant -validate-mods'
  );
  assert.match(syncSrc, /"RequireAnyKey"\\s\*:\\s\*true/, 'must guard Il2CppDumper config.json against RequireAnyKey=true hang');
  assert.match(syncSrc, /\$dProc\.WaitForExit\(600000\)/, 'must enforce bounded timeout on Il2CppDumper');
  assert.match(syncSrc, /-and \$gaSha -and \$gmSha/, 'non-AutoProbe stamp match must require non-empty SHAs');
  const autoBlockStart = syncSrc.indexOf('if ($AutoProbe) {');
  const procCheckPos = syncSrc.indexOf("Get-Process -Name 'SurvivalLog'", autoBlockStart);
  const restorePos = syncSrc.indexOf('Restore-SyncHoldPlugins -GameDir $game', autoBlockStart);
  assert.ok(procCheckPos > autoBlockStart && restorePos > procCheckPos, 'Get-Process SurvivalLog must run before Restore-SyncHoldPlugins');

  // 7e. End-to-end non-AutoProbe behavior in isolated tmpdir: stale/missing stamp keeps partial=true and never writes .gamekb-stamp.json
  const steamApps = path.join(tmpRoot, 'manual_fixture', 'steamapps');
  const tmpGame = path.join(steamApps, 'common', 'Survival Log');
  const tmpKb = path.join(tmpRoot, 'manual_fixture', 'gamekb');
  fs.mkdirSync(path.join(tmpGame, 'SurvivalLog_Data', 'il2cpp_data', 'Metadata'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'SurvivalLog_Data', 'StreamingAssets', 'PackageManifest', 'MainPackage'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'Mods', '_Guide'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'BepInEx', 'interop'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'BepInEx', 'core'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'dotnet'), { recursive: true });
  fs.mkdirSync(path.join(tmpGame, 'BepInEx', 'gamekb_tables', '1.3.777'), { recursive: true });
  fs.writeFileSync(path.join(tmpGame, 'winhttp.dll'), 'w', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'doorstop_config.ini'), 'd', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll'), 'b', 'utf8');
  fs.writeFileSync(path.join(steamApps, 'appmanifest_4164790.acf'), '"AppState"\n{\n  "buildid" "77777"\n}\n', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'GameAssembly.dll'), 'GA_MANUAL', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'SurvivalLog_Data', 'il2cpp_data', 'Metadata', 'global-metadata.dat'), 'GM_MANUAL', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'SurvivalLog_Data', 'StreamingAssets', 'PackageManifest', 'MainPackage', 'RuntimeAssets_MainPackage.version'), '1.3.777', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'Mods', '_Guide', 'ChangeLog_zh.md'), '# log\n', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'BepInEx', 'interop', 'assembly-hash.txt'), 'STALE_HASH', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'BepInEx', 'gamekb_tables', '1.3.777', '_DONE.txt'), 'tables=1\n', 'utf8');
  fs.writeFileSync(path.join(tmpGame, 'BepInEx', 'gamekb_tables', '1.3.777', '_index.json'), '{"tables":[]}', 'utf8');

  const manVerDir = path.join(tmpKb, '2026-12-30_77777');
  fs.mkdirSync(path.join(manVerDir, 'diffs'), { recursive: true });
  for (const f of ['diff_il2cpp.json', 'diff_webui.json', 'diff_workshop_api.json']) {
    fs.writeFileSync(path.join(manVerDir, 'diffs', f), '{"baselineMissing":true}', 'utf8');
  }
  fs.writeFileSync(
    path.join(manVerDir, 'meta.json'),
    JSON.stringify({
      buildid: 77777,
      runtime_assets_version: '1.3.777',
      interop_assembly_hash: 'PRIOR_HASH',
      sha256: {
        'GameAssembly.dll': sha256Text('GA_MANUAL'),
        'global-metadata.dat': sha256Text('GM_MANUAL'),
        'Mods/_Guide/ChangeLog_zh.md': sha256Text('# log\n'),
      },
      partial: true,
    }, null, 2),
    'utf8'
  );

  const manualRes = runSyncFile(['-GameDir', tmpGame, '-KbRoot', tmpKb, '-Stamp', '2026-12-30']);
  assert.equal(manualRes.status, 0, `manual resume expected exit 0, got ${manualRes.status}\nstdout:\n${manualRes.stdout}\nstderr:\n${manualRes.stderr}`);
  assert.equal(
    fs.existsSync(path.join(tmpGame, 'BepInEx', 'interop', '.gamekb-stamp.json')),
    false,
    'non-AutoProbe branch must NOT fabricate .gamekb-stamp.json'
  );
  const manMetaAfter = JSON.parse(fs.readFileSync(path.join(manVerDir, 'meta.json'), 'utf8'));
  assert.equal(manMetaAfter.partial, true, 'non-AutoProbe without verified stamp must keep partial=true');
  assert.equal(manMetaAfter.interop_assembly_hash, 'PRIOR_HASH', 'must not wipe existing interop_assembly_hash');
  assert.equal(fs.existsSync(path.join(manVerDir, 'tables', '_DONE.txt')), true, 'manual tables should still be collected');
  assert.equal(fs.existsSync(path.join(tmpGame, 'BepInEx', 'gamekb_tables')), false, 'empty BepInEx\\gamekb_tables dir must be removed after moving tables');
});

test('8. P2-10 regressions: Remove-EmptyDirSafe and ConvertTo-SafeJsonArray emit [] (never {}) for empty general', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-p210-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const emptyDir = path.join(tmpDir, 'empty_tables');
  const nonEmptyDir = path.join(tmpDir, 'nonempty_tables');
  fs.mkdirSync(emptyDir, { recursive: true });
  fs.mkdirSync(path.join(nonEmptyDir, '1.3.26019'), { recursive: true });

  const out = runLibJson(`
    Remove-EmptyDirSafe -Path ${psQuote(emptyDir)}
    Remove-EmptyDirSafe -Path ${psQuote(nonEmptyDir)}
    $jEmpty = '{"general":[]}' | ConvertFrom-Json
    $jObj   = '{"general":{}}' | ConvertFrom-Json
    $jNull  = '{"general":null}' | ConvertFrom-Json
    $jArr   = '{"general":["warn1","warn2"]}' | ConvertFrom-Json
    [ordered]@{
      fromEmpty = ConvertTo-SafeJsonArray -Value $jEmpty.general
      fromObj   = ConvertTo-SafeJsonArray -Value $jObj.general
      fromNull  = ConvertTo-SafeJsonArray -Value $jNull.general
      fromArr   = ConvertTo-SafeJsonArray -Value $jArr.general
      fromMissing = ConvertTo-SafeJsonArray -Value $null
    } | ConvertTo-Json -Depth 6 -Compress
  `);

  assert.equal(fs.existsSync(emptyDir), false, 'Remove-EmptyDirSafe must remove empty directory');
  assert.equal(fs.existsSync(nonEmptyDir), true, 'Remove-EmptyDirSafe must preserve non-empty directory');
  assert.ok(Array.isArray(out.fromEmpty) && out.fromEmpty.length === 0, 'empty [] general must serialize as JSON array []');
  assert.ok(Array.isArray(out.fromObj) && out.fromObj.length === 0, 'empty {} general must serialize as JSON array []');
  assert.ok(Array.isArray(out.fromNull) && out.fromNull.length === 0, 'null general must serialize as JSON array []');
  assert.ok(Array.isArray(out.fromMissing) && out.fromMissing.length === 0, 'missing general must serialize as JSON array []');
  assert.deepEqual(out.fromArr, ['warn1', 'warn2'], 'non-empty general array must preserve elements');
});
