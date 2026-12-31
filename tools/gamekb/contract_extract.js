// contract_extract.js — 双轨软契约候选抽取与高置信度防漂移检查（零外部依赖）
// CLI:
//   node contract_extract.js --extract <Mod|--all> --gamekb <verDir> [--migrate-moddeps [path]] [--out <jsonPath>]
//   node contract_extract.js --check-drift <Mod|--all> --gamekb <verDir> [--out <jsonPath>]
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readJson, writeJson, walkFiles, parseCsproj, asciiSort, dirExists } = require('./lib/fs_helpers.js');
const { discoverRoster } = require('./lib/roster.js');
const { stripCsComments, stripLuaComments, extractCsHooks } = require('./lib/cs_hooks.js');

const DEFAULT_GUIDE_DIR = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log\\Mods\\_Guide';
const webuiIndexCache = new Map();
const luaWlCache = new Map();

function safeRead(p) {
  try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; }
}

function getWebuiIndex(gamekbDir) {
  const webuiDir = gamekbDir ? path.join(gamekbDir, 'webui') : '';
  if (!dirExists(webuiDir)) return { ids: new Set(), classes: new Set(), rawText: '' };
  const key = path.resolve(webuiDir);
  if (webuiIndexCache.has(key)) return webuiIndexCache.get(key);

  const ids = new Set();
  const classes = new Set();
  const rawChunks = [];
  for (const rel of walkFiles(webuiDir, { skipDirs: ['Res', 'fonts'] })) {
    if (!/\.(?:html|js|css)$/i.test(rel)) continue;
    const text = safeRead(path.join(webuiDir, rel));
    rawChunks.push(text);
    for (const m of text.matchAll(/\bid\s*=\s*["']([^"']+)["']|\bid\s*:\s*["']([^"']+)["']|getElementById\s*\(\s*["']([^"']+)["']\s*\)|#([A-Za-z_][A-Za-z0-9_-]*)/g)) {
      const id = m[1] || m[2] || m[3] || m[4];
      if (id) ids.add(id);
    }
    for (const m of text.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)) classes.add(m[1]);
    for (const line of text.split(/\r?\n/)) {
      if (!/\bclass\b/i.test(line)) continue;
      for (const m of line.matchAll(/["']([^"']+)["']/g)) {
        for (const tok of m[1].split(/\s+/)) {
          if (/^[A-Za-z_][A-Za-z0-9_-]*$/.test(tok)) classes.add(tok);
        }
      }
    }
  }
  const idx = { ids, classes, rawText: rawChunks.join('\n') };
  webuiIndexCache.set(key, idx);
  return idx;
}

function selectorInOfficialWebui(sel, idx) {
  const idToks = [...sel.matchAll(/#([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1]);
  const clsToks = [...sel.matchAll(/\.([A-Za-z_][A-Za-z0-9_-]*)/g)].map((m) => m[1]);
  if (idToks.length || clsToks.length) {
    return idToks.every((t) => idx.ids.has(t)) && clsToks.every((t) => idx.classes.has(t));
  }
  if (/\[[^\]]+\]/.test(sel)) return idx.rawText.includes(sel);
  return false;
}

function extractWebuiSelectors(embeddedWebFiles, gamekbDir) {
  if (!embeddedWebFiles || !embeddedWebFiles.length) return [];
  const idx = getWebuiIndex(gamekbDir);
  if (!idx.ids.size && !idx.classes.size) return [];
  const found = new Set();
  const re = /\b(querySelectorAll|querySelector|getElementById)\s*\(\s*(['"`])([^'"`]+)\2\s*\)/g;
  for (const f of embeddedWebFiles) {
    const text = safeRead(f);
    let m;
    while ((m = re.exec(text)) !== null) {
      if (m[2] === '`' && m[3].includes('${')) continue;
      const sel = m[1] === 'getElementById' ? `#${m[3].trim()}` : m[3].trim();
      if (sel && selectorInOfficialWebui(sel, idx)) found.add(sel);
    }
  }
  return [...found].sort(asciiSort);
}

function loadLuaWhitelist(gamekbDir, guideFallbackDir) {
  const paths = [];
  if (gamekbDir) paths.push(path.join(gamekbDir, 'workshop_api', 'types', 'zh', 'slgame_mod_api.lua'));
  if (guideFallbackDir) paths.push(path.join(guideFallbackDir, 'types', 'zh', 'slgame_mod_api.lua'));
  if (guideFallbackDir === undefined) paths.push(path.join(DEFAULT_GUIDE_DIR, 'types', 'zh', 'slgame_mod_api.lua'));
  const apiPath = paths.find((p) => p && fs.existsSync(p));
  if (!apiPath) return { functions: new Set(), worldEvents: new Set(), callbacks: new Set() };
  const key = path.resolve(apiPath);
  if (luaWlCache.has(key)) return luaWlCache.get(key);

  const functions = new Set();
  const worldEvents = new Set();
  const callbacks = new Set();
  for (const line of safeRead(apiPath).split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^---@alias\s+SL\.WorldEventName\s+(.+)/))) {
      for (const em of m[1].matchAll(/"([^"]+)"/g)) worldEvents.add(em[1]);
    } else if ((m = line.match(/^---@class\s+SL\.Event\.[A-Za-z_]\w*\.((?:on_|before_)[A-Za-z_]\w*)/))) {
      callbacks.add(m[1]);
    } else if ((m = line.match(/^function\s+([A-Za-z_]\w*\.[A-Za-z_]\w*)\s*\(/))) {
      functions.add(m[1]);
    } else if ((m = line.match(/^function\s+((?:on_|before_)[A-Za-z_]\w*)\s*\(/))) {
      callbacks.add(m[1]);
    }
  }
  const wl = { functions, worldEvents, callbacks };
  luaWlCache.set(key, wl);
  return wl;
}

function collectWorkshopRefs(val, refs, parentKey) {
  if (Array.isArray(val)) {
    for (const v of val) {
      if (typeof v === 'number' && /^(giveItems|materials|ingredients|item)$/i.test(parentKey)) refs.items.add(v);
      else if (typeof v === 'number' && /^buffs?$/i.test(parentKey)) refs.buffs.add(v);
      else if (typeof v === 'number' && /^furniture$/i.test(parentKey)) refs.furniture.add(v);
      else collectWorkshopRefs(v, refs, parentKey);
    }
    return;
  }
  if (!val || typeof val !== 'object') return;
  for (const [k, v] of Object.entries(val)) {
    if (k === 'rules' && v && typeof v === 'object' && !Array.isArray(v)) {
      for (const rk of Object.keys(v)) refs.rules.add(rk);
    } else if (/^(replaceLook|character)$/.test(k) && typeof v === 'string' && !v.includes(':')) {
      refs.looks.add(v);
    } else if (k === 'target' && parentKey === 'characters' && typeof v === 'string' && !v.includes(':')) {
      refs.looks.add(v);
    } else if (/^places?$/.test(k)) {
      for (const s of Array.isArray(v) ? v : [v]) if (typeof s === 'string' && !s.includes(':')) refs.places.add(s);
    } else if (/^sounds?$/.test(k)) {
      for (const s of Array.isArray(v) ? v : [v]) if (typeof s === 'string') refs.sounds.add(s);
    } else if (/^counters?$/.test(k)) {
      for (const c of Array.isArray(v) ? v : [v]) {
        const ck = typeof c === 'string' ? c : c && typeof c.key === 'string' ? c.key : null;
        if (ck) refs.counters.add(ck);
      }
    } else if (typeof v === 'number' && k === 'item') {
      refs.items.add(v);
    }
    collectWorkshopRefs(v, refs, k);
  }
}

function extractWorkshopCandidates(entry, gamekbDir, opts) {
  const modJson = entry.modJsonPath && fs.existsSync(entry.modJsonPath) ? readJson(entry.modJsonPath) : {};
  const blocks = new Set();
  const refSets = {
    items: new Set(), furniture: new Set(), buffs: new Set(), rules: new Set(),
    looks: new Set(), places: new Set(), sounds: new Set(), counters: new Set(),
  };
  const dataDir = path.join(entry.modDir, 'data');
  for (const rel of walkFiles(dataDir)) {
    if (!rel.toLowerCase().endsWith('.json')) continue;
    try {
      const obj = readJson(path.join(dataDir, rel));
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        for (const k of Object.keys(obj)) if (k !== '$schema') blocks.add(k);
        collectWorkshopRefs(obj, refSets, '');
      }
    } catch { /* skip malformed */ }
  }

  const wl = loadLuaWhitelist(gamekbDir, opts.guideFallbackDir);
  const luaApis = new Set();
  const luaEvents = new Set();
  const scriptsDir = path.join(entry.modDir, 'scripts');
  for (const rel of walkFiles(scriptsDir)) {
    if (!rel.toLowerCase().endsWith('.lua')) continue;
    const code = stripLuaComments(safeRead(path.join(scriptsDir, rel)));
    for (const m of code.matchAll(/\b([A-Za-z_]\w*\.[A-Za-z_]\w*)\s*\(/g)) {
      if (wl.functions.has(m[1])) luaApis.add(m[1]);
    }
    for (const m of code.matchAll(/\bevent\.on\s*\(\s*(['"])([^'"]+)\1/g)) {
      if (wl.worldEvents.has(m[2])) luaEvents.add(m[2]);
    }
    for (const m of code.matchAll(/(^|[\s;])(local\s+)?function\s+(?:[A-Za-z_]\w*[.:])?((?:on_|before_)[A-Za-z_]\w*)\s*\(/g)) {
      if (!m[2] && wl.callbacks.has(m[3])) luaEvents.add(m[3]);
    }
    for (const m of code.matchAll(/(^|[\s;])(local\s+)?(?:[A-Za-z_]\w*\.)?((?:on_|before_)[A-Za-z_]\w*)\s*=\s*function\s*\(/g)) {
      if (!m[2] && wl.callbacks.has(m[3])) luaEvents.add(m[3]);
    }
  }

  const officialRefs = {};
  for (const [k, set] of Object.entries(refSets)) {
    if (set.size) {
      officialRefs[k] = [...set].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : asciiSort(String(a), String(b))));
    }
  }
  return {
    name: entry.name,
    modKind: 'workshop',
    format: modJson.format ?? null,
    api: modJson.api ?? null,
    blocks: [...blocks].sort(asciiSort),
    luaApis: [...luaApis].sort(asciiSort),
    luaEvents: [...luaEvents].sort(asciiSort),
    officialRefs,
    disabledSources: [],
  };
}

function extractBepInExCandidates(entry, gamekbDir, opts) {
  let csFiles = [], disabledSources = [], embeddedWebFiles = [];
  if (entry.modKind === 'shared') {
    csFiles = walkFiles(entry.srcDir).filter((r) => r.toLowerCase().endsWith('.cs')).map((r) => path.join(entry.srcDir, r));
  } else {
    const info = entry.csprojInfo || parseCsproj(entry.csprojPath);
    csFiles = info.compileFiles || [];
    embeddedWebFiles = info.embeddedWebFiles || [];
    const baseDir = entry.projDir || path.dirname(entry.csprojPath);
    disabledSources = (info.disabledFiles || []).map((f) => path.relative(baseDir, f).replace(/\\/g, '/')).sort(asciiSort);
  }

  const strippedTexts = csFiles.map((f) => stripCsComments(safeRead(f)));
  const ownTypes = new Set();
  for (const txt of strippedTexts) {
    for (const m of txt.matchAll(/\b(?:class|struct|enum|interface|record)\s+([A-Za-z_]\w*)/g)) ownTypes.add(m[1]);
  }

  const rawHooks = [];
  const tableMap = new Map();
  const eventMap = new Map();
  const shaders = new Set();
  const sfx = new Set();
  const saveTypes = new Set();
  const savePaths = new Set();
  const nativeSigs = new Set();
  let hasAssetBundle = false;

  for (const code of strippedTexts) {
    for (const h of extractCsHooks(code, ownTypes)) rawHooks.push(h);

    for (const m of code.matchAll(/\b(_Config_([A-Za-z0-9_]+)_Dict|(?:Try)?Get_Config_([A-Za-z0-9_]+))\b/g)) {
      const tbl = `Config_${m[2] || m[3]}`;
      if (!tableMap.has(tbl)) tableMap.set(tbl, new Set());
      tableMap.get(tbl).add(m[1]);
    }
    for (const m of code.matchAll(/\b(EnumNotify_[A-Za-z0-9_]+\.[A-Za-z0-9_]+)\b/g)) {
      eventMap.set(`notify:${m[1]}`, { kind: 'notify', name: m[1] });
    }
    for (const m of code.matchAll(/\b(Ac_[A-Za-z0-9_]+)\b/g)) {
      eventMap.set(`redux:${m[1]}`, { kind: 'redux', name: m[1] });
    }
    if (code.includes('HandleMessageEmitted')) {
      for (const m of code.matchAll(/(?:Prefix\w*\s*=\s*|StartsWith\s*\(\s*)"([^"\r\n]{2,32})"/g)) {
        eventMap.set(`webviewBridge:${m[1]}`, { kind: 'webviewBridge', name: m[1] });
      }
    }
    if (/\bAssetBundle\b/.test(code)) hasAssetBundle = true;
    for (const m of code.matchAll(/\bShader\.Find\s*\(\s*"([^"]+)"\s*\)/g)) shaders.add(m[1]);
    for (const m of code.matchAll(/\b(Play[A-Za-z0-9_]*Sfx)\b/g)) sfx.add(m[1]);
    for (const m of code.matchAll(/\b(GameSaveManager|GameSaveData|HistorySave|HistoryChild)\b/g)) saveTypes.add(m[1]);
    for (const m of code.matchAll(/"([^"\r\n]*(?:HistorySave|Save_[^"\r\n]*)\.bytes)"/g)) savePaths.add(m[1]);
    for (const m of code.matchAll(/"([0-9A-F?]{16,})"/g)) if (/[A-F?]/.test(m[1])) nativeSigs.add(m[1]);
    for (const m of code.matchAll(/byte\[\][^{=;]*=\s*\{([^}]{20,})\}/g)) {
      const bytes = [...m[1].matchAll(/0x([0-9A-Fa-f]{2})/g)].map((b) => b[1].toUpperCase());
      if (bytes.length >= 8) nativeSigs.add(bytes.join(''));
    }
  }

  for (const f of [...embeddedWebFiles, ...csFiles]) {
    for (const m of safeRead(f).matchAll(/postMessage\s*\(\s*\{[^}]*?\btype\s*:\s*(['"])([^'"]+)\1/g)) {
      eventMap.set(`postMessage:${m[2]}`, { kind: 'postMessage', name: m[2] });
    }
  }

  const hookDedup = new Map();
  for (const h of rawHooks) {
    const key = `${h.kind}|${h.type}|${h.member}|${h.sig || ''}`;
    const prev = hookDedup.get(key);
    if (!prev || h._src === 'harmony' || (h._src === 'accessTools' && prev._src === 'reflect')) hookDedup.set(key, h);
  }
  const hooks = [...hookDedup.values()].sort((a, b) => asciiSort(`${a.type}.${a.member}:${a.kind}`, `${b.type}.${b.member}:${b.kind}`));
  const tables = [...tableMap.entries()].sort((a, b) => asciiSort(a[0], b[0])).map(([table, accs]) => ({ table, accessors: [...accs].sort(asciiSort) }));
  const events = [...eventMap.values()].sort((a, b) => asciiSort(`${a.kind}:${a.name}`, `${b.kind}:${b.name}`));
  const webuiSelectors = extractWebuiSelectors(embeddedWebFiles, gamekbDir);

  const out = {
    name: entry.name,
    modKind: entry.modKind || 'bepinex',
    hooks: hooks.map(({ _src, ...rest }) => rest),
    _hookSources: hooks,
    tables,
    events,
    webuiSelectors,
    assets: { hasAssetBundle, shaders: [...shaders].sort(asciiSort), sfx: [...sfx].sort(asciiSort) },
    save: { types: [...saveTypes].sort(asciiSort), paths: [...savePaths].sort(asciiSort) },
    nativeSigs: [...nativeSigs].sort(asciiSort),
    disabledSources,
  };
  if (opts.migrateModdeps && fs.existsSync(opts.migrateModdeps)) {
    const md = readJson(opts.migrateModdeps);
    out.legacyModdeps = md[entry.name] || null;
  }
  return out;
}

function extractModCandidates(entry, gamekbDir, opts = {}) {
  const res = entry.modKind === 'workshop'
    ? extractWorkshopCandidates(entry, gamekbDir, opts)
    : extractBepInExCandidates(entry, gamekbDir, opts);
  const { _hookSources, ...pub } = res;
  return pub;
}

function compilePatternList(list) {
  return (Array.isArray(list) ? list : []).map((p) => {
    const esc = String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${esc}$`);
  });
}

function isIgnored(ignoreRes, ...vals) {
  return ignoreRes.some((re) => vals.some((v) => v && re.test(String(v))));
}

function normHookType(t) {
  return String(t || '').trim().replace(/^global::/, '').replace(/\+/g, '.').replace(/`\d+/g, '');
}

function hooksMatch(src, ctr) {
  const sm = src.member || '*', cm = ctr.member || '*';
  if (sm !== cm && !(sm === '*' && src.kind === 'reflect-type') && !(cm === '*' && ctr.kind === 'reflect-type' && src.kind !== 'harmony')) return false;
  const st = normHookType(src.type), ct = normHookType(ctr.type);
  if (st === ct) return true;
  const sShort = st.slice(st.lastIndexOf('.') + 1);
  const cShort = ct.slice(ct.lastIndexOf('.') + 1);
  if ((!st.includes('.') || !ct.includes('.')) && sShort === cShort) return true;
  return ct.endsWith('.' + st) || st.endsWith('.' + ct);
}

function canonicalNotify(name) {
  const idx = String(name || '').indexOf('EnumNotify_');
  return idx >= 0 ? String(name).slice(idx) : String(name || '');
}

function canonicalTable(t) {
  if (!t) return '';
  if (t.table) return String(t.table);
  const m = String(t.accessor || '').match(/(?:_Config_|Get_Config_)([A-Za-z0-9_]+?)(?:_Dict)?$/);
  return m ? `Config_${m[1]}` : '';
}

function checkContractDrift(entry, contract, gamekbDir, opts = {}) {
  const ctr = contract || {};
  const ignoreDriftRes = compilePatternList(ctr.ignoreDrift);
  const ignoreStaleRes = [...ignoreDriftRes, ...compilePatternList(ctr.ignoreStale)];
  const drift = [], stale = [];
  const byKey = (a, b) => asciiSort(`${a.category}:${a.item}`, `${b.category}:${b.item}`);

  if (entry.modKind === 'workshop') {
    const cand = extractWorkshopCandidates(entry, gamekbDir, opts);
    const ws = ctr.workshop || {};
    if (cand.format != null && ws.format !== cand.format && !isIgnored(ignoreDriftRes, `format:${cand.format}`, 'format')) {
      drift.push({ category: 'workshop', item: `format:${cand.format}`, detail: `mod.json format=${cand.format}, contract=${ws.format ?? 'missing'}` });
    }
    if (cand.api != null && ws.api !== cand.api && !isIgnored(ignoreDriftRes, `api:${cand.api}`, 'api')) {
      drift.push({ category: 'workshop', item: `api:${cand.api}`, detail: `mod.json api=${cand.api}, contract=${ws.api ?? 'missing'}` });
    } else if (cand.api == null && ws.api != null && !isIgnored(ignoreStaleRes, `api:${ws.api}`, 'api')) {
      stale.push({ category: 'workshop', item: `api:${ws.api}`, detail: `contract api=${ws.api} removed from mod.json` });
    }
    const cBlocks = new Set(ws.blocks || []), sBlocks = new Set(cand.blocks);
    for (const b of sBlocks) if (!cBlocks.has(b) && !isIgnored(ignoreDriftRes, `block:${b}`, b)) drift.push({ category: 'workshop', item: `block:${b}`, detail: `data/*.json block "${b}" not in contract` });
    for (const b of cBlocks) if (!sBlocks.has(b) && !isIgnored(ignoreStaleRes, `block:${b}`, b)) stale.push({ category: 'workshop', item: `block:${b}`, detail: `contract block "${b}" not found in data/*.json` });

    const cEvents = new Set(ws.luaEvents || []), sEvents = new Set(cand.luaEvents);
    for (const ev of sEvents) if (!cEvents.has(ev) && !isIgnored(ignoreDriftRes, `luaEvent:${ev}`, ev)) drift.push({ category: 'workshop', item: `luaEvent:${ev}`, detail: `official Lua event "${ev}" not in contract` });
    for (const ev of cEvents) if (!sEvents.has(ev) && !isIgnored(ignoreStaleRes, `luaEvent:${ev}`, ev)) stale.push({ category: 'workshop', item: `luaEvent:${ev}`, detail: `contract luaEvent "${ev}" not found in scripts` });
    return { drift: drift.sort(byKey), stale: stale.sort(byKey), disabledSources: [] };
  }

  const cand = extractBepInExCandidates(entry, gamekbDir, opts);
  const allSrcHooks = cand._hookSources || [];
  const driftSrcHooks = allSrcHooks.filter((h) => h._src === 'harmony' || h._src === 'accessTools');
  const ctrHooks = Array.isArray(ctr.hooks) ? ctr.hooks : [];

  const seenHookItem = new Set();
  for (const sh of driftSrcHooks) {
    const item = sh.member && sh.member !== '*' ? `${sh.type}.${sh.member}` : sh.type;
    if (seenHookItem.has(item)) continue;
    seenHookItem.add(item);
    if (isIgnored(ignoreDriftRes, item, sh.type, `hooks:${item}`)) continue;
    if (!ctrHooks.some((ch) => hooksMatch(sh, ch))) drift.push({ category: 'hooks', item, detail: `source ${sh.kind} not in contract` });
  }
  for (const ch of ctrHooks) {
    const item = ch.member && ch.member !== '*' ? `${ch.type}.${ch.member}` : ch.type;
    if (isIgnored(ignoreStaleRes, item, ch.type, `hooks:${item}`)) continue;
    if (!allSrcHooks.some((sh) => hooksMatch(sh, ch))) stale.push({ category: 'hooks', item, detail: `contract ${ch.kind || 'hook'} not found in source` });
  }

  const sTables = new Set(cand.tables.map((t) => t.table));
  const cTables = new Set((ctr.tables || []).map(canonicalTable).filter(Boolean));
  for (const t of sTables) if (!cTables.has(t) && !isIgnored(ignoreDriftRes, t, `tables:${t}`)) drift.push({ category: 'tables', item: t, detail: 'source config table not in contract' });
  for (const t of cTables) if (!sTables.has(t) && !isIgnored(ignoreStaleRes, t, `tables:${t}`)) stale.push({ category: 'tables', item: t, detail: 'contract config table not found in source' });

  const sNotifies = new Set(cand.events.filter((e) => e.kind === 'notify').map((e) => canonicalNotify(e.name)));
  const cNotifies = new Map();
  for (const e of ctr.events || []) {
    if (e && (e.kind === 'notify' || String(e.name || '').includes('EnumNotify_'))) cNotifies.set(canonicalNotify(e.name), e.name);
  }
  for (const n of sNotifies) if (!cNotifies.has(n) && !isIgnored(ignoreDriftRes, n, `events:${n}`)) drift.push({ category: 'events', item: n, detail: 'source EnumNotify not in contract' });
  for (const [canon, orig] of cNotifies) if (!sNotifies.has(canon) && !isIgnored(ignoreStaleRes, canon, orig, `events:${canon}`)) stale.push({ category: 'events', item: orig, detail: 'contract EnumNotify not found in source' });

  return { drift: drift.sort(byKey), stale: stale.sort(byKey), disabledSources: cand.disabledSources };
}

function parseCli(argv) {
  const o = { mode: null, target: null, gamekb: null, migrateModdeps: null, out: null, workspace: path.resolve(__dirname, '../../..'), guideFallback: undefined };
  const reqVal = (flag, i) => {
    const v = argv[i + 1];
    if (!v || v.startsWith('--')) { console.error(`missing value for ${flag}`); process.exit(2); }
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--extract' || a === '--check-drift') {
      const nxt = argv[i + 1];
      if (!nxt || (nxt.startsWith('--') && nxt !== '--all')) { console.error(`missing value for ${a}`); process.exit(2); }
      o.mode = a; o.target = nxt; i++;
    } else if (a === '--gamekb') o.gamekb = reqVal(a, i++);
    else if (a === '--out') o.out = reqVal(a, i++);
    else if (a === '--workspace') o.workspace = reqVal(a, i++);
    else if (a === '--guide-fallback') o.guideFallback = reqVal(a, i++);
    else if (a === '--migrate-moddeps') {
      const nxt = argv[i + 1];
      if (nxt && !nxt.startsWith('--')) { o.migrateModdeps = nxt; i++; }
      else o.migrateModdeps = path.join(__dirname, 'moddeps.json');
    }
  }
  return o;
}

if (require.main === module) {
  const o = parseCli(process.argv.slice(2));
  if (!o.mode || !o.target || !o.gamekb) {
    console.error('usage: node contract_extract.js (--extract|--check-drift) <Mod|--all> --gamekb <verDir> [--migrate-moddeps [path]] [--out <jsonPath>]');
    process.exit(2);
  }
  const roster = discoverRoster(o.workspace);
  const allEntries = [...roster.bepinex, ...roster.workshop, roster.modShared];
  const selected = o.target === '--all' ? allEntries : allEntries.filter((e) => e.name === o.target);
  if (!selected.length) { console.error(`unknown mod: ${o.target}`); process.exit(2); }

  const opts = { migrateModdeps: o.migrateModdeps, guideFallbackDir: o.guideFallback };
  const runOne = (entry) => {
    if (o.mode === '--extract') return extractModCandidates(entry, o.gamekb, opts);
    const ctr = entry.contractPath && fs.existsSync(entry.contractPath) ? readJson(entry.contractPath) : {};
    return { name: entry.name, modKind: entry.modKind, ...checkContractDrift(entry, ctr, o.gamekb, opts) };
  };
  const result = o.target === '--all' ? selected.map(runOne) : runOne(selected[0]);
  if (o.out) writeJson(o.out, result);
  else process.stdout.write(JSON.stringify(result, null, 2) + '\n');
}

module.exports = { extractModCandidates, checkContractDrift };
