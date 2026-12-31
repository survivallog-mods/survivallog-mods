// lib/contract_eval.js — BepInEx 5 维契约评估与 Spec §5.4 四条 L1->L3 硬升级红线
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { readJson, dirExists } = require('./fs_helpers.js');
const { normalizeType, normalizeSig, resolveDumpType } = require('./sig_norm.js');
const { parsePE, rva2Off, hexToSig, scanPattern, readRel32Target } = require('../sigscan.js');
const { computeProjectionDiff } = require('../tablesdiff.js');
const { readPageFiles, evaluateWebuiContract, safeRegExp, escRe, safeRead } = require('./webui_eval.js');

const PREDICATE_RE = /^(Try|Can|Check|Is|Has|Validate)/;
const STATUS_PRIMS = new Set(['bool', 'int', 'long', 'byte', 'sbyte', 'short', 'ushort', 'uint', 'ulong']);
const NON_ENUM = new Set(['void', 'float', 'double', 'decimal', 'string', 'object', 'char', 'Vector2', 'Vector3', 'GameObject', 'Transform', 'Task', 'UniTask', 'IEnumerator']);
const ENUM_NAME_RE = /^(?:Enum[A-Z_]|.*(?:Enum|Status|State|Code|Result|Err|Error|Reason|Flag|Mode|Type|Kind))$/;
const normTypeKey = (t) => String(t || '').trim().replace(/@[^@]+$/, '').replace(/^global::/, '').replace(/\+/g, '.').replace(/`\d+/g, '');

function typesMatch(a, b) {
  const na = normTypeKey(a), nb = normTypeKey(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const sa = na.slice(na.lastIndexOf('.') + 1), sb = nb.slice(nb.lastIndexOf('.') + 1);
  return ((!na.includes('.') || !nb.includes('.')) && sa === sb) || na.endsWith('.' + nb) || nb.endsWith('.' + na);
}

function findDumpType(dumpTypes, name) {
  if (!dumpTypes || !name) return null;
  const direct = resolveDumpType(dumpTypes, name);
  if (direct) return direct;
  const suffix = `.${name}`;
  let fb = null;
  for (const [k, v] of dumpTypes) {
    const bare = k.replace(/@[^@]+$/, '');
    if (!bare.endsWith(suffix)) continue;
    if (/^(?:GameCore|HotUpdate)\./.test(bare)) return v;
    if (!fb) fb = v;
  }
  return fb;
}
function findDiffChanged(diffIl2cpp, typeName) {
  const changed = diffIl2cpp?.changed;
  if (!changed || !typeName) return null;
  if (changed[typeName]) return { key: typeName, entry: changed[typeName] };
  for (const [k, v] of Object.entries(changed)) if (typesMatch(k, typeName)) return { key: k, entry: v };
  return null;
}
function isStatusOrEnumReturn(cand, contract, diffIl2cpp, dumpTypes) {
  const raw = cand?.ret ? String(cand.ret) : '', norm = normalizeType(raw);
  if (!norm) return false;
  if (STATUS_PRIMS.has(norm) || cand.isEnum === true) return true;
  if (NON_ENUM.has(norm) || norm.endsWith('[]') || norm.includes('<')) return false;
  if (dumpTypes && findDumpType(dumpTypes, raw)?.kind === 'enum') return true;
  if ((contract?.enums || []).some((e) => typesMatch(e.type, raw))) return true;
  const ec = findDiffChanged(diffIl2cpp, raw)?.entry?.enumChanges;
  if (ec && (ec.added?.length || ec.removed?.length || ec.valueChanged?.length)) return true;
  return ENUM_NAME_RE.test(norm.slice(norm.lastIndexOf('.') + 1));
}
function hasHarmonyStateMachine(diffIl2cpp, declaringType, member, contract) {
  if ((findDiffChanged(diffIl2cpp, declaringType)?.entry?.newStateMachines || []).some((sm) => sm.startsWith(`<${member}>d__`))) return true;
  for (const h of contract?.hooks || []) {
    if ((h.kind && h.kind !== 'harmony') || !h.member) continue;
    if ((findDiffChanged(diffIl2cpp, h.type)?.entry?.newStateMachines || []).some((sm) => sm.startsWith(`<${h.member}>d__`))) return true;
  }
  return false;
}
function classifyAbiChange(abiIssue, diffIl2cpp, contract, dumpTypes) {
  const reason = abiIssue?.reason || 'unknown', member = String(abiIssue?.member || ''), decl = String(abiIssue?.declaringType || '');
  const cands = Array.isArray(abiIssue?.actualCandidates) ? abiIssue.actualCandidates : [];
  const hasBadOpt = (list) => list.some((c) => c && (c.defaultValuesChanged === true || c.insertedNonTrailing === true));

  if (abiIssue?.kind === 'field' && reason === 'return-type-changed') return { level: 'L3', upgradedByRule: null, reason };
  if (['missing-type', 'missing-member', 'param-mismatch', 'static-mismatch'].includes(reason)) {
    if (reason === 'param-mismatch' && hasBadOpt(cands)) return { level: 'L3', upgradedByRule: 'rule2_default_or_non_trailing', reason };
    return { level: cands.length === 1 ? 'L2' : 'L3', upgradedByRule: null, reason };
  }
  if (reason === 'return-type-changed' || reason === 'optional-param-added') {
    const expRet = normalizeType(abiIssue?.expectedRet || '');
    if (PREDICATE_RE.test(member) || (expRet === 'void' && cands.some((c) => isStatusOrEnumReturn(c, contract, diffIl2cpp, dumpTypes)))) return { level: 'L3', upgradedByRule: 'rule1_return_or_predicate', reason };
    if (abiIssue?.defaultValuesChanged === true || abiIssue?.insertedNonTrailing === true || hasBadOpt(cands)) return { level: 'L3', upgradedByRule: 'rule2_default_or_non_trailing', reason };
    if (hasHarmonyStateMachine(diffIl2cpp, decl, member, contract)) return { level: 'L3', upgradedByRule: 'rule3_async_state_machine', reason };
    const inHooks = (contract?.hooks || []).some((h) => typesMatch(h.type, decl) && h.member === member);
    const memberRe = /^[A-Za-z_]\w*$/.test(member) ? new RegExp(`(?<![A-Za-z0-9_])${escRe(member)}(?![A-Za-z0-9_])`) : null;
    const inChains = member && (contract?.chains || []).some((ch) => memberRe ? memberRe.test(String(ch)) : String(ch).includes(member));
    if (inHooks || inChains) return { level: 'L3', upgradedByRule: 'rule4_contract_hook_or_chain', reason };
    return { level: 'L1', upgradedByRule: null, reason };
  }
  return { level: 'L3', upgradedByRule: null, reason };
}

function parseDumpConsts(typeEntry) {
  const members = [];
  for (const raw of typeEntry?.body || []) {
    const l = raw.trim();
    const mc = l.match(/^(?:public|private|internal|protected)?\s*const\s+(.+?)\s+([A-Za-z_]\w*)\s*=\s*(.+);$/);
    if (mc) {
      const val = mc[3].trim().replace(/[uUlL]+$/, '');
      members.push({ name: mc[2], value: /^-?0x[0-9a-fA-F]+$/.test(val) ? parseInt(val, 16) : /^-?\d+$/.test(val) ? Number(val) : val.replace(/^"|"$/g, '') });
      continue;
    }
    const mb = l.match(/^([A-Za-z_]\w*)\s*=\s*(-?(?:0x[0-9a-fA-F]+|\d+))\s*,?$/);
    if (mb) members.push({ name: mb[1], value: /^-?0x/i.test(mb[2]) ? parseInt(mb[2], 16) : Number(mb[2]) });
  }
  return members;
}

function matchHookInDump(dumpTypes, h) {
  const t = findDumpType(dumpTypes, h.type);
  if (!t) return { ok: false, reason: 'missing-type' };
  if (h.kind === 'reflect-type' || !h.member) return { ok: true };
  if (h.kind === 'reflect-field') return t.body.some((l) => new RegExp(`(?:^|[\\s.])${escRe(h.member)}\\s*[;{=]`).test(l)) ? { ok: true } : { ok: false, reason: 'missing-member' };
  const shortCls = t.key.replace(/@[^@]+$/, '').split('.').pop().replace(/`\d+$/, '');
  const mRe = new RegExp(`(?:^|[\\s.])(?:([^\\s(]+)\\s+)?${h.member === '.ctor' ? `(?:\\.ctor|${escRe(shortCls)})` : escRe(h.member)}\\s*(?:<[^>]+>)?\\s*\\(([^)]*)\\)`);
  const lines = t.body.filter((l) => mRe.test(l));
  if (!lines.length) return { ok: false, reason: 'missing-member' };
  const expSig = h.sig ? normalizeSig(h.sig) : null, expRet = h.ret ? normalizeType(h.ret) : null;
  for (const l of lines) {
    const m = l.match(mRe);
    if (expSig && normalizeSig(m[2]) !== expSig) continue;
    if (expRet && m[1] && normalizeType(m[1]) !== expRet) continue;
    if (typeof h.static === 'boolean' && /\bstatic\b/.test(l) !== h.static) continue;
    return { ok: true };
  }
  return { ok: false, reason: 'param-mismatch' };
}

function evaluateDim1(entry, ctr, ctx, add) {
  const { dumpTypes, diffIl2cpp, webuiDir } = ctx;
  const abiHooks = ctx.abiVerifyResult?.hooks || null;
  (ctr.hooks || []).forEach((h, i) => {
    const ar = abiHooks?.[i];
    if (!ar || !ar.ok) {
      if (dumpTypes && (!ar || ar.reason === 'missing-member')) {
        const dr = matchHookInDump(dumpTypes, h);
        if (!dr.ok) add(1, dr.reason === 'param-mismatch' ? 'L2' : 'L3', `HOOK_${dr.reason.toUpperCase()}`, `${h.type}.${h.member}: ${dr.reason}`);
      } else if (ar) {
        add(1, ['static-mismatch', 'param-mismatch'].includes(ar.reason) ? 'L2' : 'L3', `HOOK_${String(ar.reason || 'FAILED').toUpperCase()}`, `${h.type}.${h.member}: ${ar.reason} (${ar.actual || 'none'})`);
      }
    }
    if ((!h.kind || h.kind === 'harmony') && h.member) {
      const hit = (findDiffChanged(diffIl2cpp, h.type)?.entry?.newStateMachines || []).find((sm) => sm.startsWith(`<${h.member}>d__`));
      if (hit) add(1, 'L3', 'HARMONY_STATE_MACHINE', `${h.type}.${h.member} added state machine ${hit}`);
    }
  });
  const modSrcFiles = ctx.modSourceFiles || [...(entry?.csprojInfo?.compileFiles || []), ...(entry?.csprojInfo?.embeddedWebFiles || [])];
  const modSrcText = modSrcFiles.length ? modSrcFiles.map(safeRead).join('\n') : '';
  for (const ev of ctr.events || []) {
    if ((ev.kind === 'notify' || ev.kind === 'redux') && dumpTypes) {
      const dot = String(ev.name || '').lastIndexOf('.');
      const fullT = ev.kind === 'redux' ? findDumpType(dumpTypes, ev.name) : null;
      const t = fullT || findDumpType(dumpTypes, dot > 0 ? ev.name.slice(0, dot) : ev.name);
      if (!t) { add(1, 'L3', `EVENT_${ev.kind.toUpperCase()}_BROKEN`, `${ev.name} type missing`); continue; }
      if (!fullT && dot > 0) {
        const mem = parseDumpConsts(t).find((x) => x.name === ev.name.slice(dot + 1));
        if (!mem || (ev.value != null && mem.value !== ev.value)) add(1, 'L3', `EVENT_${ev.kind.toUpperCase()}_BROKEN`, `${ev.name} ${!mem ? 'member missing' : `value=${mem.value} != ${ev.value}`}`);
      }
    } else if ((ev.kind === 'postMessage' || ev.kind === 'webviewBridge') && webuiDir && dirExists(webuiDir)) {
      if (ev.pageId && ev.pageId !== 'Root' && !dirExists(path.join(webuiDir, 'UI', ev.pageId))) add(1, 'L3', 'EVENT_POSTMESSAGE_BROKEN', `${ev.name}: page UI/${ev.pageId} missing`);
      else if (ev.name) {
        const pgFiles = ev.pageId ? (readPageFiles(webuiDir, ev.pageId) || []) : [];
        if (!modSrcText.includes(ev.name) && !pgFiles.map((f) => f.text).join('\n').includes(ev.name) && (pgFiles.length > 0 || modSrcFiles.length > 0)) {
          add(1, 'L3', 'EVENT_BRIDGE_MISSING', `${ev.name} not found in ${ev.pageId || 'source'}`);
        }
      }
    }
  }
  for (const tw of ctr.typeWatch || []) {
    const hits = (diffIl2cpp?.added || []).filter((t) => safeRegExp(tw.pattern).test(t));
    if (hits.length) add(1, 'L3', 'TYPE_WATCH_HIT', `${tw.pattern} matched: ${hits.slice(0, 5).join(', ')}`);
  }
}

function evaluateDim3(ctr, ctx, add) {
  const { dumpTypes, diffIl2cpp, diffTables, tablesDir, prevTablesDir } = ctx;
  let tblIndex = ctx.tableIndex || null;
  if (!tblIndex && tablesDir && fs.existsSync(path.join(tablesDir, '_index.json'))) {
    tblIndex = new Map((readJson(path.join(tablesDir, '_index.json')).tables || []).map((t) => [t.name, t.columns || []]));
  }
  const cfgMgr = findDumpType(dumpTypes, 'ConfigManager');
  for (const t of ctr.tables || []) {
    const acc = t.accessor || `_${t.table}_Dict`;
    const watch = Array.isArray(t.watch) && t.watch.length ? t.watch : ['schema'];
    const wildCols = t.cols === '*' || (Array.isArray(t.cols) && t.cols.includes('*'));
    if (cfgMgr && !cfgMgr.body.some((l) => l.includes(acc))) add(3, 'L3', 'TABLE_ACCESSOR_MISSING', `ConfigManager.${acc} missing`);
    if (!wildCols && Array.isArray(t.cols)) {
      const rowT = findDumpType(dumpTypes, t.table);
      if (dumpTypes && !rowT) add(3, 'L3', 'TABLE_ROW_TYPE_MISSING', `${t.table} row class missing`);
      const tc = diffTables?.changedTables?.[t.table];
      const colLvl = tc?.addedCols?.length === 1 && tc?.removedCols?.length === 1 ? 'L2' : 'L3';
      for (const col of t.cols) {
        const idxCols = tblIndex?.get?.(t.table);
        if (rowT && !rowT.body.some((l) => new RegExp(`(?:^|[\\s.])${escRe(col)}\\s*[;{]`).test(l))) add(3, colLvl, 'TABLE_COL_MISSING', `${t.table}.${col} missing in dump`);
        else if (idxCols?.length && !idxCols.includes(col)) add(3, colLvl, 'TABLE_COL_MISSING', `${t.table}.${col} missing in _index.json`);
      }
    }
    if (diffTables && !diffTables.baselineMissing) {
      if (diffTables.removedTables?.includes(t.table)) add(3, 'L3', 'TABLE_REMOVED', `${t.table} removed`);
      const tc = diffTables.changedTables?.[t.table];
      if (watch.includes('newRows') && tc && (tc.addedKeys?.length > 0 || tc.rowDelta > 0)) add(3, 'L3', 'TABLE_NEW_ROWS', `${t.table} +${tc.rowDelta} rows`);
      if (watch.includes('removedRows') && tc && (tc.removedKeys?.length > 0 || tc.rowDelta < 0)) add(3, 'L3', 'TABLE_REMOVED_ROWS', `${t.table} ${tc.rowDelta} rows`);
    }
    if (watch.includes('rowSemantics')) {
      const loadTbl = (dir, map) => map?.[t.table] || (dir && fs.existsSync(path.join(dir, `${t.table}.json`)) ? readJson(path.join(dir, `${t.table}.json`)) : null);
      const oldJ = loadTbl(prevTablesDir, ctx.oldTablesMap), newJ = loadTbl(tablesDir, ctx.newTablesMap);
      if (oldJ && newJ) {
        const proj = computeProjectionDiff(oldJ, newJ, t.keys ?? null, t.cols ?? null);
        if (proj.changed) add(3, 'L3', 'TABLE_ROW_SEMANTICS_CHANGED', `${t.table} projection changed (+${proj.addedKeys.length}/-${proj.removedKeys.length}/~${proj.modifiedRows.length})`);
      }
    }
  }
  const abiEnums = ctx.abiVerifyResult?.enums || null;
  (ctr.enums || []).forEach((e, i) => {
    const ar = abiEnums?.[i];
    if (!ar || !ar.ok) {
      if (dumpTypes && (!ar || !ar.allMembers?.length)) {
        const t = findDumpType(dumpTypes, e.type);
        const mems = parseDumpConsts(t);
        const miss = (e.used || []).filter((u) => !mems.some((m) => m.name === u || m.value === u));
        if (!t || miss.length) add(3, 'L3', 'ENUM_USED_MISSING', `${e.type} missing used: ${miss.join(',') || 'type'}`);
      } else if (ar) add(3, 'L3', 'ENUM_USED_MISSING', `${e.type} missing used: ${(ar.missingUsed || []).join(',')}`);
    }
    if (e.watchNew) {
      const ec = findDiffChanged(diffIl2cpp, e.type)?.entry?.enumChanges;
      if (ec?.added?.length) add(3, 'L3', 'ENUM_NEW_MEMBER', `${e.type} added: ${ec.added.map((x) => `${x.name}=${x.value}`).join(', ')}`);
      if (ec?.valueChanged?.length) add(3, 'L3', 'ENUM_VALUE_CHANGED', `${e.type} value changed`);
    }
  });
}

function extractAddedMemberNames(lines) {
  const names = [];
  for (const raw of lines) {
    const l = String(raw).trim();
    if (!l || l.startsWith('[') || l.startsWith('//') || l.includes('k__BackingField')) continue;
    const m = l.match(/\b([A-Za-z_]\w*)\s*(?:<[^>()]+>)?\s*(?:\(|;\s*$|=\s*|\{\s*(?:get|set)\b)/);
    if (!m) continue;
    const n = m[1];
    if (/^(?:get|set)_/.test(n) && names.includes(n.slice(4))) continue;
    if (!names.includes(n)) names.push(n);
  }
  return (names.length ? names : lines).slice(0, 6);
}

function evaluateDim4And5(ctr, ctx, add) {
  const { dumpTypes, diffIl2cpp, webuiDir } = ctx;
  if (ctr.assets?.unitySensitive && ctx.unityVersionChanged) add(4, 'L3', 'UNITY_VERSION_CHANGED', 'Unity engine version changed');
  for (const ic of ctr.assets?.icons || []) {
    const rel = String(ic).replace(/\\/g, '/').replace(/^\/+/, '');
    if (ctx.modIcons?.has(path.basename(rel).toLowerCase())) continue;
    if (webuiDir && dirExists(webuiDir) && !fs.existsSync(path.join(webuiDir, rel))) add(4, rel.endsWith('/') ? 'L3' : 'L2', 'ASSET_ICON_MISSING', `webui/${rel} missing`);
  }
  for (const sfx of ctr.assets?.sfx || []) {
    const dot = String(sfx).lastIndexOf('.');
    if (dot > 0 && dumpTypes) {
      const t = findDumpType(dumpTypes, sfx.slice(0, dot));
      if (!t || !t.body.some((l) => new RegExp(`(?:^|[\\s.])${escRe(sfx.slice(dot + 1))}\\s*\\(`).test(l))) add(4, 'L3', 'ASSET_SFX_MISSING', `${sfx} missing in dump`);
    }
  }
  for (const st of ctr.save?.types || []) {
    if ((diffIl2cpp?.removed || []).some((r) => typesMatch(r, st))) add(5, 'L3', 'SAVE_TYPE_REMOVED', `${st} removed`);
    const chg = findDiffChanged(diffIl2cpp, st)?.entry;
    const addL = chg?.addedLines || [], remL = chg?.removedLines || [];
    if (remL.length) add(5, 'L3', 'SAVE_TYPE_CHANGED', `${st} members changed (+${addL.length}/-${remL.length})`);
    else if (addL.length) add(5, 'REVIEW', 'SAVE_TYPE_ADDED_ONLY', `${st} added +${addL.length}: ${extractAddedMemberNames(addL).join(', ')}`);
  }
  if (!(ctr.nativeSigs || []).length) return;
  const pePath = ctx.pePath || (ctx.verDir ? path.join(ctx.verDir, 'binaries', 'GameAssembly.dll') : null);
  let pe = ctx._peCache;
  if (!pe && (ctx.peBuffer || (pePath && fs.existsSync(pePath)))) {
    const buf = ctx.peBuffer || fs.readFileSync(pePath), parsed = parsePE(buf);
    pe = ctx._peCache = { buf, ...parsed, secBuf: parsed.il2cpp ? buf.subarray(parsed.il2cpp.rawPtr, parsed.il2cpp.rawPtr + parsed.il2cpp.rawSize) : null };
  }
  for (const ns of ctr.nativeSigs) {
    if (!pe || !pe.secBuf) { add(5, 'L3', 'NATIVE_SIG_NO_PE', `${ns.name}: GameAssembly.dll/il2cpp unavailable`); continue; }
    const hits = scanPattern(pe.secBuf, hexToSig(ns.sigHex)), exp = ns.expectHits ?? 1;
    if (!hits.length) add(5, 'L3', 'NATIVE_SIG_NOT_FOUND', `${ns.name}: 0 hits`);
    else if (hits.length !== exp) add(5, 'L3', 'NATIVE_SIG_MULTI_HIT', `${ns.name}: ${hits.length} hits != ${exp}`);
    else if (ns.expectOldSlot != null && ns.rel32ByteOff != null) {
      const { slotRva } = readRel32Target(pe.buf, pe.sections, pe.il2cpp, pe.secBuf, hits[0], ns.rel32ByteOff);
      const off = rva2Off(pe.sections, slotRva), val = off >= 0 && off + 4 <= pe.buf.length ? pe.buf.readFloatLE(off) : NaN;
      if (!Number.isFinite(val) || Math.abs(val - ns.expectOldSlot) > 1e-4) add(5, 'L3', 'NATIVE_SIG_SLOT_MISMATCH', `${ns.name}: slot ${val} != ${ns.expectOldSlot}`);
    }
  }
}

function evaluateBepInExContract(entry, contract, ctx = {}) {
  const findings = [], tagSet = new Set(), ctr = contract || {};
  const normCtx = { ...ctx, webuiDir: ctx.webuiDir || (ctx.verDir ? path.join(ctx.verDir, 'webui') : null), tablesDir: ctx.tablesDir || (ctx.verDir ? path.join(ctx.verDir, 'tables') : null), prevTablesDir: ctx.prevTablesDir || (ctx.prevVerDir ? path.join(ctx.prevVerDir, 'tables') : null) };
  const add = (dim, level, code, detail, tag) => { findings.push({ dim, level, code, detail }); if (tag) tagSet.add(tag); };
  evaluateDim1(entry, ctr, normCtx, add);
  const { reviewUi } = evaluateWebuiContract(ctr.webui, normCtx.webuiDir, normCtx.diffWebui, add);
  evaluateDim3(ctr, normCtx, add); evaluateDim4And5(ctr, normCtx, add);
  if (normCtx._peCache && !ctx._peCache) ctx._peCache = normCtx._peCache;
  return { findings, reviewUi, tags: [...tagSet] };
}

module.exports = { classifyAbiChange, evaluateBepInExContract };
