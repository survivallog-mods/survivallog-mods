// workshopdiff.js — gamekb 工具：对比两版官方 Mods/_Guide（schema / ChangeLog / Lua API / Official* 数据）
// CLI: node workshopdiff.js <oldGuideDir> <newGuideDir> --json <outJson> --md <outMd>
// Export: diffWorkshop(oldDir, newDir), formatMarkdown(diff)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writeUtf8, writeJson, readJson, asciiSort, dirExists } = require('./lib/fs_helpers.js');

const CONSTRAINT_KEYS = ['minimum', 'maximum', 'maxItems', 'enum'];
const SUBSCHEMA_KEYS = ['items', 'additionalProperties', 'propertyNames', 'if', 'then', 'else', 'not'];

function safeReadJson(p) {
  if (!fs.existsSync(p)) return null;
  return readJson(p);
}

function safeReadText(p) {
  if (!fs.existsSync(p)) return '';
  return fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, '');
}

// ---- 1. ChangeLog_zh.md 解析与分类 ----

function classifyChangelog(title) {
  const mExplicit = title.match(/^(移除|收紧|新占用|行为变化|格式)[：:\s]/);
  if (mExplicit) return mExplicit[1];
  if (/新占用/.test(title)) return '新占用';
  if (/移除|废弃|不再提供|不再支持/.test(title)) return '移除';
  if (/收紧/.test(title)) return '收紧';
  if (/行为变化/.test(title)) return '行为变化';
  if (/格式|format|脚本接口级别|新写法|\bapi\b/i.test(title)) return '格式';
  return '其他';
}

function parseChangelogEntries(text) {
  const entries = [];
  let section = '';
  let cur = null;

  const flush = () => {
    if (!cur) return;
    cur.text = cur.lines.join('\n').trim();
    entries.push({ section: cur.section, category: cur.category, title: cur.title, text: cur.text });
    cur = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    const mSec = line.match(/^##\s+(.+)$/);
    if (mSec) {
      flush();
      section = mSec[1].trim();
      continue;
    }
    if (!section) continue;

    if (/^- /.test(line)) {
      flush();
      const mBold = line.match(/^- \*\*(.+?)\*\*/);
      const title = mBold ? mBold[1].trim() : line.slice(2).trim();
      cur = { section, title, category: classifyChangelog(title), lines: [line] };
    } else if (cur && (/^\s+/.test(line) && line.trim().length > 0)) {
      cur.lines.push(line);
    } else if (line.trim() === '') {
      flush();
    }
  }
  flush();
  return entries;
}

function diffChangelog(oldText, newText) {
  const oldCounts = new Map();
  for (const e of parseChangelogEntries(oldText)) {
    oldCounts.set(e.text, (oldCounts.get(e.text) || 0) + 1);
  }
  const added = [];
  for (const e of parseChangelogEntries(newText)) {
    const prev = oldCounts.get(e.text) || 0;
    if (prev > 0) oldCounts.set(e.text, prev - 1);
    else added.push(e);
  }
  return added;
}

// ---- 2. JSON Schema 对比 ----

function diffSchemaNode(oldNode, newNode, prefix, out) {
  if (!oldNode || !newNode || typeof oldNode !== 'object' || typeof newNode !== 'object') return;

  for (const kw of CONSTRAINT_KEYS) {
    const hasOld = Object.prototype.hasOwnProperty.call(oldNode, kw);
    const hasNew = Object.prototype.hasOwnProperty.call(newNode, kw);
    if (!hasOld && !hasNew) continue;
    const ov = oldNode[kw];
    const nv = newNode[kw];
    if (JSON.stringify(ov) !== JSON.stringify(nv)) {
      out.constraintsChanged.push({ path: prefix || '$', keyword: kw, oldVal: ov, newVal: nv });
    }
  }

  for (const container of ['properties', 'definitions']) {
    const oldMap = oldNode[container];
    const newMap = newNode[container];
    if (!oldMap && !newMap) continue;
    const oldKeys = oldMap && typeof oldMap === 'object' ? Object.keys(oldMap) : [];
    const newKeys = newMap && typeof newMap === 'object' ? Object.keys(newMap) : [];
    const oldSet = new Set(oldKeys);
    const newSet = new Set(newKeys);
    const base = prefix ? `${prefix}.${container}` : container;

    for (const k of newKeys.sort(asciiSort)) {
      const childPath = `${base}.${k}`;
      if (!oldSet.has(k)) out.added.push(childPath);
      else diffSchemaNode(oldMap[k], newMap[k], childPath, out);
    }
    for (const k of oldKeys.sort(asciiSort)) {
      if (!newSet.has(k)) out.removed.push(`${base}.${k}`);
    }
  }

  for (const sub of SUBSCHEMA_KEYS) {
    const ov = oldNode[sub], nv = newNode[sub];
    if (ov && nv && typeof ov === 'object' && typeof nv === 'object' && !Array.isArray(ov) && !Array.isArray(nv)) {
      diffSchemaNode(ov, nv, prefix ? `${prefix}.${sub}` : sub, out);
    }
  }
  for (const comb of ['anyOf', 'oneOf', 'allOf']) {
    if (Array.isArray(oldNode[comb]) && Array.isArray(newNode[comb])) {
      const n = Math.min(oldNode[comb].length, newNode[comb].length);
      for (let i = 0; i < n; i++) {
        diffSchemaNode(oldNode[comb][i], newNode[comb][i], `${prefix ? `${prefix}.` : ''}${comb}[${i}]`, out);
      }
    }
  }
}

function diffSchemaFile(oldSchema, newSchema) {
  const out = { added: [], removed: [], constraintsChanged: [] };
  if (oldSchema && newSchema) diffSchemaNode(oldSchema, newSchema, '', out);
  out.added.sort(asciiSort);
  out.removed.sort(asciiSort);
  out.constraintsChanged.sort((a, b) => asciiSort(`${a.path}:${a.keyword}`, `${b.path}:${b.keyword}`));
  return out;
}

// ---- 3. LuaLS API (types/zh/slgame_mod_api.lua) 解析与对比 ----

function extractLuaTypeToken(str) {
  const s = str.trim();
  let depth = 0;
  let quote = null;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === '(' || ch === '{' || ch === '[') depth++;
    else if (ch === ')' || ch === '}' || ch === ']') { if (depth > 0) depth--; }
    else if (/\s/.test(ch) && depth === 0) return s.slice(0, i);
  }
  return s;
}

function parseLuaApi(text) {
  const symbols = new Map();
  if (!text) return symbols;
  const lines = text.split(/\r?\n/);

  // 预采集全部 SL.Event.* 类的字段，供世界事件与回调签名使用
  const eventClasses = new Map();
  for (let i = 0; i < lines.length; i++) {
    const mc = lines[i].match(/^---@class\s+SL\.Event\.(\S+)/);
    if (!mc) continue;
    const fields = [];
    for (let j = i + 1; j < lines.length && lines[j].startsWith('---@field'); j++) {
      const mf = lines[j].match(/^---@field\s+(\S+)\s+(.+)$/);
      if (mf) fields.push(`${mf[1]}:${extractLuaTypeToken(mf[2])}`);
    }
    fields.sort(asciiSort);
    eventClasses.set(mc[1], fields.join(', '));
  }

  // 1) 世界事件 SL.WorldEventName
  for (const l of lines) {
    if (!l.startsWith('---@alias SL.WorldEventName ')) continue;
    for (const m of l.matchAll(/"([^"]+)"/g)) {
      const evName = m[1];
      const fieldsSig = eventClasses.get(evName) || '';
      symbols.set(`event:${evName}`, { kind: 'worldEvent', name: `event:${evName}`, signature: `{${fieldsSig}}` });
    }
  }

  // 2) 条目回调 SL.Event.<scope>.<on_*|before_*>
  for (const [clsName, fieldsSig] of eventClasses) {
    if (/^[A-Za-z_]\w*\.(?:on_|before_)[A-Za-z_]\w*$/.test(clsName)) {
      symbols.set(`callback:${clsName}`, {
        kind: 'callback',
        name: `callback:${clsName}`,
        signature: `{${fieldsSig}}`,
      });
    }
  }

  // 3) 官方模块函数 function module.fn(...) 或直接声明的 on_* 函数
  for (let i = 0; i < lines.length; i++) {
    const mFn = lines[i].match(/^function\s+([A-Za-z_][\w.]*)\s*\(([^)]*)\)/);
    if (!mFn) continue;
    const name = mFn[1];
    const args = mFn[2].trim();
    const params = [];
    for (let j = i - 1; j >= 0 && lines[j].startsWith('---'); j--) {
      const mp = lines[j].match(/^---@param\s+(\S+)\s+(.+)$/);
      if (mp) params.unshift(`${mp[1]}:${extractLuaTypeToken(mp[2])}`);
    }
    const kind = name.startsWith('on_') ? 'callback' : 'function';
    const key = kind === 'callback' ? `callback:${name}` : name;
    const sig = params.length ? `(${params.join(', ')})` : `(${args})`;
    symbols.set(key, { kind, name: key, signature: sig });
  }
  return symbols;
}

function diffLuaApi(oldText, newText) {
  const oldSym = parseLuaApi(oldText);
  const newSym = parseLuaApi(newText);
  const added = [];
  const removed = [];
  const changed = [];

  for (const [key, n] of newSym) {
    const o = oldSym.get(key);
    if (!o) added.push({ kind: n.kind, name: n.name, signature: n.signature });
    else if (o.signature !== n.signature) {
      changed.push({ kind: n.kind, name: n.name, oldSignature: o.signature, newSignature: n.signature });
    }
  }
  for (const [key, o] of oldSym) {
    if (!newSym.has(key)) removed.push({ kind: o.kind, name: o.name, signature: o.signature });
  }

  const byName = (a, b) => asciiSort(a.name, b.name);
  added.sort(byName);
  removed.sort(byName);
  changed.sort(byName);
  return { added, removed, changed };
}

// ---- 4. OfficialItems / OfficialRecipes / OfficialCooking 对比 ----

function extractItemIds(itemsJson) {
  const set = new Set();
  for (const it of itemsJson?.items || []) {
    if (it && it.id != null) set.add(it.id);
  }
  return set;
}

function normalizeComboKey(matList) {
  if (!Array.isArray(matList) || matList.length === 0) return null;
  const counts = new Map();
  for (const m of matList) {
    if (!m || m.id == null) continue;
    const id = m.id;
    const c = Number(m.count ?? 1);
    counts.set(id, (counts.get(id) || 0) + c);
  }
  if (counts.size === 0) return null;
  return [...counts.entries()]
    .sort((a, b) => (typeof a[0] === 'number' && typeof b[0] === 'number' ? a[0] - b[0] : asciiSort(String(a[0]), String(b[0]))))
    .map(([id, c]) => `${id}:${c}`)
    .join(',');
}

function extractComboSet(json, field) {
  const set = new Set();
  // 保留 disabled: true 停用配方（官方依然占用其材料组合）
  for (const r of json?.recipes || []) {
    if (!r) continue;
    const list = r[field] ?? r.materials ?? r.ingredients;
    const key = normalizeComboKey(list);
    if (key) set.add(key);
  }
  return set;
}

function diffOfficialData(oldDir, newDir) {
  const oldItems = extractItemIds(safeReadJson(path.join(oldDir, 'data', 'OfficialItems.json')));
  const newItems = extractItemIds(safeReadJson(path.join(newDir, 'data', 'OfficialItems.json')));

  const numSort = (a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : asciiSort(String(a), String(b)));
  const addedItems = [...newItems].filter((id) => !oldItems.has(id)).sort(numSort);
  const removedItems = [...oldItems].filter((id) => !newItems.has(id)).sort(numSort);

  const oldRecipes = extractComboSet(safeReadJson(path.join(oldDir, 'data', 'OfficialRecipes.json')), 'materials');
  const newRecipes = extractComboSet(safeReadJson(path.join(newDir, 'data', 'OfficialRecipes.json')), 'materials');
  const recipeCombosAdded = [...newRecipes].filter((k) => !oldRecipes.has(k)).sort(asciiSort);
  const recipeCombosRemoved = [...oldRecipes].filter((k) => !newRecipes.has(k)).sort(asciiSort);

  const oldCooking = extractComboSet(safeReadJson(path.join(oldDir, 'data', 'OfficialCooking.json')), 'ingredients');
  const newCooking = extractComboSet(safeReadJson(path.join(newDir, 'data', 'OfficialCooking.json')), 'ingredients');
  const cookingCombosAdded = [...newCooking].filter((k) => !oldCooking.has(k)).sort(asciiSort);
  const cookingCombosRemoved = [...oldCooking].filter((k) => !newCooking.has(k)).sort(asciiSort);

  return {
    addedItems,
    removedItems,
    recipeCombosAdded,
    recipeCombosRemoved,
    cookingCombosAdded,
    cookingCombosRemoved,
  };
}

function diffWorkshop(oldDir, newDir) {
  const newModSchema = safeReadJson(path.join(newDir, 'schema', 'mod.schema.json'));
  const formatMax = newModSchema?.properties?.format?.maximum ?? null;
  const apiMax = newModSchema?.properties?.api?.maximum ?? null;

  if (!dirExists(oldDir)) {
    return {
      baselineMissing: true,
      formatMax,
      apiMax,
      changelogAdded: [],
      schemaChanges: {
        mod: { added: [], removed: [], constraintsChanged: [] },
        content: { added: [], removed: [], constraintsChanged: [] },
      },
      luaApiChanges: { added: [], removed: [], changed: [] },
      officialDataChanges: {
        addedItems: [],
        removedItems: [],
        recipeCombosAdded: [],
        recipeCombosRemoved: [],
        cookingCombosAdded: [],
        cookingCombosRemoved: [],
      },
    };
  }

  const oldModSchema = safeReadJson(path.join(oldDir, 'schema', 'mod.schema.json'));
  const oldContentSchema = safeReadJson(path.join(oldDir, 'schema', 'content.schema.json'));
  const newContentSchema = safeReadJson(path.join(newDir, 'schema', 'content.schema.json'));

  const changelogAdded = diffChangelog(
    safeReadText(path.join(oldDir, 'ChangeLog_zh.md')),
    safeReadText(path.join(newDir, 'ChangeLog_zh.md'))
  );

  const schemaChanges = {
    mod: diffSchemaFile(oldModSchema, newModSchema),
    content: diffSchemaFile(oldContentSchema, newContentSchema),
  };

  const luaApiChanges = diffLuaApi(
    safeReadText(path.join(oldDir, 'types', 'zh', 'slgame_mod_api.lua')),
    safeReadText(path.join(newDir, 'types', 'zh', 'slgame_mod_api.lua'))
  );

  const officialDataChanges = diffOfficialData(oldDir, newDir);

  return {
    baselineMissing: false,
    formatMax,
    apiMax,
    changelogAdded,
    schemaChanges,
    luaApiChanges,
    officialDataChanges,
  };
}

function formatMarkdown(diff) {
  const lines = ['# Workshop Guide Diff Report', ''];
  lines.push(`- formatMax: ${diff.formatMax ?? 'null'}`);
  lines.push(`- apiMax: ${diff.apiMax ?? 'null'}`);

  if (diff.baselineMissing) {
    lines.push('', '> 基线缺失（`baselineMissing: true`）：旧 `_Guide` 目录不存在，跳过变更对比，已记录当前 `formatMax`/`apiMax`。');
    return lines.join('\n') + '\n';
  }

  lines.push(`- ChangeLog added: ${diff.changelogAdded.length}`);
  lines.push(
    `- Lua API: +${diff.luaApiChanges.added.length} / -${diff.luaApiChanges.removed.length} / ~${diff.luaApiChanges.changed.length}`
  );
  const od = diff.officialDataChanges;
  lines.push(
    `- OfficialData: items (+${od.addedItems.length}/-${od.removedItems.length}), recipes (+${od.recipeCombosAdded.length}/-${od.recipeCombosRemoved.length}), cooking (+${od.cookingCombosAdded.length}/-${od.cookingCombosRemoved.length})`
  );

  if (diff.changelogAdded.length) {
    lines.push('', '## ChangeLog Added');
    for (const e of diff.changelogAdded) {
      lines.push(`- [${e.category}] (${e.section}) **${e.title}**`);
    }
  }

  for (const label of ['mod', 'content']) {
    const sc = diff.schemaChanges[label];
    if (sc.added.length || sc.removed.length || sc.constraintsChanged.length) {
      lines.push('', `## Schema Changes (${label}.schema.json)`);
      for (const a of sc.added) lines.push(`- + \`${a}\``);
      for (const r of sc.removed) lines.push(`- - \`${r}\``);
      for (const c of sc.constraintsChanged) {
        lines.push(`- ~ \`${c.path}.${c.keyword}\`: ${JSON.stringify(c.oldVal)} -> ${JSON.stringify(c.newVal)}`);
      }
    }
  }

  const la = diff.luaApiChanges;
  if (la.added.length || la.removed.length || la.changed.length) {
    lines.push('', '## Lua API Changes');
    for (const a of la.added) lines.push(`- + [${a.kind}] \`${a.name}\` ${a.signature}`);
    for (const r of la.removed) lines.push(`- - [${r.kind}] \`${r.name}\` ${r.signature}`);
    for (const c of la.changed) lines.push(`- ~ [${c.kind}] \`${c.name}\`: ${c.oldSignature} -> ${c.newSignature}`);
  }

  if (
    od.addedItems.length || od.removedItems.length ||
    od.recipeCombosAdded.length || od.recipeCombosRemoved.length ||
    od.cookingCombosAdded.length || od.cookingCombosRemoved.length
  ) {
    lines.push('', '## Official Data Changes');
    if (od.addedItems.length) lines.push(`- addedItems: ${od.addedItems.join(', ')}`);
    if (od.removedItems.length) lines.push(`- removedItems: ${od.removedItems.join(', ')}`);
    if (od.recipeCombosAdded.length) lines.push(`- recipeCombosAdded: ${od.recipeCombosAdded.join(' | ')}`);
    if (od.recipeCombosRemoved.length) lines.push(`- recipeCombosRemoved: ${od.recipeCombosRemoved.join(' | ')}`);
    if (od.cookingCombosAdded.length) lines.push(`- cookingCombosAdded: ${od.cookingCombosAdded.join(' | ')}`);
    if (od.cookingCombosRemoved.length) lines.push(`- cookingCombosRemoved: ${od.cookingCombosRemoved.join(' | ')}`);
  }

  return lines.join('\n') + '\n';
}

function parseCliArgs(argv) {
  const positional = [];
  let jsonOut = null;
  let mdOut = null;
  const nextVal = (flag, idx) => {
    const val = argv[idx + 1];
    if (!val || val.startsWith('--')) { console.error(`missing value for ${flag}`); process.exit(2); }
    return val;
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json') { jsonOut = nextVal(a, i++); continue; }
    if (a === '--md') { mdOut = nextVal(a, i++); continue; }
    if (!a.startsWith('--')) positional.push(a);
  }
  return { oldDir: positional[0], newDir: positional[1], jsonOut, mdOut };
}

module.exports = { diffWorkshop, formatMarkdown };

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.oldDir === undefined || !opts.newDir || !dirExists(opts.newDir)) {
    console.error('usage: node workshopdiff.js <oldGuideDir> <newGuideDir> --json <outJson> --md <outMd>');
    process.exit(2);
  }
  const diff = diffWorkshop(opts.oldDir, opts.newDir);
  if (opts.jsonOut) writeJson(opts.jsonOut, diff);
  const md = formatMarkdown(diff);
  if (opts.mdOut) writeUtf8(opts.mdOut, md);
  else process.stdout.write(md);
}
