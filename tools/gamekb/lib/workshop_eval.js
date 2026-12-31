// lib/workshop_eval.js — 维度 6：官方创意工坊 Mod 契约、配方碰撞、运行时报告与生成器干跑校验
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { readJson, walkFiles, asciiSort, dirExists } = require('./fs_helpers.js');

function safeReadJson(p) {
  if (!p || !fs.existsSync(p)) return null;
  try { return readJson(p); } catch { return null; }
}

function safeReadText(p) {
  if (!p || !fs.existsSync(p)) return '';
  try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; }
}

function normalizeComboKey(matList) {
  if (!Array.isArray(matList) || matList.length === 0) return null;
  const counts = new Map();
  for (const m of matList) {
    if (m == null) continue;
    let id = null;
    let c = 1;
    if (typeof m === 'number' || typeof m === 'string') {
      id = m;
    } else if (typeof m === 'object') {
      id = m.id ?? m.item ?? null;
      c = Number(m.count ?? m.amount ?? 1);
    }
    if (id == null) continue;
    counts.set(id, (counts.get(id) || 0) + c);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()]
    .sort((a, b) => (typeof a[0] === 'number' && typeof b[0] === 'number' ? a[0] - b[0] : asciiSort(String(a[0]), String(b[0]))))
    .map(([id, c]) => `${id}:${c}`)
    .join(',');
}

function buildOfficialComboMap(json, field) {
  const map = new Map();
  // 必须保留 disabled: true 停用配方（官方仍占用其材料组合）
  for (const r of json?.recipes || []) {
    if (!r) continue;
    const list = r[field] ?? r.materials ?? r.ingredients;
    const key = normalizeComboKey(list);
    if (key && !map.has(key)) map.set(key, r);
  }
  return map;
}

function extractModCombos(modDir) {
  const craft = [];
  const cooking = [];
  const dataDir = path.join(modDir, 'data');
  for (const rel of walkFiles(dataDir)) {
    if (!rel.toLowerCase().endsWith('.json')) continue;
    const obj = safeReadJson(path.join(dataDir, rel));
    if (!obj || typeof obj !== 'object') continue;
    for (const r of obj.recipes || []) {
      if (!r || r.retired === true) continue;
      const key = normalizeComboKey(r.materials);
      if (key) craft.push({ file: rel, recipeKey: r.key || '', combo: key });
    }
    for (const r of obj.cookingRecipes || []) {
      if (!r || r.retired === true) continue;
      const key = normalizeComboKey(r.ingredients);
      if (key) cooking.push({ file: rel, recipeKey: r.key || '', combo: key });
    }
  }
  return { craft, cooking };
}

function findModReportEntry(report, slug, modId) {
  if (!report || typeof report !== 'object') return null;
  if (Array.isArray(report.mods)) {
    return (slug ? report.mods.find((m) => m && (m.slug === slug || m.folder === slug)) : null)
      || (modId ? report.mods.find((m) => m && m.id === modId) : null)
      || null;
  }
  if (report.mods && typeof report.mods === 'object') {
    return (slug ? report.mods[slug] : null) || (modId ? report.mods[modId] : null) || null;
  }
  return null;
}

function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const rel of walkFiles(src)) {
    const s = path.join(src, rel);
    const d = path.join(dst, rel);
    fs.mkdirSync(path.dirname(d), { recursive: true });
    fs.copyFileSync(s, d);
  }
}

function defaultDryRunGenerator(entry, genRel, ctx) {
  const srcScript = path.join(entry.repoDir, genRel);
  if (!fs.existsSync(srcScript)) return { changed: false, error: `generator not found: ${genRel}` };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gamekb-gen-'));
  try {
    const tmpScript = path.join(tmp, genRel);
    fs.mkdirSync(path.dirname(tmpScript), { recursive: true });
    let scriptText = safeReadText(srcScript);
    const guideDir = ctx.verDir ? path.join(ctx.verDir, 'workshop_api') : null;
    if (guideDir && dirExists(path.join(guideDir, 'data'))) {
      scriptText = scriptText.replace(
        /GUIDE\s*=\s*Path\([^)]+\)/,
        () => `GUIDE = Path(${JSON.stringify(guideDir)})`
      );
    }
    fs.writeFileSync(tmpScript, scriptText, 'utf8');
    const tmpModDir = path.join(tmp, 'mods', entry.name);
    copyTree(entry.modDir, tmpModDir);

    const res = spawnSync('python', [tmpScript], { cwd: tmp, encoding: 'utf8', timeout: 30000 });
    if (res.status !== 0) return { changed: false, error: (res.stderr || `exit ${res.status}`).trim() };

    const origFiles = new Set(walkFiles(entry.modDir));
    const newFiles = new Set(walkFiles(tmpModDir));
    const diffs = [];
    for (const rel of new Set([...origFiles, ...newFiles])) {
      const a = origFiles.has(rel) ? fs.readFileSync(path.join(entry.modDir, rel)) : null;
      const b = newFiles.has(rel) ? fs.readFileSync(path.join(tmpModDir, rel)) : null;
      if (!a || !b || Buffer.compare(a, b) !== 0) diffs.push(rel);
    }
    return { changed: diffs.length > 0, diffSummary: diffs.join(', ') };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function isConstraintTightened(c) {
  if (!c) return false;
  if ((c.keyword === 'maximum' || c.keyword === 'maxItems') && typeof c.oldVal === 'number' && typeof c.newVal === 'number') {
    return c.newVal < c.oldVal;
  }
  if (c.keyword === 'minimum' && typeof c.oldVal === 'number' && typeof c.newVal === 'number') {
    return c.newVal > c.oldVal;
  }
  if (c.keyword === 'enum' && Array.isArray(c.oldVal) && Array.isArray(c.newVal)) {
    return c.oldVal.some((v) => !c.newVal.includes(v));
  }
  return false;
}

function evaluateWorkshopContract(entry, contract, ctx = {}) {
  const findings = [];
  const tags = [];
  const add = (level, code, detail) => findings.push({ dim: 6, level, code, detail });
  const modJson = ctx.modJson || safeReadJson(entry.modJsonPath) || {};
  const ws = contract?.workshop || {};

  // 1. workshop_mod_report.json
  const wsReport = ctx.workshopModReport !== undefined
    ? ctx.workshopModReport
    : safeReadJson(ctx.verDir ? path.join(ctx.verDir, 'diffs', 'workshop_mod_report.json') : null);
  if (wsReport) {
    if (wsReport.status === 'CANNOT_VALIDATE' || wsReport.cannotValidate === true || wsReport.exitCode === 2) {
      add('BLOCK', 'WORKSHOP_CANNOT_VALIDATE', `workshop_mod_report marked CANNOT_VALIDATE (${wsReport.reason || 'validator failed'})`);
    } else {
      const mEnt = findModReportEntry(wsReport, entry.name, modJson.id);
      if (mEnt) {
        if (mEnt.status === 'CANNOT_VALIDATE' || mEnt.cannotValidate === true) {
          add('BLOCK', 'WORKSHOP_CANNOT_VALIDATE', `${entry.name}: CANNOT_VALIDATE`);
        } else if (mEnt.status && !['loaded', 'ok', 'valid'].includes(String(mEnt.status).toLowerCase())) {
          add('L3', 'WORKSHOP_REPORT_STATUS', `${entry.name}: status=${mEnt.status} (${mEnt.reason || ''})`);
        }
        const issueCount = Array.isArray(mEnt.issues) ? mEnt.issues.length : 0;
        if ((mEnt.problems || 0) > 0 || (mEnt.resourceProblems || 0) > 0 || issueCount > 0) {
          add('L3', 'WORKSHOP_REPORT_ISSUES', `${entry.name}: problems=${mEnt.problems || 0}, resourceProblems=${mEnt.resourceProblems || 0}, issues=${issueCount}`);
        }
      }
    }
  }

  // 2. <gameDir>/Mods/mod_report_runtime.txt
  const runtimeTxt = ctx.runtimeReportText !== undefined
    ? String(ctx.runtimeReportText || '')
    : safeReadText(ctx.gameDir ? path.join(ctx.gameDir, 'Mods', 'mod_report_runtime.txt') : null);
  if (runtimeTxt.trim()) {
    const hitsSlug = entry.name && runtimeTxt.includes(entry.name);
    const hitsId = modJson.id && runtimeTxt.includes(String(modJson.id));
    if (hitsSlug || hitsId) {
      add('L3', 'WORKSHOP_RUNTIME_REPORT', `mod_report_runtime.txt mentions ${hitsId ? modJson.id : entry.name}`);
    }
  }

  // 3. Static mod.json format / api bounds
  const formatMax = ctx.meta?.workshop_format_max ?? ctx.diffWorkshop?.formatMax ?? null;
  const apiMax = ctx.meta?.workshop_api_max ?? ctx.diffWorkshop?.apiMax ?? null;
  if (formatMax != null && modJson.format != null && modJson.format > formatMax) {
    add('L3', 'WORKSHOP_FORMAT_EXCEEDS_MAX', `mod.json format=${modJson.format} > max ${formatMax}`);
  }
  if (apiMax != null && modJson.api != null && modJson.api > apiMax) {
    add('L3', 'WORKSHOP_API_EXCEEDS_MAX', `mod.json api=${modJson.api} > max ${apiMax}`);
  }

  // 4. diff_workshop_api.json cross-check
  const dw = ctx.diffWorkshop;
  if (dw && !dw.baselineMissing) {
    const blocks = ws.blocks || [];
    for (const sc of [dw.schemaChanges?.mod, dw.schemaChanges?.content]) {
      if (!sc) continue;
      for (const rem of sc.removed || []) {
        if (blocks.some((b) => rem.includes(`.${b}`) || rem.endsWith(b))) {
          add('L3', 'WORKSHOP_SCHEMA_REMOVED', `schema removed ${rem}`);
        }
      }
      for (const c of sc.constraintsChanged || []) {
        if (isConstraintTightened(c) && (!blocks.length || blocks.some((b) => c.path.includes(b)))) {
          add('L3', 'WORKSHOP_SCHEMA_TIGHTENED', `schema tightened ${c.path}.${c.keyword}: ${c.oldVal} -> ${c.newVal}`);
        }
      }
    }
    const luaHit = [...(dw.luaApiChanges?.removed || []), ...(dw.luaApiChanges?.changed || [])];
    for (const api of ws.luaApis || []) {
      if (luaHit.some((x) => x.name === api)) add('L3', 'WORKSHOP_LUA_API_CHANGED', `Lua API changed/removed: ${api}`);
    }
    for (const ev of ws.luaEvents || []) {
      if (luaHit.some((x) => x.name === ev || x.name === `event:${ev}` || x.name === `callback:${ev}` || x.name.endsWith(`.${ev}`))) {
        add('L3', 'WORKSHOP_LUA_EVENT_CHANGED', `Lua event changed/removed: ${ev}`);
      }
    }
    const refItems = new Set(ws.officialRefs?.items || []);
    for (const id of dw.officialDataChanges?.removedItems || []) {
      if (refItems.has(id)) add('L3', 'WORKSHOP_OFFICIAL_ITEM_REMOVED', `official item ${id} removed`);
    }
    const watchTokens = [
      ...blocks, ...(ws.luaApis || []), ...(ws.luaEvents || []),
      ...Object.values(ws.officialRefs || {}).flat().map(String),
    ].filter((s) => s.length >= 3);
    for (const cl of dw.changelogAdded || []) {
      if (!['移除', '收紧', '新占用', '行为变化'].includes(cl.category)) continue;
      const body = `${cl.title || ''} ${cl.text || ''}`;
      const hit = watchTokens.find((tok) => body.includes(tok));
      if (hit) add('L3', 'WORKSHOP_CHANGELOG_IMPACT', `[${cl.category}] ${cl.title} (matched ${hit})`);
    }
  }

  // 5. Official recipe collision check (includes disabled: true)
  const officialRecipes = ctx.officialRecipes || safeReadJson(ctx.verDir ? path.join(ctx.verDir, 'workshop_api', 'data', 'OfficialRecipes.json') : null);
  const officialCooking = ctx.officialCooking || safeReadJson(ctx.verDir ? path.join(ctx.verDir, 'workshop_api', 'data', 'OfficialCooking.json') : null);
  if (entry.modDir && dirExists(entry.modDir) && (officialRecipes || officialCooking)) {
    const offCraft = buildOfficialComboMap(officialRecipes, 'materials');
    const offCook = buildOfficialComboMap(officialCooking, 'ingredients');
    const modCombos = extractModCombos(entry.modDir);
    for (const mc of modCombos.craft) {
      const hit = offCraft.get(mc.combo);
      if (hit) add('L3', 'WORKSHOP_RECIPE_COLLISION', `${mc.file} (${mc.recipeKey}) collides with official recipe #${hit.id}${hit.disabled ? ' [disabled:true]' : ''} (${mc.combo})`);
    }
    for (const mc of modCombos.cooking) {
      const hit = offCook.get(mc.combo);
      if (hit) add('L3', 'WORKSHOP_RECIPE_COLLISION', `${mc.file} (${mc.recipeKey}) collides with official cooking #${hit.id} (${mc.combo})`);
    }
  }

  // 6. Generators dry-run when official JSON changed, diff baseline is missing, or forced
  const od = dw?.officialDataChanges;
  const dwChanged = Boolean(
    od && (od.addedItems?.length || od.removedItems?.length || od.recipeCombosAdded?.length || od.recipeCombosRemoved?.length || od.cookingCombosAdded?.length || od.cookingCombosRemoved?.length)
  );
  const shouldRunGenerators = Boolean(!dw || dw.baselineMissing === true || dwChanged || ctx.forceRunGenerators === true);
  if (shouldRunGenerators && (ws.generators || []).length) {
    const runner = typeof ctx.runGenerators === 'function' ? ctx.runGenerators : defaultDryRunGenerator;
    for (const genRel of ws.generators) {
      const r = runner(entry, genRel, ctx);
      if (r?.error) add('L2', 'WORKSHOP_GENERATOR_ERROR', `${genRel}: ${r.error}`);
      else if (r?.changed) add('L2', 'WORKSHOP_GENERATOR_DIFF', `${genRel} output differs: ${r.diffSummary || 'changed'}`);
    }
  }

  return { findings, tags };
}

module.exports = { evaluateWorkshopContract, normalizeComboKey };
