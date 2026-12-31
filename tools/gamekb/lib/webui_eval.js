// lib/webui_eval.js — 维度 2：官方 WebUI 页面锚点、CSS 规则、全局函数、Vue 状态、变更提醒与跨页正则监控
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { walkFiles, dirExists } = require('./fs_helpers.js');

const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const safeRead = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''); } catch { return ''; } };

function safeRegExp(pat) {
  try { return new RegExp(pat); } catch {
    return new RegExp(String(pat).replace(/(^|[^.])\*/g, '$1.*'));
  }
}

function readPageFiles(webuiDir, pageDirName) {
  if (!webuiDir || !dirExists(webuiDir)) return null;
  const out = [];
  if (pageDirName === 'Root') {
    for (const ent of fs.readdirSync(webuiDir, { withFileTypes: true })) {
      if (ent.isFile() && /\.(?:html|js|css)$/i.test(ent.name)) {
        out.push({ rel: ent.name, text: safeRead(path.join(webuiDir, ent.name)) });
      }
    }
    return out;
  }
  const dir = path.join(webuiDir, 'UI', pageDirName);
  if (!dirExists(dir)) return null;
  for (const rel of walkFiles(dir)) {
    if (/\.(?:html|js|css)$/i.test(rel)) {
      out.push({ rel: `UI/${pageDirName}/${rel}`, text: safeRead(path.join(dir, rel)) });
    }
  }
  return out;
}

function checkCssRule(files, ruleSpec) {
  const m = String(ruleSpec).match(/^([^{]+)\{([^}]+)\}$/);
  if (!m) return false;
  const sel = m[1].trim();
  const props = m[2].split(/[;,]/).map((s) => s.trim()).filter(Boolean);
  let css = '';
  for (const f of files) {
    if (/\.css$/i.test(f.rel)) css += '\n' + f.text;
    else if (/\.html$/i.test(f.rel)) {
      for (const sm of f.text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) css += '\n' + sm[1];
    }
  }
  css = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const bm of css.matchAll(/([^{}@]+)\{([^{}]+)\}/g)) {
    const selectors = bm[1].split(',').map((s) => s.trim());
    if (!selectors.some((s) => s === sel || s.endsWith(' ' + sel) || s.endsWith('>' + sel))) continue;
    const body = bm[2];
    if (props.every((p) => new RegExp(`(?:^|[;\\s])${escRe(p)}\\s*:`, 'i').test(body))) return true;
  }
  return false;
}

function readBalancedParens(code, openIdx) {
  let depth = 0, quote = null;
  for (let i = openIdx; i < code.length; i++) {
    const ch = code[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(') depth++;
    else if (ch === ')' && --depth === 0) return i;
  }
  return -1;
}

function countJsParams(paramStr) {
  const c = paramStr.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim();
  if (!c) return 0;
  let depth = 0, count = 1, quote = null;
  for (let i = 0; i < c.length; i++) {
    const ch = c[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) count++;
  }
  return count;
}

function extractJsGlobals(files) {
  const map = new Map();
  const re = /(?:(?:window|global)\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:function(?:\s+[A-Za-z_$][\w$]*)?)?|(?:async\s+)?function\s+([A-Za-z_$][\w$]*))\s*\(/g;
  for (const f of files) {
    const scripts = /\.js$/i.test(f.rel)
      ? [f.text]
      : /\.html$/i.test(f.rel) ? [...f.text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]) : [];
    for (const code of scripts) {
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(code)) !== null) {
        const name = m[1] || m[2];
        const openIdx = m.index + m[0].length - 1;
        const closeIdx = readBalancedParens(code, openIdx);
        if (closeIdx > openIdx) map.set(name, countJsParams(code.slice(openIdx + 1, closeIdx)));
      }
      for (const em of code.matchAll(/(?:window|global)\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/g)) {
        if (!map.has(em[1]) && map.has(em[2])) map.set(em[1], map.get(em[2]));
      }
    }
  }
  return map;
}

function matchesDeclaredFiles(pgDir, declaredFiles, pDiff) {
  const norm = (s) => String(s || '').replace(/\\/g, '/').replace(/^(?:\.\/|\/)+/, '').toLowerCase();
  const changed = new Set([
    ...(pDiff.files || []),
    ...(pDiff.addedFiles || []),
    ...(pDiff.modifiedFiles || []),
    ...(pDiff.removedFiles || []),
  ].map(norm));
  const prefix = pgDir === 'Root' ? '' : `ui/${String(pgDir).toLowerCase()}/`;
  return declaredFiles.some((d) => {
    const nw = norm(d);
    return nw && (changed.has(nw) || (prefix && changed.has(prefix + nw)));
  });
}

function shouldEmitReviewUi(pg, pDiff) {
  if (pg.mode !== 'inject' || !pDiff?.nonWhitespaceChanged) return false;
  if (Array.isArray(pg.files) && pg.files.length) return matchesDeclaredFiles(pg.dir, pg.files, pDiff);
  if (pg.dir === 'Root' && Array.isArray(pDiff.modifiedFiles)
    && pDiff.modifiedFiles.length === 0 && (pDiff.removedFiles || []).length === 0 && (pDiff.addedFiles || []).length > 0) {
    return false;
  }
  return true;
}

function evaluateWebuiContract(webuiSpec, webuiDir, diffWebui, addFinding) {
  let reviewUi = false;
  if (!webuiSpec) return { reviewUi };

  for (const pg of webuiSpec.pages || []) {
    const files = readPageFiles(webuiDir, pg.dir);
    if (webuiDir && dirExists(webuiDir) && !files) {
      addFinding(2, 'L3', 'WEBUI_PAGE_MISSING', `UI/${pg.dir} missing`, 'L3(UI)');
      continue;
    }
    if (files) {
      const joined = files.map((f) => f.text).join('\n');
      for (const anc of pg.anchors || []) {
        if (!joined.includes(anc)) {
          const lvl = pg.mode === 'inject' ? 'L3' : 'L2';
          addFinding(2, lvl, 'WEBUI_ANCHOR_MISSING', `${pg.dir} missing anchor "${anc}"`, `${lvl}(UI)`);
        }
      }
      for (const cr of pg.cssRules || []) {
        if (!checkCssRule(files, cr)) {
          addFinding(2, 'L2', 'WEBUI_CSS_RULE_MISSING', `${pg.dir} missing CSS rule ${cr}`, 'L2(UI)');
        }
      }
      if ((pg.globals || []).length) {
        const gMap = extractJsGlobals(files);
        for (const gs of pg.globals) {
          const gm = String(gs).match(/^([A-Za-z_$][\w$]*)(?:\((\d+)\))?$/);
          if (!gm) continue;
          const actual = gMap.get(gm[1]);
          if (actual === undefined || (gm[2] !== undefined && actual !== Number(gm[2]))) {
            addFinding(2, 'L3', 'WEBUI_GLOBAL_BROKEN', `${pg.dir} global ${gs} actual=${actual ?? 'missing'}`, 'L3(UI)');
          }
        }
      }
      for (const vs of pg.vueState || []) {
        const parts = String(vs).split('.').filter(Boolean);
        const ok = joined.includes(vs) || (parts.length > 1 && parts.every((p) => new RegExp(`\\b${escRe(p)}\\b`).test(joined)));
        if (!ok) addFinding(2, 'L3', 'WEBUI_VUE_STATE_MISSING', `${pg.dir} missing vueState "${vs}"`, 'L3(UI)');
      }
    }

    const pDiff = pg.dir === 'Root' ? diffWebui?.root : diffWebui?.pages?.changed?.[pg.dir];
    if (shouldEmitReviewUi(pg, pDiff)) {
      reviewUi = true;
      const doms = (pDiff.addedDomQueries || []).map((q) => q.selector).join(', ');
      const zooms = (pDiff.zoomHits || []).map((z) => z.keyword).join(', ');
      const globs = (pDiff.changedGlobals || []).map((g) => `${g.kind}:${g.name}`).join(', ');
      addFinding(2, 'REVIEW', 'REVIEW_UI', `${pg.dir} changed (dom=[${doms}] zoom=[${zooms}] globals=[${globs}])`, 'REVIEW(UI)');
    }
  }

  if ((webuiSpec.watchPatterns || []).length && diffWebui && !diffWebui.baselineMissing) {
    const scopes = [];
    if (diffWebui.root?.changed) scopes.push({ name: 'Root', info: diffWebui.root, isAdded: false });
    for (const [k, v] of Object.entries(diffWebui.pages?.changed || {})) scopes.push({ name: `UI/${k}`, info: v, isAdded: false });
    const seenAdded = new Set();
    for (const [k, v] of Object.entries(diffWebui.pages?.addedDetails || {})) {
      seenAdded.add(k);
      scopes.push({ name: `UI/${k}(added)`, info: v, isAdded: true });
    }
    for (const k of diffWebui.pages?.added || []) {
      if (!seenAdded.has(k)) {
        const pgFiles = readPageFiles(webuiDir, k) || [];
        scopes.push({ name: `UI/${k}(added)`, info: { files: pgFiles.map((f) => f.rel) }, isAdded: true });
      }
    }
    for (const pat of webuiSpec.watchPatterns) {
      const re = safeRegExp(pat);
      const hits = [];
      for (const sc of scopes) {
        if (!sc.isAdded && Array.isArray(sc.info.diffLines)) {
          if (re.test(sc.info.diffLines.join('\n'))) hits.push(sc.name);
          continue;
        }
        const metaTxt = [
          ...(sc.info.zoomHits || []).map((x) => x.text || x.keyword),
          ...(sc.info.addedDomQueries || []).map((x) => x.selector),
          ...(sc.info.changedGlobals || []).map((x) => x.newSignature || x.signature || x.name),
        ].join('\n');
        const diskTxt = webuiDir ? (sc.info.files || []).map((r) => safeRead(path.join(webuiDir, r))).join('\n') : '';
        if (re.test(metaTxt) || re.test(diskTxt)) hits.push(sc.name);
      }
      if (hits.length) addFinding(2, 'L3', 'WEBUI_WATCH_PATTERN_HIT', `pattern /${pat}/ hit ${hits.join(', ')}`, 'L3(UI)');
    }
  }

  return { reviewUi };
}

module.exports = { readPageFiles, checkCssRule, extractJsGlobals, evaluateWebuiContract, safeRegExp, escRe, safeRead };
