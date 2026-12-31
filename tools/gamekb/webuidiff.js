// webuidiff.js — gamekb 工具：按 Root / UI/<PageDir> / assets 分组对比两版 StreamingAssets/WebUI
// CLI: node webuidiff.js <oldWebuiDir> <newWebuiDir> --json <outJson> --md <outMd> [--exclude-icons <jsonPath>]
// Export: diffWebui(oldDir, newDir, opts), formatMarkdown(diff)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writeUtf8, writeJson, readJson, walkFiles, asciiSort, dirExists } = require('./lib/fs_helpers.js');

const TEXT_EXT_RE = /\.(?:js|html|css)$/i;
const JS_OR_HTML_RE = /\.(?:js|html)$/i;
const ZOOM_KEYWORDS = ['body.style.zoom', 'createViewportFit', 'needFit', 'cartLock', 'offsetWidth', 'offsetHeight', 'style.zoom'];
const DOM_QUERY_RE = /\b(querySelectorAll|querySelector|getElementById)\s*\(\s*(['"`])([^'"`]+)\2\s*\)/g;
const SCRIPT_BLOCK_RE = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const REGEX_PREV_RE = /[=(:,;!&|?{}\[+\-*~^%\n]/;
const DIFF_LINES_CAP = 2000;

function buildExcludeSet(excludeIcons) {
  const set = new Set();
  for (const item of excludeIcons || []) {
    if (typeof item === 'string' && item.trim()) set.add(path.basename(item.trim().replace(/\\/g, '/')).toLowerCase());
  }
  return set;
}

function groupWebuiFiles(dir, excludeSet) {
  const root = new Map();
  const pages = new Map();
  const assets = new Set();

  for (const rel of walkFiles(dir)) {
    const slash = rel.indexOf('/');
    if (slash < 0) {
      root.set(rel, path.join(dir, rel));
      continue;
    }
    const top = rel.slice(0, slash);
    if (top === 'UI') {
      const rest = rel.slice(slash + 1);
      const nextSlash = rest.indexOf('/');
      if (nextSlash > 0) {
        const pageDir = rest.slice(0, nextSlash);
        if (!pages.has(pageDir)) pages.set(pageDir, new Map());
        pages.get(pageDir).set(rel, path.join(dir, rel));
      }
    } else if (top === 'Res') {
      if (excludeSet.has(path.basename(rel).toLowerCase())) continue;
      assets.add(rel);
    } else if (top === 'fonts') {
      assets.add(rel);
    }
  }
  return { root, pages, assets };
}

function diffAddedLines(oldText, newText) {
  const oldCounts = new Map();
  if (oldText) {
    for (const raw of oldText.split(/\r?\n/)) {
      const k = raw.trim();
      if (k) oldCounts.set(k, (oldCounts.get(k) || 0) + 1);
    }
  }
  const added = [];
  const newLines = newText ? newText.split(/\r?\n/) : [];
  for (let i = 0; i < newLines.length; i++) {
    const trimmed = newLines[i].trim();
    if (!trimmed) continue;
    const prev = oldCounts.get(trimmed) || 0;
    if (prev > 0) {
      oldCounts.set(trimmed, prev - 1);
    } else {
      added.push({ line: i + 1, text: trimmed });
    }
  }
  return added;
}

function collectDiffLines(oldText, newText, targetSet) {
  if (!targetSet || targetSet.size >= DIFF_LINES_CAP) return;
  const countLines = (txt) => {
    const map = new Map();
    if (!txt) return map;
    for (const raw of txt.split(/\r?\n/)) {
      const k = raw.trim();
      if (k) map.set(k, (map.get(k) || 0) + 1);
    }
    return map;
  };
  const oldCounts = countLines(oldText);
  const newCounts = countLines(newText);
  for (const [line, cnt] of newCounts) {
    if (targetSet.size >= DIFF_LINES_CAP) return;
    if (cnt !== (oldCounts.get(line) || 0)) targetSet.add(line);
  }
  for (const [line, cnt] of oldCounts) {
    if (targetSet.size >= DIFF_LINES_CAP) return;
    if (cnt !== (newCounts.get(line) || 0)) targetSet.add(line);
  }
}

function collectDomQueries(text) {
  const set = new Set();
  if (!text) return set;
  DOM_QUERY_RE.lastIndex = 0;
  let m;
  while ((m = DOM_QUERY_RE.exec(text)) !== null) {
    if (m[2] === '`' && m[3].includes('${')) continue;
    set.add(`${m[1]}:${m[3]}`);
  }
  return set;
}

function countParams(paramStr) {
  const stripped = paramStr.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '').trim();
  if (!stripped) return 0;
  let depth = 0, commas = 0, quote = null;
  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i];
    if (quote) { if (ch === '\\') i++; else if (ch === quote) quote = null; continue; }
    if (ch === "'" || ch === '"' || ch === '`') { quote = ch; continue; }
    if (ch === '(' || ch === '[' || ch === '{') depth++;
    else if (ch === ')' || ch === ']' || ch === '}') depth--;
    else if (ch === ',' && depth === 0) commas++;
  }
  return commas + 1;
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

function extractGlobalsFromScript(code) {
  const globals = new Map();
  const declared = new Map();
  const exportsRef = [];
  let braceDepth = 0;
  let lastNonWs = '\n';
  let i = 0;
  const len = code.length;

  const isIdentStart = (c) => (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || c === '_' || c === '$';
  const isIdent = (c) => isIdentStart(c) || (c >= '0' && c <= '9');

  while (i < len) {
    const ch = code[i];
    if (ch === '/' && code[i + 1] === '/') { i += 2; while (i < len && code[i] !== '\n') i++; continue; }
    if (ch === '/' && code[i + 1] === '*') { i += 2; while (i < len && !(code[i] === '*' && code[i + 1] === '/')) i++; i += 2; continue; }
    if (ch === '/' && REGEX_PREV_RE.test(lastNonWs)) {
      let j = i + 1, inClass = false, closed = false;
      while (j < len && code[j] !== '\n') {
        if (code[j] === '\\') { j += 2; continue; }
        if (code[j] === '[') inClass = true;
        else if (code[j] === ']') inClass = false;
        else if (code[j] === '/' && !inClass) { closed = true; j++; break; }
        j++;
      }
      if (closed) { lastNonWs = '/'; i = j; continue; }
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      i++;
      while (i < len && code[i] !== ch) { if (code[i] === '\\') i++; i++; }
      i++; lastNonWs = ch; continue;
    }
    if (ch === '{') { braceDepth++; lastNonWs = ch; i++; continue; }
    if (ch === '}') { if (braceDepth > 0) braceDepth--; lastNonWs = ch; i++; continue; }

    if (isIdentStart(ch) && (i === 0 || !isIdent(code[i - 1]))) {
      const slice = code.slice(i, i + 160);
      const mwFn = slice.match(/^(?:window|global)\.([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?function(?:\s+[A-Za-z_$][\w$]*)?\s*\(/);
      if (mwFn) {
        const openIdx = i + mwFn[0].length - 1;
        const closeIdx = readBalancedParens(code, openIdx);
        if (closeIdx > openIdx) {
          const name = mwFn[1];
          const params = code.slice(openIdx + 1, closeIdx).trim();
          globals.set(name, { arity: countParams(params), signature: `window.${name} = function(${params})` });
          lastNonWs = ')';
          i = closeIdx + 1;
          continue;
        }
      }
      const mwRef = slice.match(/^(?:window|global)\.([A-Za-z_$][\w$]*)\s*=\s*([A-Za-z_$][\w$]*)\s*;/);
      if (mwRef) {
        exportsRef.push({ exportName: mwRef[1], identName: mwRef[2] });
        lastNonWs = ';';
        i += mwRef[0].length;
        continue;
      }
      const mf = slice.match(/^(?:async\s+)?function\s+([A-Za-z_$][\w$]*)\s*\(/);
      if (mf) {
        const openIdx = i + mf[0].length - 1;
        const closeIdx = readBalancedParens(code, openIdx);
        if (closeIdx > openIdx) {
          const name = mf[1];
          const params = code.slice(openIdx + 1, closeIdx).trim();
          const entry = { arity: countParams(params), signature: `function ${name}(${params})` };
          if (!declared.has(name) || braceDepth <= 1) declared.set(name, entry);
          if (braceDepth === 0) globals.set(name, entry);
          lastNonWs = ')';
          i = closeIdx + 1;
          continue;
        }
      }
    }
    if (!/\s/.test(ch)) lastNonWs = ch;
    i++;
  }
  for (const { exportName, identName } of exportsRef) {
    if (!globals.has(exportName) && declared.has(identName)) {
      const d = declared.get(identName);
      globals.set(exportName, { arity: d.arity, signature: `window.${exportName} = ${d.signature}` });
    }
  }
  return globals;
}

function extractFileGlobals(rel, text) {
  if (!text || !JS_OR_HTML_RE.test(rel) || /\.(?:prod|min)\.js$/i.test(rel)) return new Map();
  if (rel.toLowerCase().endsWith('.js')) return extractGlobalsFromScript(text);
  const merged = new Map();
  SCRIPT_BLOCK_RE.lastIndex = 0;
  let m;
  while ((m = SCRIPT_BLOCK_RE.exec(text)) !== null) {
    if (!m[1].trim()) continue;
    for (const [k, v] of extractGlobalsFromScript(m[1])) merged.set(k, v);
  }
  return merged;
}

function analyzeFileChange(rel, oldAbs, newAbs, acc, diffLineSet) {
  const oldBuf = oldAbs ? fs.readFileSync(oldAbs) : null;
  const newBuf = newAbs ? fs.readFileSync(newAbs) : null;
  if (oldBuf && newBuf && Buffer.compare(oldBuf, newBuf) === 0) return false;

  acc.files.push(rel);
  if (!oldBuf && newBuf) acc.addedFiles.push(rel);
  else if (oldBuf && !newBuf) acc.removedFiles.push(rel);
  else acc.modifiedFiles.push(rel);

  if (!TEXT_EXT_RE.test(rel)) {
    acc.nonWhitespaceChanged = true;
    return true;
  }

  const oldText = oldBuf ? oldBuf.toString('utf8').replace(/^\uFEFF/, '') : '';
  const newText = newBuf ? newBuf.toString('utf8').replace(/^\uFEFF/, '') : '';
  if (oldText.replace(/\s+/g, '') !== newText.replace(/\s+/g, '')) {
    acc.nonWhitespaceChanged = true;
  }
  if (diffLineSet) collectDiffLines(oldText, newText, diffLineSet);

  if (newBuf) {
    const addedLines = diffAddedLines(oldText, newText);
    const oldDomSet = collectDomQueries(oldText);
    const seenDom = new Set();

    for (const { line, text } of addedLines) {
      let matchedBodyZoom = false;
      for (const kw of ZOOM_KEYWORDS) {
        if (kw === 'style.zoom' && matchedBodyZoom) continue;
        if (text.includes(kw)) {
          if (kw === 'body.style.zoom') matchedBodyZoom = true;
          acc.zoomHits.push({ file: rel, line, keyword: kw, text: text.slice(0, 200) });
        }
      }

      DOM_QUERY_RE.lastIndex = 0;
      let dm;
      while ((dm = DOM_QUERY_RE.exec(text)) !== null) {
        if (dm[2] === '`' && dm[3].includes('${')) continue;
        const key = `${dm[1]}:${dm[3]}`;
        if (!oldDomSet.has(key) && !seenDom.has(key)) {
          seenDom.add(key);
          acc.addedDomQueries.push({ file: rel, method: dm[1], selector: dm[3], line });
        }
      }
    }
  }

  if (JS_OR_HTML_RE.test(rel)) {
    const oldGlobals = extractFileGlobals(rel, oldText);
    const newGlobals = extractFileGlobals(rel, newText);
    for (const [name, ng] of newGlobals) {
      const og = oldGlobals.get(name);
      if (!og) {
        acc.changedGlobals.push({
          file: rel, name, kind: 'added', oldArity: null, newArity: ng.arity, signature: ng.signature,
        });
      } else if (og.arity !== ng.arity) {
        acc.changedGlobals.push({
          file: rel, name, kind: 'arity_changed',
          oldArity: og.arity, newArity: ng.arity, oldSignature: og.signature, newSignature: ng.signature,
        });
      }
    }
    for (const [name, og] of oldGlobals) {
      if (!newGlobals.has(name)) {
        acc.changedGlobals.push({
          file: rel, name, kind: 'removed', oldArity: og.arity, newArity: null, signature: og.signature,
        });
      }
    }
  }
  return true;
}

function analyzeFileMapPair(oldMap, newMap, includeDiffLines = true) {
  const acc = { files: [], addedFiles: [], modifiedFiles: [], removedFiles: [], nonWhitespaceChanged: false, zoomHits: [], addedDomQueries: [], changedGlobals: [] };
  const diffLineSet = includeDiffLines ? new Set() : null;
  for (const rel of [...new Set([...oldMap.keys(), ...newMap.keys()])].sort(asciiSort)) {
    analyzeFileChange(rel, oldMap.get(rel) || null, newMap.get(rel) || null, acc, diffLineSet);
  }
  if (includeDiffLines) acc.diffLines = [...diffLineSet];
  return acc;
}

function diffWebui(oldDir, newDir, opts = {}) {
  if (!dirExists(oldDir)) {
    return {
      baselineMissing: true,
      root: { changed: false, nonWhitespaceChanged: false, files: [], addedFiles: [], modifiedFiles: [], removedFiles: [], diffLines: [], zoomHits: [], addedDomQueries: [], changedGlobals: [] },
      pages: { added: [], removed: [], changed: {} },
      assets: { added: [], removed: [] },
    };
  }

  const excludeSet = buildExcludeSet(opts.excludeIcons);
  const oldGrp = groupWebuiFiles(oldDir, excludeSet);
  const newGrp = groupWebuiFiles(newDir, excludeSet);

  const rootAcc = analyzeFileMapPair(oldGrp.root, newGrp.root, true);
  const root = { changed: rootAcc.files.length > 0, ...rootAcc };

  const pagesAdded = [];
  const pagesRemoved = [];
  const pagesChanged = {};
  const addedDetails = {};

  for (const pageDir of [...newGrp.pages.keys()].sort(asciiSort)) {
    if (!oldGrp.pages.has(pageDir)) {
      pagesAdded.push(pageDir);
      addedDetails[pageDir] = analyzeFileMapPair(new Map(), newGrp.pages.get(pageDir), false);
    } else {
      const acc = analyzeFileMapPair(oldGrp.pages.get(pageDir), newGrp.pages.get(pageDir), true);
      if (acc.files.length > 0) pagesChanged[pageDir] = acc;
    }
  }
  for (const pageDir of [...oldGrp.pages.keys()].sort(asciiSort)) {
    if (!newGrp.pages.has(pageDir)) pagesRemoved.push(pageDir);
  }

  const assetsAdded = [...newGrp.assets].filter((a) => !oldGrp.assets.has(a)).sort(asciiSort);
  const assetsRemoved = [...oldGrp.assets].filter((a) => !newGrp.assets.has(a)).sort(asciiSort);

  const pages = { added: pagesAdded, removed: pagesRemoved, changed: pagesChanged };
  if (pagesAdded.length) pages.addedDetails = addedDetails;

  return {
    baselineMissing: false,
    root,
    pages,
    assets: { added: assetsAdded, removed: assetsRemoved },
  };
}

function appendAnalysisMd(lines, title, info) {
  lines.push(`### ${title} (nonWhitespaceChanged=${info.nonWhitespaceChanged})`);
  if (info.files.length) lines.push(`- files: ${info.files.join(', ')}`);
  if (info.zoomHits.length) {
    lines.push(`- zoomHits (${info.zoomHits.length}):`);
    for (const h of info.zoomHits.slice(0, 30)) lines.push(`  - \`${h.file}:${h.line}\` [${h.keyword}] \`${h.text}\``);
  }
  if (info.addedDomQueries.length) {
    lines.push(`- addedDomQueries (${info.addedDomQueries.length}):`);
    for (const q of info.addedDomQueries.slice(0, 30)) lines.push(`  - \`${q.file}:${q.line}\` ${q.method}(\`${q.selector}\`)`);
  }
  if (info.changedGlobals.length) {
    lines.push(`- changedGlobals (${info.changedGlobals.length}):`);
    for (const g of info.changedGlobals.slice(0, 30)) lines.push(`  - \`${g.file}\` ${g.kind} \`${g.name}\` (${g.oldArity ?? '-'} -> ${g.newArity ?? '-'})`);
  }
}

function formatMarkdown(diff) {
  const lines = ['# WebUI Diff Report', ''];
  if (diff.baselineMissing) {
    lines.push('> 基线缺失（`baselineMissing: true`）：首次采集或旧目录不存在，跳过变更对比。');
    return lines.join('\n') + '\n';
  }
  lines.push(`- Root changed: ${diff.root.changed} (nonWhitespace=${diff.root.nonWhitespaceChanged}, files=${diff.root.files.length})`);
  lines.push(`- Pages: +${diff.pages.added.length} / -${diff.pages.removed.length} / ~${Object.keys(diff.pages.changed).length}`);
  lines.push(`- Assets: +${diff.assets.added.length} / -${diff.assets.removed.length}`);

  if (diff.root.changed) {
    lines.push('', '## Root');
    appendAnalysisMd(lines, 'Root', diff.root);
  }
  if (diff.pages.added.length || diff.pages.removed.length || Object.keys(diff.pages.changed).length) {
    lines.push('', '## UI Pages');
    if (diff.pages.added.length) lines.push(`- Added: ${diff.pages.added.join(', ')}`);
    if (diff.pages.removed.length) lines.push(`- Removed: ${diff.pages.removed.join(', ')}`);
    for (const [pageDir, info] of Object.entries(diff.pages.changed)) {
      lines.push('');
      appendAnalysisMd(lines, `UI/${pageDir}`, info);
    }
    if (diff.pages.addedDetails) {
      for (const [pageDir, info] of Object.entries(diff.pages.addedDetails)) {
        if (info.zoomHits.length || info.addedDomQueries.length || info.changedGlobals.length) {
          lines.push('');
          appendAnalysisMd(lines, `UI/${pageDir} (added)`, info);
        }
      }
    }
  }
  if (diff.assets.added.length || diff.assets.removed.length) {
    lines.push('', '## Assets');
    for (const a of diff.assets.added.slice(0, 50)) lines.push(`- + ${a}`);
    for (const r of diff.assets.removed.slice(0, 50)) lines.push(`- - ${r}`);
  }
  return lines.join('\n') + '\n';
}

function loadExcludeIconsFile(filePath) {
  const data = readJson(filePath);
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.icons)) return data.icons;
  if (Array.isArray(data?.embeddedResourcePngs)) return data.embeddedResourcePngs;
  return [];
}

function parseCliArgs(argv) {
  const positional = [];
  let jsonOut = null;
  let mdOut = null;
  let excludeIconsPath = null;
  const nextVal = (flag, idx) => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('--')) { console.error(`missing value for ${flag}`); process.exit(2); }
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { jsonOut = nextVal(a, i++); continue; }
    if (a === '--md') { mdOut = nextVal(a, i++); continue; }
    if (a === '--exclude-icons') { excludeIconsPath = nextVal(a, i++); continue; }
    if (!a.startsWith('--')) positional.push(a);
  }
  return { oldDir: positional[0], newDir: positional[1], jsonOut, mdOut, excludeIconsPath };
}

module.exports = { diffWebui, formatMarkdown };

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.oldDir === undefined || !opts.newDir || !dirExists(opts.newDir)) {
    console.error('usage: node webuidiff.js <oldWebuiDir> <newWebuiDir> --json <outJson> --md <outMd> [--exclude-icons <jsonPath>]');
    process.exit(2);
  }
  const excludeIcons = opts.excludeIconsPath && fs.existsSync(opts.excludeIconsPath)
    ? loadExcludeIconsFile(opts.excludeIconsPath)
    : [];
  const diff = diffWebui(opts.oldDir, opts.newDir, { excludeIcons });
  if (opts.jsonOut) writeJson(opts.jsonOut, diff);
  const md = formatMarkdown(diff);
  if (opts.mdOut) writeUtf8(opts.mdOut, md);
  else process.stdout.write(md);
}
