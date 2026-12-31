// compat_scan.js — 双轨全套件兼容性扫描编排器（Gate 0 + Pass 1/2 + 6 维契约 + 漂移检查）
// CLI: node compat_scan.js <verDir> [--mod <Name>] [--build-all] [--run-generators] [--game-dir <dir>] [--workspace <dir>] [--prev-ver <dir>]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readJson, writeJson, writeUtf8, sha256File, parseSemVer, compareSemVer, dirExists, asciiSort } = require('./lib/fs_helpers.js');
const { discoverRoster } = require('./lib/roster.js');
const { parseDump } = require('./dumpdiff.js');
const { checkContractDrift } = require('./contract_extract.js');
const { classifyAbiChange, evaluateBepInExContract } = require('./lib/contract_eval.js');
const { evaluateWorkshopContract } = require('./lib/workshop_eval.js');

const DEFAULT_GAME_DIR = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log';
const DEFAULT_WORKSPACE = path.resolve(__dirname, '../../..');
const ABICHECK_EXE = path.join(__dirname, 'AbiCheck', 'bin', 'Release', 'AbiCheck.exe');
const ABICHECK_DLL = path.join(__dirname, 'AbiCheck', 'bin', 'Release', 'AbiCheck.dll');
const LEVEL_RANK = { GREEN: 0, REVIEW: 1, L1: 2, 'DIRTY_SKIP(L1)': 2, L2: 3, 'DIRTY_SKIP(L2)': 3, L3: 4, BLOCK: 5 };

const fileExists = (p) => { if (!p) return false; try { return fs.statSync(p).isFile(); } catch { return false; } };
const safeReadJson = (p) => { if (!fileExists(p)) return null; try { return readJson(p); } catch { return null; } };
const normSha = (s) => (typeof s === 'string' && s.trim() ? s.trim().toLowerCase() : null);

function findPrevVerDir(verDir) {
  const abs = path.resolve(verDir);
  const parent = path.dirname(abs);
  const curName = path.basename(abs);
  if (!dirExists(parent)) return null;
  const dirs = fs.readdirSync(parent, { withFileTypes: true })
    .filter((e) => e.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d+$/.test(e.name) && e.name !== curName)
    .map((e) => e.name)
    .sort((a, b) => asciiSort(b, a));
  const older = dirs.find((d) => d < curName);
  return older ? path.join(parent, older) : null;
}

function checkGate0(verDir, gameDir, prevVerDir) {
  const meta = safeReadJson(path.join(verDir, 'meta.json')) || {};
  const prevDir = prevVerDir || findPrevVerDir(verDir);
  const prevMeta = prevDir ? safeReadJson(path.join(prevDir, 'meta.json')) : null;

  // 1. Injection chain 4-piece check
  const injectionMissing = [];
  if (!fileExists(path.join(gameDir, 'winhttp.dll'))) injectionMissing.push('winhttp.dll');
  if (!fileExists(path.join(gameDir, 'doorstop_config.ini'))) injectionMissing.push('doorstop_config.ini');
  if (!dirExists(path.join(gameDir, 'dotnet'))) injectionMissing.push('dotnet/');
  if (!fileExists(path.join(gameDir, 'BepInEx', 'core', 'BepInEx.Unity.IL2CPP.dll'))) {
    injectionMissing.push('BepInEx/core/BepInEx.Unity.IL2CPP.dll');
  }
  const injectionChainOk = injectionMissing.length === 0;

  // 2. Interop freshness strictly via SHA256 stamp (NEVER LastWriteTime)
  let interopFresh = false;
  let interopReason = '';
  const interopDir = path.join(gameDir, 'BepInEx', 'interop');
  const stamp = safeReadJson(path.join(interopDir, '.gamekb-stamp.json'));
  const stampGa = normSha(stamp?.gameAssemblySha256 ?? stamp?.GameAssemblySha256);
  const stampGm = normSha(stamp?.globalMetadataSha256 ?? stamp?.GlobalMetadataSha256);
  const metaGa = normSha(meta?.sha256?.['GameAssembly.dll']);
  const metaGm = normSha(meta?.sha256?.['global-metadata.dat']);
  const gameGaPath = path.join(gameDir, 'GameAssembly.dll');
  const gameGmPath = path.join(gameDir, 'SurvivalLog_Data', 'il2cpp_data', 'Metadata', 'global-metadata.dat');
  const liveGa = fileExists(gameGaPath) ? normSha(sha256File(gameGaPath)) : null;
  const liveGm = fileExists(gameGmPath) ? normSha(sha256File(gameGmPath)) : null;

  if (!dirExists(interopDir)) interopReason = 'interop directory missing';
  else if (!stampGa || !stampGm) interopReason = '.gamekb-stamp.json missing or incomplete';
  else if (metaGa && stampGa !== metaGa) interopReason = 'GameAssembly.dll SHA256 mismatch vs meta.json';
  else if (metaGm && stampGm !== metaGm) interopReason = 'global-metadata.dat SHA256 mismatch vs meta.json';
  else if (liveGa && stampGa !== liveGa) interopReason = 'GameAssembly.dll SHA256 mismatch vs live game';
  else if (liveGm && stampGm !== liveGm) interopReason = 'global-metadata.dat SHA256 mismatch vs live game';
  else if ((!metaGa && !liveGa) || (!metaGm && !liveGm)) interopReason = 'no reference GameAssembly.dll/global-metadata.dat SHA256 available';
  else interopFresh = true;

  // 3. Snapshot completeness
  const snapshotReasons = [];
  if (meta.partial === true) snapshotReasons.push('meta.json.partial=true');
  if (!fileExists(path.join(verDir, 'tables', '_DONE.txt'))) snapshotReasons.push('tables/_DONE.txt missing');
  const snapshotComplete = snapshotReasons.length === 0;

  // 4. Unity version change
  const unityVersion = String(meta.unity_version || '').trim();
  const prevUnityVersion = String(prevMeta?.unity_version || '').trim();
  const unityVersionChanged = Boolean(unityVersion && prevUnityVersion && unityVersion !== prevUnityVersion);

  return {
    injectionChainOk, injectionMissing, interopFresh, interopReason, snapshotComplete, snapshotReasons,
    unityVersion, prevUnityVersion, unityVersionChanged,
    partialScan: !injectionChainOk || !interopFresh || !snapshotComplete, prevVerDir: prevDir, meta,
  };
}

function selectBepInExBinary(entry, gameDir) {
  if (entry.releaseDir && dirExists(entry.releaseDir)) {
    const prefix = `SurvivalLog.${entry.name}_v`.toLowerCase();
    const candidates = fs.readdirSync(entry.releaseDir)
      .filter((f) => f.toLowerCase().endsWith('.zip') && f.toLowerCase().startsWith(prefix))
      .map((f) => {
        const full = path.join(entry.releaseDir, f);
        const ver = parseSemVer(f);
        const mtime = fs.statSync(full).mtimeMs;
        return ver ? { f, full, ver, mtime } : null;
      })
      .filter(Boolean);
    if (candidates.length) {
      candidates.sort((a, b) => compareSemVer(b.ver, a.ver) || (b.mtime - a.mtime));
      const top = candidates[0];
      return { binPath: top.full, binSource: `zip:v${top.ver.major}.${top.ver.minor}.${top.ver.patch}` };
    }
  }
  if (fileExists(entry.binDllPath)) return { binPath: entry.binDllPath, binSource: 'unreleased-bin' };
  const pluginPath = gameDir ? path.join(gameDir, 'BepInEx', 'plugins', `SurvivalLog.${entry.name}.dll`) : null;
  if (fileExists(pluginPath)) return { binPath: pluginPath, binSource: 'deployed-plugin' };
  return { binPath: null, binSource: 'no-prior-dll' };
}

function isExemptDirtyPath(relPath) {
  const norm = String(relPath).replace(/\\/g, '/').replace(/^"|"$/g, '').trim();
  return /(?:^|\/)(?:CHANGELOG\.md|DESIGN\.md|README\.md|VERIFY\.md|game-contract\.json)$/i.test(norm) || /(?:^|\/)(?:docs|发版物料)\//i.test(norm);
}

function isRepoDirty(entry) {
  if (!entry?.repoDir || !dirExists(entry.repoDir)) return { isDirty: false, dirtyFiles: [] };
  const args = entry.modKind === 'workshop'
    ? ['-c', 'core.quotepath=false', '-C', entry.repoDir, 'status', '--porcelain', '-uall', '--', `mods/${entry.name}`]
    : ['-c', 'core.quotepath=false', '-C', entry.repoDir, 'status', '--porcelain', '-uall'];
  const res = spawnSync('git', args, { encoding: 'utf8' });
  if (res.status !== 0) return { isDirty: false, dirtyFiles: [] };
  const dirtyFiles = [];
  for (const raw of (res.stdout || '').split(/\r?\n/)) {
    if (!raw.trim()) continue;
    let filePart = raw.slice(3).trim();
    const arrow = filePart.indexOf(' -> ');
    if (arrow >= 0) filePart = filePart.slice(arrow + 4).trim();
    filePart = filePart.replace(/^"|"$/g, '');
    if (!isExemptDirtyPath(filePart)) dirtyFiles.push(filePart);
  }
  return { isDirty: dirtyFiles.length > 0, dirtyFiles };
}

function createAbiCheckRunner(workspace) {
  const dotnetExe = path.join(workspace, 'sdk', 'dotnet', 'dotnet.exe');
  return (args) => {
    const cmd = fileExists(ABICHECK_EXE) ? ABICHECK_EXE : (fileExists(dotnetExe) ? dotnetExe : 'dotnet');
    const fullArgs = cmd === ABICHECK_EXE ? args : ['exec', ABICHECK_DLL, ...args];
    const res = spawnSync(cmd, fullArgs, { encoding: 'utf8', maxBuffer: 20 * 1024 * 1024 });
    if (res.status !== 0) throw new Error(`AbiCheck exit ${res.status}: ${(res.stderr || '').trim()}`);
    return JSON.parse(res.stdout.replace(/^\uFEFF/, ''));
  };
}

function runPass2Build(entry, workspace) {
  const dotnetExe = fileExists(path.join(workspace, 'sdk', 'dotnet', 'dotnet.exe'))
    ? path.join(workspace, 'sdk', 'dotnet', 'dotnet.exe')
    : 'dotnet';
  const findings = [];
  const b = spawnSync(dotnetExe, ['build', entry.csprojPath, '-c', 'Release', '--nologo'], { encoding: 'utf8' });
  if (b.status !== 0) {
    findings.push({ dim: 1, level: 'L3', code: 'PASS2_BUILD_FAILED', detail: `dotnet build failed (exit ${b.status})` });
    return { buildOk: false, testOk: null, findings };
  }
  let testOk = null;
  if (entry.testsCsprojPath) {
    const t = spawnSync(dotnetExe, ['test', entry.testsCsprojPath, '-c', 'Release', '--nologo'], { encoding: 'utf8' });
    testOk = t.status === 0;
    if (!testOk) findings.push({ dim: 1, level: 'L3', code: 'PASS2_TEST_FAILED', detail: `dotnet test failed (exit ${t.status})` });
  }
  return { buildOk: true, testOk, findings };
}

function computeUnitLevel(findings, isDirty) {
  let maxLvl = 'GREEN';
  for (const f of findings) {
    const l = f.level || 'GREEN';
    if ((LEVEL_RANK[l] ?? 0) > (LEVEL_RANK[maxLvl] ?? 0)) maxLvl = l;
  }
  if (isDirty && maxLvl === 'L1') return 'DIRTY_SKIP(L1)';
  if (isDirty && maxLvl === 'L2') return 'DIRTY_SKIP(L2)';
  return maxLvl;
}

function buildDiffSummary(di, dw, dt, dws) {
  const z = !dw ? 0 : (dw.root?.zoomHits?.length || 0)
    + Object.values(dw.pages?.changed || {}).reduce((n, p) => n + (p?.zoomHits?.length || 0), 0)
    + Object.values(dw.pages?.addedDetails || {}).reduce((n, p) => n + (p?.zoomHits?.length || 0), 0);
  return {
    il2cpp: { baselineMissing: Boolean(!di || di.baselineMissing), added: (di?.added || []).length, removed: (di?.removed || []).length, changed: Object.keys(di?.changed || {}).length },
    webui: { baselineMissing: Boolean(!dw || dw.baselineMissing), rootChanged: Boolean(dw?.root?.changed), pagesAdded: (dw?.pages?.added || []).length, pagesRemoved: (dw?.pages?.removed || []).length, pagesChanged: Object.keys(dw?.pages?.changed || {}).length, zoomHits: z },
    tables: { baselineMissing: Boolean(!dt || dt.baselineMissing), added: (dt?.addedTables || []).length, removed: (dt?.removedTables || []).length, changed: Object.keys(dt?.changedTables || {}).length },
    workshopApi: { baselineMissing: Boolean(!dws || dws.baselineMissing), formatMax: dws?.formatMax ?? null, apiMax: dws?.apiMax ?? null, changelogAdded: (dws?.changelogAdded || []).length },
  };
}

function formatDiffLine(ds) {
  if (!ds) return '';
  const il = ds.il2cpp.baselineMissing ? 'baselineMissing' : `+${ds.il2cpp.added}/-${ds.il2cpp.removed}/~${ds.il2cpp.changed}`;
  const wb = ds.webui.baselineMissing ? 'baselineMissing' : `${ds.webui.rootChanged ? 'Root, ' : ''}+${ds.webui.pagesAdded}/-${ds.webui.pagesRemoved}/~${ds.webui.pagesChanged}页, zoom=${ds.webui.zoomHits}`;
  const tb = ds.tables.baselineMissing ? 'baselineMissing' : `+${ds.tables.added}/-${ds.tables.removed}/~${ds.tables.changed}表`;
  const ws = `format=${ds.workshopApi.formatMax ?? '?'}/api=${ds.workshopApi.apiMax ?? '?'}${ds.workshopApi.baselineMissing ? ' (baselineMissing)' : `, changelog=+${ds.workshopApi.changelogAdded}`}`;
  return `il2cpp (${il}) | webui (${wb}) | tables (${tb}) | workshop_api (${ws})`;
}

function runCompatScan(opts) {
  const verDir = path.resolve(opts.verDir);
  const gameDir = path.resolve(opts.gameDir || DEFAULT_GAME_DIR);
  const workspace = path.resolve(opts.workspace || DEFAULT_WORKSPACE);
  const gate0 = checkGate0(verDir, gameDir, opts.prevVerDir ? path.resolve(opts.prevVerDir) : null);
  const roster = discoverRoster(workspace, opts.rosterCfgPath);

  const dumpPath = path.join(verDir, 'il2cpp', 'dump.cs');
  const dumpTypes = fileExists(dumpPath) ? parseDump(dumpPath) : null;
  const diffIl2cpp = safeReadJson(path.join(verDir, 'diffs', 'diff_il2cpp.json'));
  const diffWebui = safeReadJson(path.join(verDir, 'diffs', 'diff_webui.json'));
  const diffTables = safeReadJson(path.join(verDir, 'diffs', 'diff_tables.json'));
  const diffWorkshop = safeReadJson(path.join(verDir, 'diffs', 'diff_workshop_api.json'));
  const abiRunner = typeof opts.runAbiCheck === 'function' ? opts.runAbiCheck : createAbiCheckRunner(workspace);

  const interopArgs = ['--interop', path.join(gameDir, 'BepInEx', 'interop'), '--core', path.join(gameDir, 'BepInEx', 'core'), '--dotnet', path.join(gameDir, 'dotnet')];
  const canRunAbi = gate0.injectionChainOk && gate0.interopFresh;
  const sharedCtx = {
    verDir, prevVerDir: gate0.prevVerDir, gameDir, meta: gate0.meta, dumpTypes,
    diffIl2cpp, diffWebui, diffTables, diffWorkshop,
    unityVersionChanged: gate0.unityVersionChanged, modIcons: roster.modIcons,
    runGenerators: opts.runGenerators, forceRunGenerators: Boolean(opts.forceRunGenerators),
  };

  // Evaluate ModShared first so findings propagate to consumers
  const modSharedUnit = (() => {
    const ms = roster.modShared;
    const hasContract = fileExists(ms.contractPath);
    const contract = hasContract ? safeReadJson(ms.contractPath) : null;
    const findings = [];
    const tags = [];
    let drift = [], stale = [], disabledSources = [];
    if (!hasContract) {
      tags.push('MISSING_CONTRACT');
    } else {
      let abiVerifyResult = null;
      if (canRunAbi && ((contract?.hooks?.length) || (contract?.enums?.length))) {
        try { abiVerifyResult = abiRunner(['--verify-contract', ms.contractPath, ...interopArgs]); } catch { /* fallback dump */ }
      }
      const evalCtx = { ...sharedCtx, abiVerifyResult };
      const ev = evaluateBepInExContract(ms, contract, evalCtx);
      if (evalCtx._peCache && !sharedCtx._peCache) sharedCtx._peCache = evalCtx._peCache;
      findings.push(...ev.findings);
      tags.push(...ev.tags);
      if (dirExists(ms.srcDir)) {
        const dr = checkContractDrift(ms, contract, verDir, { guideFallbackDir: null });
        drift = dr.drift; stale = dr.stale; disabledSources = dr.disabledSources;
        if (drift.length) tags.push('DRIFT');
        if (stale.length) tags.push('STALE');
        if (disabledSources.length) tags.push('DISABLED_SOURCE');
      }
    }
    const level = computeUnitLevel(findings, false);
    return { name: ms.name, modKind: 'shared', binSource: 'source-only', isDirty: false, dirtyFiles: [], level, tags: [...new Set(tags)], findings, drift, stale, disabledSources, consumers: ms.consumers };
  })();

  const filterMod = opts.mod || null;
  const units = [];
  const bepList = filterMod ? roster.bepinex.filter((e) => e.name === filterMod) : roster.bepinex;
  const wsList = filterMod ? roster.workshop.filter((e) => e.name === filterMod) : roster.workshop;
  if (filterMod && !bepList.length && !wsList.length && filterMod !== 'ModShared') {
    throw new Error(`unknown mod: ${filterMod}`);
  }

  for (const entry of bepList) {
    const { binPath, binSource } = selectBepInExBinary(entry, gameDir);
    const { isDirty, dirtyFiles } = isRepoDirty(entry);
    const hasContract = fileExists(entry.contractPath);
    const contract = hasContract ? safeReadJson(entry.contractPath) : null;
    const findings = [];
    const tags = [];
    let drift = [], stale = [], disabledSources = [];

    if (!canRunAbi) {
      findings.push({ dim: 0, level: 'BLOCK', code: gate0.injectionChainOk ? 'GATE0_INTEROP_STALE' : 'GATE0_INJECTION_BROKEN', detail: gate0.interopReason || gate0.injectionMissing.join(', ') });
    } else if (binPath) {
      try {
        const scan = abiRunner(['--target', binPath, ...interopArgs]);
        for (const dll of scan?.dlls || []) {
          for (const issue of dll.unresolved || []) {
            const cls = classifyAbiChange(issue, diffIl2cpp, contract, dumpTypes);
            findings.push({
              dim: 1,
              level: cls.level,
              code: `ABI_${String(issue.reason || 'UNRESOLVED').toUpperCase()}`,
              upgradedByRule: cls.upgradedByRule,
              detail: `${dll.name}: ${issue.declaringType}.${issue.member} (${issue.reason}${cls.upgradedByRule ? `, ${cls.upgradedByRule}` : ''})`,
            });
          }
        }
      } catch (err) {
        findings.push({ dim: 1, level: 'L3', code: 'ABICHECK_ERROR', detail: err.message });
      }
    }

    if (opts.buildAll && canRunAbi) {
      const p2Runner = typeof opts.runPass2 === 'function' ? opts.runPass2 : runPass2Build;
      const p2 = p2Runner(entry, workspace);
      findings.push(...p2.findings);
      if (p2.buildOk && fileExists(entry.binDllPath)) {
        try {
          const p2Scan = abiRunner(['--target', entry.binDllPath, ...interopArgs]);
          for (const dll of p2Scan?.dlls || []) {
            for (const u of dll.unresolved || []) {
              findings.push({ dim: 1, level: 'L3', code: 'PASS2_ABI_UNRESOLVED', detail: `${dll.name}: ${u.declaringType}.${u.member} (${u.reason})` });
            }
          }
        } catch (err) {
          findings.push({ dim: 1, level: 'L3', code: 'PASS2_ABICHECK_ERROR', detail: err.message });
        }
      }
    }

    if (!hasContract) {
      tags.push('MISSING_CONTRACT');
    } else {
      let abiVerifyResult = null;
      if (canRunAbi && ((contract?.hooks?.length) || (contract?.enums?.length))) {
        try { abiVerifyResult = abiRunner(['--verify-contract', entry.contractPath, ...interopArgs]); } catch { /* fallback dump */ }
      }
      const evalCtx = { ...sharedCtx, abiVerifyResult };
      const ev = evaluateBepInExContract(entry, contract, evalCtx);
      if (evalCtx._peCache && !sharedCtx._peCache) sharedCtx._peCache = evalCtx._peCache;
      findings.push(...ev.findings);
      tags.push(...ev.tags);
      const dr = checkContractDrift(entry, contract, verDir, { guideFallbackDir: null });
      drift = dr.drift; stale = dr.stale; disabledSources = dr.disabledSources;
      if (drift.length) tags.push('DRIFT');
      if (stale.length) tags.push('STALE');
      if (disabledSources.length) tags.push('DISABLED_SOURCE');
    }

    if (roster.modShared.consumers.includes(entry.name) && modSharedUnit.findings.length) {
      for (const mf of modSharedUnit.findings) {
        findings.push({ dim: mf.dim, level: mf.level, code: `MODSHARED_${mf.code}`, detail: `[ModShared] ${mf.detail}` });
      }
    }

    const level = computeUnitLevel(findings, isDirty);
    if (level.startsWith('DIRTY_SKIP')) tags.push(level);
    else if (isDirty) tags.push('DIRTY');
    units.push({ name: entry.name, modKind: 'bepinex', binSource, isDirty, dirtyFiles, level, tags: [...new Set(tags)], findings, drift, stale, disabledSources });
  }

  for (const entry of wsList) {
    const { isDirty, dirtyFiles } = isRepoDirty(entry);
    const hasContract = fileExists(entry.contractPath);
    const contract = hasContract ? safeReadJson(entry.contractPath) : null;
    const tags = [];
    let drift = [], stale = [];
    if (!hasContract) tags.push('MISSING_CONTRACT');
    const ev = evaluateWorkshopContract(entry, contract, sharedCtx);
    const findings = [...ev.findings];
    tags.push(...ev.tags);
    if (hasContract) {
      const dr = checkContractDrift(entry, contract, verDir, { guideFallbackDir: null });
      drift = dr.drift; stale = dr.stale;
      if (drift.length) tags.push('DRIFT');
      if (stale.length) tags.push('STALE');
    }
    const level = computeUnitLevel(findings, isDirty);
    if (level.startsWith('DIRTY_SKIP')) tags.push(level);
    else if (isDirty) tags.push('DIRTY');
    units.push({ name: entry.name, modKind: 'workshop', binSource: 'workshop', isDirty, dirtyFiles, level, tags: [...new Set(tags)], findings, drift, stale, disabledSources: [] });
  }

  if (!filterMod || filterMod === 'ModShared') units.push(modSharedUnit);

  const { prevVerDir: _p, meta: _m, ...gate0Out } = gate0;
  const report = {
    version: path.basename(verDir),
    scannedAt: new Date().toISOString(),
    gate0: gate0Out,
    diffSummary: buildDiffSummary(diffIl2cpp, diffWebui, diffTables, diffWorkshop),
    units,
  };

  if (!filterMod) {
    writeJson(path.join(verDir, 'compat_report.json'), report);
    writeUtf8(path.join(verDir, 'compat_report.md'), formatCompatMarkdown(report));
  }
  return report;
}

function formatCompatMarkdown(report) {
  const g = report.gate0;
  const lines = [`# 兼容性扫描报告（${report.version}）`, ''];
  if (g.partialScan) {
    const reasons = [
      !g.injectionChainOk ? `注入链缺失(${g.injectionMissing.join(', ')})` : null,
      !g.interopFresh ? `interop 未同步(${g.interopReason})` : null,
      !g.snapshotComplete ? `快照不完整(${g.snapshotReasons.join(', ')})` : null,
    ].filter(Boolean).join('；');
    lines.push(`> **[PARTIAL_SCAN]** 前置门禁未全绿：${reasons}。ABI 结论受限，禁止按 GREEN 放行。`, '');
  }
  lines.push(`- 注入链：${g.injectionChainOk ? 'OK' : 'FAIL'} | interop 新鲜度：${g.interopFresh ? 'OK' : 'STALE'} | 快照完整：${g.snapshotComplete ? 'OK' : 'PARTIAL'} | Unity：${g.unityVersion || 'unknown'}${g.unityVersionChanged ? ` (CHANGED from ${g.prevUnityVersion})` : ''}`);
  if (report.diffSummary) lines.push(`- 四层 diff：${formatDiffLine(report.diffSummary)}`);
  lines.push('');
  lines.push('| 单元 | 轨道 | 二进制来源 | 级别 | 标签 | 命中摘要 |');
  lines.push('|---|---|---|---|---|---|');
  for (const u of report.units) {
    const summary = u.findings.length ? u.findings.slice(0, 2).map((f) => `${f.code}: ${f.detail}`).join('; ') : '无异常';
    lines.push(`| ${u.name} | ${u.modKind} | ${u.binSource} | ${u.level} | ${u.tags.join(', ') || '-'} | ${summary.replace(/\|/g, '\\|')} |`);
  }
  const detailed = report.units.filter((u) => u.findings.length || u.drift?.length || u.stale?.length || u.disabledSources?.length || u.dirtyFiles?.length);
  if (detailed.length) {
    lines.push('', '## 异常与提示详情');
    for (const u of detailed) {
      lines.push('', `### ${u.name} (${u.level}, ${u.binSource})`);
      for (const f of u.findings) lines.push(`- [D${f.dim}][${f.level}] \`${f.code}\`: ${f.detail}`);
      for (const d of u.drift || []) lines.push(`- [DRIFT] \`${d.category}:${d.item}\`: ${d.detail}`);
      for (const s of u.stale || []) lines.push(`- [STALE] \`${s.category}:${s.item}\`: ${s.detail}`);
      if (u.disabledSources?.length) lines.push(`- [DISABLED_SOURCE] ${u.disabledSources.join(', ')}`);
      if (u.dirtyFiles?.length) lines.push(`- [DIRTY] ${u.dirtyFiles.join(', ')}`);
    }
  }
  return lines.join('\n') + '\n';
}

function formatCliSummary(report, opts = {}) {
  const g = report.gate0;
  const gStr = `inj=${g.injectionChainOk ? 'OK' : 'FAIL'} interop=${g.interopFresh ? 'OK' : 'STALE'} snap=${g.snapshotComplete ? 'OK' : 'PARTIAL'}${g.partialScan ? ' [PARTIAL_SCAN]' : ''}`;
  if (opts.mod) {
    const u = report.units[0];
    const out = [`[compat_scan --mod ${opts.mod}] ${report.version} | Gate0: ${gStr}`];
    if (u) {
      out.push(`unit=${u.name} (${u.modKind}, ${u.binSource}) level=${u.level} tags=[${u.tags.join(', ') || '-'}]`);
      for (const f of u.findings) out.push(`  - [D${f.dim}][${f.level}] ${f.code}: ${f.detail}`);
      for (const d of u.drift || []) out.push(`  - [DRIFT] ${d.category}:${d.item}: ${d.detail}`);
      for (const s of u.stale || []) out.push(`  - [STALE] ${s.category}:${s.item}: ${s.detail}`);
      if (u.dirtyFiles?.length) out.push(`  - [DIRTY] ${u.dirtyFiles.join(', ')}`);
      if (!u.findings.length && !u.drift?.length && !u.stale?.length) out.push('  (no findings, 0 drift, 0 stale)');
    }
    return out.join('\n') + '\n';
  }
  const counts = {};
  for (const u of report.units) counts[u.level] = (counts[u.level] || 0) + 1;
  const lvlSummary = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(', ');
  const out = [
    `[compat_scan] ${report.version} | Gate0: ${gStr} | Unity: ${g.unityVersion || 'unknown'}`,
    `diffs: ${formatDiffLine(report.diffSummary)}`,
    `units (${report.units.length}): ${lvlSummary}`,
  ];
  if (opts.verDir) out.push(`report: ${path.join(path.resolve(opts.verDir), 'compat_report.md')}`);
  return out.join('\n') + '\n';
}

function parseCli(argv) {
  const o = { verDir: null, mod: null, buildAll: false, forceRunGenerators: false, gameDir: DEFAULT_GAME_DIR, workspace: DEFAULT_WORKSPACE, prevVerDir: null };
  const reqVal = (flag, i) => {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) { console.error(`missing value for ${flag}`); process.exit(2); }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--mod') o.mod = reqVal(a, i++);
    else if (a === '--build-all') o.buildAll = true;
    else if (a === '--run-generators') o.forceRunGenerators = true;
    else if (a === '--game-dir') o.gameDir = reqVal(a, i++);
    else if (a === '--workspace') o.workspace = reqVal(a, i++);
    else if (a === '--prev-ver') o.prevVerDir = reqVal(a, i++);
    else if (!a.startsWith('--') && !o.verDir) o.verDir = a;
    else { console.error(`unknown argument: ${a}`); process.exit(2); }
  }
  return o;
}

function computeExitCode(report) {
  if (report.gate0.partialScan) return 1;
  const bad = report.units.some((u) => !['GREEN', 'REVIEW'].includes(u.level));
  return bad ? 1 : 0;
}

module.exports = { runCompatScan, checkGate0, selectBepInExBinary, isRepoDirty, formatCompatMarkdown, formatCliSummary, computeExitCode };

if (require.main === module) {
  const opts = parseCli(process.argv.slice(2));
  if (!opts.verDir || !dirExists(opts.verDir)) {
    console.error('usage: node compat_scan.js <verDir> [--mod <Name>] [--build-all] [--run-generators] [--game-dir <dir>] [--workspace <dir>] [--prev-ver <dir>]');
    process.exit(2);
  }
  try {
    const report = runCompatScan(opts);
    process.stdout.write(formatCliSummary(report, opts));
    process.exit(computeExitCode(report));
  } catch (err) {
    console.error(err.stack || err.message);
    process.exit(2);
  }
}
