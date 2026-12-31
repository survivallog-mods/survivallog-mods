// dumpdiff.js — gamekb 工具：按全限定类型名分块对比两份 Il2CppDumper dump.cs
// 用法: node dumpdiff.js <old_dump.cs> <new_dump.cs> [focus...] [--moddeps <path>] [--json <path>] [--md <path>]
// 导出: parseDump(path), cleanLine(line), diffDumps(oldTypes, newTypes, focusList)
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DECL_RE = /^(?:(?:public|private|internal|protected|static|sealed|abstract|readonly|ref|unsafe|partial)\s+)*(class|struct|interface|enum)\s+(.+?)(?=\s*(?::|\/\/|\{|$)|\s+where\b)/;
const IMG_RE = /^\/\/ Image (\d+): (.+?) - (\d+)$/;
const SM_KEY_RE = /^(.+)\.(<[^>]+>d__\d+(?:`\d+)?)$/;
const COMPILER_NOISE_LINE_RE = /(?:<[^>]*>(?:g|b)__|<>c__DisplayClass)/;
const STATE_MACHINE_LINE_RE = /<[^>]+>d__\d+/;
const INT_CONST_TYPES = new Set(['int', 'long', 'uint', 'ulong', 'short', 'ushort', 'byte', 'sbyte']);

function cleanLine(line) {
  let l = String(line).replace(/\r$/, '');
  if (/^\s*(?:\/\/\s*RVA:|\|-RVA:)\s*(?:0x[0-9A-Fa-f]+|-1)\b/i.test(l)) return '';
  l = l.replace(/\s*\/\/\s*TypeDefIndex:\s*\d+\s*$/i, '');
  l = l.replace(/\s*\/\/\s*Slot:\s*\d+\s*$/i, '');
  l = l.replace(/\s*\/\/\s*0x[0-9A-Fa-f]+\s*$/i, '');
  return l;
}

function normalizeGenericDeclName(rawName) {
  if (!rawName.endsWith('>')) return rawName;
  let depth = 0;
  let openIdx = -1;
  for (let i = rawName.length - 1; i >= 0; i--) {
    const ch = rawName[i];
    if (ch === '>') depth++;
    else if (ch === '<') {
      depth--;
      if (depth === 0) { openIdx = i; break; }
    }
  }
  if (openIdx <= 0 || rawName[openIdx - 1] === '.') return rawName;
  const inner = rawName.slice(openIdx + 1, -1);
  if (!inner.trim()) return rawName;
  let d = 0;
  let commas = 0;
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === '<') d++;
    else if (inner[i] === '>') d--;
    else if (inner[i] === ',' && d === 0) commas++;
  }
  return `${rawName.slice(0, openIdx)}\`${commas + 1}`;
}

function findImageForTd(images, td) {
  if (!images.length || td == null) return null;
  let lo = 0;
  let hi = images.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (images[mid].startTd <= td) { ans = mid; lo = mid + 1; }
    else hi = mid - 1;
  }
  return images[ans].name;
}

function parseDump(filePath) {
  const text = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  const lines = text.split('\n');
  const types = new Map();
  const images = [];
  let ns = '';
  let cur = null;
  let bufPre = [];

  for (const raw of lines) {
    const rawTrimmed = raw.replace(/\r$/, '');
    const mImg = rawTrimmed.match(IMG_RE);
    if (mImg) {
      images.push({ name: mImg[2], startTd: Number(mImg[3]) });
      cur = null;
      bufPre = [];
      continue;
    }
    if (/^\/\/ Typedef created by generator/.test(rawTrimmed)) {
      cur = null;
      bufPre = [];
      continue;
    }

    const l = cleanLine(rawTrimmed);
    const mNs = rawTrimmed.match(/^\/\/ Namespace:\s*(.*)/);
    if (mNs) {
      ns = mNs[1].trim();
      cur = null;
      bufPre = [l];
      continue;
    }

    if (l && /^\S/.test(l) && !l.includes(' end of ')) {
      const mDecl = l.match(DECL_RE);
      if (mDecl) {
        const kind = mDecl[1];
        const normName = normalizeGenericDeclName(mDecl[2].trim());
        const mTd = rawTrimmed.match(/\s*\/\/\s*TypeDefIndex:\s*(\d+)\s*$/i);
        const image = mTd ? findImageForTd(images, Number(mTd[1])) : null;
        const baseKey = (ns ? ns + '.' : '') + normName;

        let key = baseKey;
        if (types.has(key)) {
          const existing = types.get(key);
          if (image && existing.image && existing.image !== image && !types.has(`${baseKey}@${image}`)) {
            key = `${baseKey}@${image}`;
          } else {
            let i = 2;
            while (types.has(`${baseKey}#${i}`)) i++;
            key = `${baseKey}#${i}`;
          }
        }

        cur = { key, decl: l, body: [...bufPre, l], ns, kind, image };
        types.set(key, cur);
        bufPre = [];
        continue;
      }
    }

    if (cur) {
      if (l.trim()) cur.body.push(l);
      if (l === '}' || l === '{}') cur = null;
    } else if (l.trim().startsWith('[')) {
      bufPre.push(l);
    }
  }
  return types;
}

function gameFirst(k) {
  return /^(GameCore|HotUpdate)\./.test(k) ? 0 : 1;
}

function sortKeys(a, b) {
  return gameFirst(a) - gameFirst(b) || a.localeCompare(b);
}

function filterMemberBody(body) {
  const out = [];
  for (const raw of body) {
    const l = raw.trim();
    if (!l) continue;
    if (!STATE_MACHINE_LINE_RE.test(l) && COMPILER_NOISE_LINE_RE.test(l)) {
      if (out.length && out[out.length - 1] === '[CompilerGenerated]') out.pop();
      continue;
    }
    out.push(l);
  }
  return out;
}

function diffBodyLines(oldBody, newBody) {
  const oSet = new Map();
  for (const l of filterMemberBody(oldBody)) {
    oSet.set(l, (oSet.get(l) || 0) + 1);
  }
  const nSet = new Map();
  for (const l of filterMemberBody(newBody)) {
    nSet.set(l, (nSet.get(l) || 0) + 1);
  }
  const addedLines = [];
  const removedLines = [];
  for (const [l, c] of nSet) {
    const d = c - (oSet.get(l) || 0);
    for (let i = 0; i < d; i++) addedLines.push(l);
  }
  for (const [l, c] of oSet) {
    const d = c - (nSet.get(l) || 0);
    for (let i = 0; i < d; i++) removedLines.push(l);
  }
  return { addedLines, removedLines };
}

function parseConstValue(typeToken, rawVal) {
  const v = rawVal.trim();
  if (typeToken === 'string') {
    if (v === 'null') return null;
    if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
      try { return JSON.parse(v); } catch { return v.slice(1, -1); }
    }
    return v;
  }
  const cleaned = v.replace(/[uUlL]+$/, '');
  if (/^-?0x[0-9a-fA-F]+$/.test(cleaned)) {
    const num = parseInt(cleaned, 16);
    if (Number.isSafeInteger(num)) return num;
  } else if (/^-?\d+$/.test(cleaned)) {
    const num = Number(cleaned);
    if (Number.isSafeInteger(num)) return num;
  }
  return v;
}

function extractConstMembers(entry) {
  const members = new Map();
  const isEnum = entry.kind === 'enum' || /\benum\s+/.test(entry.decl);
  const isStaticClass = /\bstatic\s+class\s+/.test(entry.decl);
  if (!isEnum && !isStaticClass) return members;

  for (const raw of entry.body) {
    const l = raw.trim();
    const mConst = l.match(/^public\s+const\s+(.+?)\s+([A-Za-z_]\w*)\s*=\s*(.+);$/);
    if (mConst) {
      const [, typeTok, name, valRaw] = mConst;
      if (isEnum || INT_CONST_TYPES.has(typeTok) || typeTok === 'string') {
        members.set(name, parseConstValue(typeTok, valRaw));
      }
      continue;
    }
    if (isEnum) {
      const mBare = l.match(/^([A-Za-z_]\w*)\s*=\s*(-?(?:0x[0-9a-fA-F]+|\d+))\s*,?$/);
      if (mBare) members.set(mBare[1], parseConstValue('int', mBare[2]));
    }
  }
  return members;
}

function diffEnumMembers(oldEntry, newEntry) {
  const oldM = extractConstMembers(oldEntry);
  const newM = extractConstMembers(newEntry);
  const added = [];
  const removed = [];
  const valueChanged = [];
  for (const [name, value] of newM) {
    if (!oldM.has(name)) added.push({ name, value });
    else if (oldM.get(name) !== value) valueChanged.push({ name, oldValue: oldM.get(name), newValue: value });
  }
  for (const [name, value] of oldM) {
    if (!newM.has(name)) removed.push({ name, value });
  }
  return { added, removed, valueChanged };
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function resolveStateMachineOuter(smKey, outerPrefix, commonKeys, shortIndex, newTypes) {
  const cands = shortIndex.get(outerPrefix);
  if (!cands || !cands.length) return commonKeys.has(outerPrefix) ? outerPrefix : null;
  if (cands.length === 1) return cands[0];

  let pool = [...cands];
  const smImg = newTypes.get(smKey)?.image;
  if (smImg) {
    const imgHits = pool.filter((k) => newTypes.get(k)?.image === smImg);
    if (imgHits.length > 0) {
      pool = imgHits;
      if (pool.length === 1) return pool[0];
    }
  }

  const smRaw = smKey.replace(/@[^@]+$/, '');
  const arityMatch = smRaw.match(/(`\d+)$/);
  const smNoArity = arityMatch ? smRaw.slice(0, -arityMatch[1].length) : smRaw;
  const refRe = arityMatch
    ? new RegExp(escapeRegExp(smNoArity) + '<')
    : new RegExp(escapeRegExp(smNoArity) + '(?![\\w`<])');
  const refHits = pool.filter((k) => newTypes.get(k).body.some((l) => refRe.test(l)));
  if (refHits.length > 0) {
    pool = refHits;
    if (pool.length === 1) return pool[0];
  }

  if (arityMatch) {
    const arityHits = pool.filter((k) => k.replace(/@[^@]+$/, '').endsWith(arityMatch[1]));
    if (arityHits.length > 0) {
      pool = arityHits;
      if (pool.length === 1) return pool[0];
    }
  }

  return pool.sort(sortKeys)[0];
}

function diffDumps(oldTypes, newTypes, focusList = []) {
  const added = [];
  const removed = [];
  const commonKeys = new Set();
  const shortIndex = new Map();
  const changedMap = new Map();

  for (const k of newTypes.keys()) if (!oldTypes.has(k)) added.push(k);
  for (const k of oldTypes.keys()) {
    if (!newTypes.has(k)) { removed.push(k); continue; }
    commonKeys.add(k);
    const bare = k.replace(/@[^@]+$/, '');
    const addShort = (s) => {
      if (!s) return;
      if (!shortIndex.has(s)) shortIndex.set(s, []);
      const arr = shortIndex.get(s);
      if (!arr.includes(k)) arr.push(k);
    };
    addShort(bare);
    const bareNoArity = bare.replace(/`\d+$/, '');
    if (bareNoArity !== bare) addShort(bareNoArity);
    const shortName = bare.slice(bare.lastIndexOf('.') + 1);
    addShort(shortName);
    const shortNoArity = shortName.replace(/`\d+$/, '');
    if (shortNoArity !== shortName) addShort(shortNoArity);
  }

  for (const k of commonKeys) {
    const oldEntry = oldTypes.get(k);
    const newEntry = newTypes.get(k);
    const { addedLines, removedLines } = diffBodyLines(oldEntry.body, newEntry.body);
    if (!addedLines.length && !removedLines.length) continue;
    changedMap.set(k, {
      addedLines,
      removedLines,
      enumChanges: diffEnumMembers(oldEntry, newEntry),
      newStateMachines: [],
    });
  }

  for (const smKey of added) {
    const bare = smKey.replace(/@[^@]+$/, '');
    const m = bare.match(SM_KEY_RE);
    if (!m) continue;
    const outerKey = resolveStateMachineOuter(smKey, m[1], commonKeys, shortIndex, newTypes);
    if (!outerKey) continue;
    if (!changedMap.has(outerKey)) {
      changedMap.set(outerKey, {
        addedLines: [],
        removedLines: [],
        enumChanges: { added: [], removed: [], valueChanged: [] },
        newStateMachines: [],
      });
    }
    const smList = changedMap.get(outerKey).newStateMachines;
    if (!smList.includes(m[2])) smList.push(m[2]);
  }

  added.sort(sortKeys);
  removed.sort(sortKeys);
  const changed = {};
  for (const k of [...changedMap.keys()].sort(sortKeys)) {
    const entry = changedMap.get(k);
    entry.newStateMachines.sort();
    changed[k] = entry;
  }

  const result = { oldCount: oldTypes.size, newCount: newTypes.size, added, removed, changed };
  if (Array.isArray(focusList) && focusList.length) {
    result.focus = focusList.map((sub) => {
      const matches = [];
      for (const [k, oldEntry] of oldTypes) {
        if (!k.includes(sub)) continue;
        const newEntry = newTypes.get(k);
        if (!newEntry) {
          matches.push({ key: k, status: 'REMOVED', addedLines: [], removedLines: [] });
          continue;
        }
        const { addedLines, removedLines } = diffBodyLines(oldEntry.body, newEntry.body);
        const sm = changed[k]?.newStateMachines || [];
        const isChanged = addedLines.length > 0 || removedLines.length > 0 || sm.length > 0;
        matches.push({ key: k, status: isChanged ? 'CHANGED' : 'IDENTICAL', addedLines, removedLines });
      }
      return { query: sub, matches };
    });
  }
  return result;
}

function formatMarkdown(diff) {
  const out = [];
  const changedKeys = Object.keys(diff.changed);
  out.push(`OLD types=${diff.oldCount}  NEW types=${diff.newCount}`);
  out.push(`ADDED=${diff.added.length}  REMOVED=${diff.removed.length}  CHANGED=${changedKeys.length}`);

  const dumpSection = (title, arr) => {
    out.push(`\n==== ${title} (${arr.length}) ====`);
    for (const k of arr) out.push('  ' + k);
  };
  dumpSection('ADDED (game-side first)', diff.added);
  dumpSection('REMOVED', diff.removed);

  out.push(`\n==== CHANGED detail (${changedKeys.length}, first 400) ====`);
  let shown = 0;
  for (const k of changedKeys) {
    if (shown++ >= 400) { out.push('  ... (truncated)'); break; }
    const d = diff.changed[k];
    out.push(`\n-- ${k}`);
    if (d.newStateMachines.length) out.push(`  [newStateMachines] ${d.newStateMachines.join(', ')}`);
    const ec = d.enumChanges;
    if (ec.added.length) out.push(`  [enum+] ${ec.added.map((x) => `${x.name}=${x.value}`).join(', ')}`);
    if (ec.removed.length) out.push(`  [enum-] ${ec.removed.map((x) => `${x.name}=${x.value}`).join(', ')}`);
    if (ec.valueChanged.length) {
      out.push(`  [enum~] ${ec.valueChanged.map((x) => `${x.name}:${x.oldValue}->${x.newValue}`).join(', ')}`);
    }
    for (const l of d.removedLines) out.push('  - ' + l);
    for (const l of d.addedLines) out.push('  + ' + l);
  }

  if (diff.focus && diff.focus.length) {
    out.push('\n==== FOCUS ====');
    for (const item of diff.focus) {
      if (!item.matches.length) {
        out.push(`\n## (no old type matches "${item.query}")`);
        continue;
      }
      for (const m of item.matches) {
        if (m.status === 'REMOVED') { out.push(`\n## ${m.key}: REMOVED !!!`); continue; }
        out.push(`\n## ${m.key}: ${m.status}`);
        for (const l of m.removedLines) out.push('  - ' + l);
        for (const l of m.addedLines) out.push('  + ' + l);
      }
    }
  }
  return out.join('\n') + '\n';
}

function writeUtf8File(filePath, content) {
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, content, 'utf8');
}

function parseCliArgs(argv) {
  const positional = [];
  let moddepsPath = null;
  let jsonOut = null;
  let mdOut = null;
  const nextVal = (flag, idx) => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('--')) {
      console.error(`missing value for ${flag}`);
      process.exit(2);
    }
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--moddeps') { moddepsPath = nextVal(a, i++); continue; }
    if (a === '--json') { jsonOut = nextVal(a, i++); continue; }
    if (a === '--md') { mdOut = nextVal(a, i++); continue; }
    if (!a.startsWith('--')) positional.push(a);
  }
  return { oldPath: positional[0], newPath: positional[1], focus: positional.slice(2), moddepsPath, jsonOut, mdOut };
}

function loadModdepsFocus(moddepsPath) {
  const md = JSON.parse(fs.readFileSync(moddepsPath, 'utf8'));
  const set = new Set();
  for (const mod of Object.values(md)) {
    for (const h of mod.harmony || []) set.add(h.type.split('.').pop());
    for (const c of mod.configFields || []) set.add(c.rowType.split('.').pop());
  }
  return [...set];
}

module.exports = { parseDump, cleanLine, diffDumps, formatMarkdown };

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (!opts.oldPath || !opts.newPath) {
    console.error('usage: node dumpdiff.js <old> <new> [focus...] [--moddeps <path>] [--json <path>] [--md <path>]');
    process.exit(2);
  }
  const focusList = opts.moddepsPath ? [...opts.focus, ...loadModdepsFocus(opts.moddepsPath)] : opts.focus;
  const diff = diffDumps(parseDump(opts.oldPath), parseDump(opts.newPath), focusList);

  if (opts.jsonOut) {
    const jsonPayload = {
      oldCount: diff.oldCount,
      newCount: diff.newCount,
      added: diff.added,
      removed: diff.removed,
      changed: diff.changed,
    };
    writeUtf8File(opts.jsonOut, JSON.stringify(jsonPayload, null, 2) + '\n');
  }

  const md = formatMarkdown(diff);
  if (opts.mdOut) writeUtf8File(opts.mdOut, md);
  else process.stdout.write(md);
}
