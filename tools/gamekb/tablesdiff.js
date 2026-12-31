// tablesdiff.js — gamekb 工具：对比两版 ConfigDumpProbe 导出的 Config_*.json 表数据
// CLI: node tablesdiff.js <oldTablesDir> <newTablesDir> --json <outJson> --md <outMd>
// Exports: detectKeyColumn(tableJson), diffTables(oldDir, newDir), computeProjectionDiff(oldTableJson, newTableJson, keysSpec, colsSpec), formatMarkdown(diff)
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { writeUtf8, writeJson, readJson, asciiSort, dirExists } = require('./lib/fs_helpers.js');

const NOISE_COLS = new Set(['Pointer', 'ObjectClass', 'WasCollected']);
const KEY_TRUNCATE_LIMIT = 50;
const KEY_TRUNCATE_EDGE = 25;

function sortKeyValues(a, b) {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  return asciiSort(String(a), String(b));
}

function isNoiseCol(col) {
  return NOISE_COLS.has(col) || col.endsWith('k__BackingField');
}

function getRows(tableJson) {
  if (!tableJson || !Array.isArray(tableJson.data)) return [];
  return tableJson.data;
}

function getCleanColumns(tableJson) {
  const cols = new Set();
  if (Array.isArray(tableJson?.columns) && tableJson.columns.length > 0) {
    for (const c of tableJson.columns) {
      if (typeof c === 'string' && c !== '_key' && !isNoiseCol(c)) cols.add(c);
    }
  } else {
    for (const row of getRows(tableJson)) {
      if (!row || typeof row !== 'object') continue;
      for (const k of Object.keys(row)) {
        if (k !== '_key' && !isNoiseCol(k)) cols.add(k);
      }
    }
  }
  return [...cols];
}

function detectKeyColumn(tableJson) {
  const rows = getRows(tableJson);
  for (const r of rows) {
    if (r && typeof r === 'object' && Object.prototype.hasOwnProperty.call(r, '_key')) {
      return '_key';
    }
  }
  const cols = getCleanColumns(tableJson);
  if (cols.includes('MainKey')) return 'MainKey';
  if (cols.includes('ID')) return 'ID';
  return cols.length > 0 ? cols[0] : null;
}

function canonicalValue(val) {
  if (val === null || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(canonicalValue);
  const out = {};
  for (const k of Object.keys(val).sort(asciiSort)) {
    out[k] = canonicalValue(val[k]);
  }
  return out;
}

function normalizeRow(row) {
  const clean = {};
  for (const k of Object.keys(row).sort(asciiSort)) {
    if (k === '_key' || isNoiseCol(k)) continue;
    clean[k] = canonicalValue(row[k]);
  }
  return clean;
}

function canonicalRowString(row) {
  return JSON.stringify(normalizeRow(row));
}

function indexRowsByKey(tableJson, keyCol) {
  const map = new Map();
  if (!keyCol) return map;
  for (const row of getRows(tableJson)) {
    if (!row || typeof row !== 'object') continue;
    if (!Object.prototype.hasOwnProperty.call(row, keyCol)) continue;
    const rawKey = row[keyCol];
    map.set(String(rawKey), { rawKey, row });
  }
  return map;
}

function listConfigTables(dir) {
  if (!dir) return null;
  let st;
  try { st = fs.statSync(dir); } catch { return null; }
  if (!st.isDirectory()) return null;

  const entries = fs.readdirSync(dir);
  const hasIndex = entries.includes('_index.json');
  const tables = new Map();
  for (const name of entries) {
    if (/^Config_.+\.json$/i.test(name)) {
      tables.set(name.slice(0, -5), path.join(dir, name));
    }
  }
  if (!hasIndex && tables.size === 0) return null;
  return tables;
}

function truncateKeyList(keys) {
  if (keys.length <= KEY_TRUNCATE_LIMIT) return { list: keys, truncated: null };
  return {
    list: [...keys.slice(0, KEY_TRUNCATE_EDGE), ...keys.slice(-KEY_TRUNCATE_EDGE)],
    truncated: keys.length,
  };
}

function diffTables(oldDir, newDir) {
  const oldTables = listConfigTables(oldDir);
  if (!oldTables) {
    return { baselineMissing: true, addedTables: [], removedTables: [], changedTables: {} };
  }
  const newTables = listConfigTables(newDir) || new Map();

  const addedTables = [...newTables.keys()].filter((k) => !oldTables.has(k)).sort(asciiSort);
  const removedTables = [...oldTables.keys()].filter((k) => !newTables.has(k)).sort(asciiSort);
  const changedTables = {};

  const common = [...newTables.keys()].filter((k) => oldTables.has(k)).sort(asciiSort);
  for (const tableName of common) {
    const oldJson = readJson(oldTables.get(tableName));
    const newJson = readJson(newTables.get(tableName));
    const oldKeyCol = detectKeyColumn(oldJson);
    const newKeyCol = detectKeyColumn(newJson);
    const keyCol = newKeyCol || oldKeyCol;

    const oldCols = new Set(getCleanColumns(oldJson));
    const newCols = new Set(getCleanColumns(newJson));
    const addedCols = [...newCols].filter((c) => !oldCols.has(c)).sort(asciiSort);
    const removedCols = [...oldCols].filter((c) => !newCols.has(c)).sort(asciiSort);

    const oldRows = getRows(oldJson);
    const newRows = getRows(newJson);
    const oldMap = indexRowsByKey(oldJson, oldKeyCol);
    const newMap = indexRowsByKey(newJson, newKeyCol);

    const allAddedKeys = [];
    const allRemovedKeys = [];
    let modifiedRowCount = 0;

    for (const [kStr, entry] of newMap) {
      if (!oldMap.has(kStr)) {
        allAddedKeys.push(entry.rawKey);
      } else if (canonicalRowString(oldMap.get(kStr).row) !== canonicalRowString(entry.row)) {
        modifiedRowCount++;
      }
    }
    for (const [kStr, entry] of oldMap) {
      if (!newMap.has(kStr)) allRemovedKeys.push(entry.rawKey);
    }

    allAddedKeys.sort(sortKeyValues);
    allRemovedKeys.sort(sortKeyValues);

    const contentChanged =
      addedCols.length > 0 ||
      removedCols.length > 0 ||
      allAddedKeys.length > 0 ||
      allRemovedKeys.length > 0 ||
      modifiedRowCount > 0 ||
      oldRows.length !== newRows.length;

    if (!contentChanged) continue;

    const addedTrunc = truncateKeyList(allAddedKeys);
    const removedTrunc = truncateKeyList(allRemovedKeys);

    const entry = {
      keyCol,
      addedCols,
      removedCols,
      oldRows: oldRows.length,
      newRows: newRows.length,
      rowDelta: newRows.length - oldRows.length,
      addedKeys: addedTrunc.list,
      removedKeys: removedTrunc.list,
      contentChanged: true,
      modifiedRowCount,
    };
    if (addedTrunc.truncated !== null) entry.addedKeysTruncated = addedTrunc.truncated;
    if (removedTrunc.truncated !== null) entry.removedKeysTruncated = removedTrunc.truncated;
    changedTables[tableName] = entry;
  }

  return { baselineMissing: false, addedTables, removedTables, changedTables };
}

function buildKeyMatcher(keysSpec) {
  if (keysSpec == null) return () => true;
  const exactStrings = new Set();
  const ranges = [];
  for (const spec of keysSpec) {
    if (typeof spec === 'string') {
      const m = spec.trim().match(/^(-?\d+)\.\.(-?\d+)$/);
      if (m) {
        ranges.push([Number(m[1]), Number(m[2])]);
        continue;
      }
    }
    exactStrings.add(String(spec));
  }
  return (rawKey) => {
    if (exactStrings.has(String(rawKey))) return true;
    if (ranges.length > 0) {
      const num = typeof rawKey === 'number' ? rawKey : (/^-?\d+$/.test(String(rawKey)) ? Number(rawKey) : NaN);
      if (Number.isFinite(num)) {
        for (const [lo, hi] of ranges) {
          if (num >= lo && num <= hi) return true;
        }
      }
    }
    return false;
  };
}

function computeProjectionDiff(oldTableJson, newTableJson, keysSpec, colsSpec) {
  const oldKeyCol = detectKeyColumn(oldTableJson);
  const newKeyCol = detectKeyColumn(newTableJson);
  const oldMap = indexRowsByKey(oldTableJson, oldKeyCol);
  const newMap = indexRowsByKey(newTableJson, newKeyCol);
  const matchKey = buildKeyMatcher(keysSpec);
  const allColsMode = colsSpec == null || colsSpec === '*' || (Array.isArray(colsSpec) && colsSpec.includes('*'));

  const addedKeys = [];
  const removedKeys = [];
  const modifiedRows = [];

  for (const [kStr, newEnt] of newMap) {
    if (!matchKey(newEnt.rawKey)) continue;
    if (!oldMap.has(kStr)) {
      addedKeys.push(newEnt.rawKey);
      continue;
    }
    const oldRow = oldMap.get(kStr).row;
    const newRow = newEnt.row;
    const colsToCheck = allColsMode
      ? [...new Set([...Object.keys(oldRow), ...Object.keys(newRow)])]
          .filter((c) => c !== '_key' && !isNoiseCol(c))
          .sort(asciiSort)
      : colsSpec;

    const changes = [];
    for (const col of colsToCheck) {
      const ov = oldRow[col];
      const nv = newRow[col];
      if (JSON.stringify(canonicalValue(ov)) !== JSON.stringify(canonicalValue(nv))) {
        changes.push({ col, oldVal: ov, newVal: nv });
      }
    }
    if (changes.length > 0) {
      modifiedRows.push({ key: newEnt.rawKey, changes });
    }
  }

  for (const [kStr, oldEnt] of oldMap) {
    if (!matchKey(oldEnt.rawKey)) continue;
    if (!newMap.has(kStr)) removedKeys.push(oldEnt.rawKey);
  }

  addedKeys.sort(sortKeyValues);
  removedKeys.sort(sortKeyValues);
  modifiedRows.sort((a, b) => sortKeyValues(a.key, b.key));

  return {
    changed: addedKeys.length > 0 || removedKeys.length > 0 || modifiedRows.length > 0,
    addedKeys,
    removedKeys,
    modifiedRows,
  };
}

function formatMarkdown(diff) {
  const lines = ['# Tables Diff Report', ''];
  if (diff.baselineMissing) {
    lines.push('> 基线缺失（`baselineMissing: true`）：旧表目录不存在或无 `_index.json`/表 JSON，跳过表结构与数据对比。');
    return lines.join('\n') + '\n';
  }
  const changedNames = Object.keys(diff.changedTables);
  lines.push(`- Added tables: ${diff.addedTables.length}`);
  lines.push(`- Removed tables: ${diff.removedTables.length}`);
  lines.push(`- Changed tables: ${changedNames.length}`);

  if (diff.addedTables.length) {
    lines.push('', '## Added Tables');
    for (const t of diff.addedTables) lines.push(`- ${t}`);
  }
  if (diff.removedTables.length) {
    lines.push('', '## Removed Tables');
    for (const t of diff.removedTables) lines.push(`- ${t}`);
  }
  if (changedNames.length) {
    lines.push('', '## Changed Tables');
    for (const name of changedNames) {
      const c = diff.changedTables[name];
      const deltaStr = c.rowDelta >= 0 ? `+${c.rowDelta}` : `${c.rowDelta}`;
      lines.push(
        `- **${name}** (key=\`${c.keyCol}\`): rows ${c.oldRows} -> ${c.newRows} (${deltaStr}), modified=${c.modifiedRowCount}`
      );
      if (c.addedCols.length) lines.push(`  - addedCols: ${c.addedCols.join(', ')}`);
      if (c.removedCols.length) lines.push(`  - removedCols: ${c.removedCols.join(', ')}`);
      if (c.addedKeys.length) {
        const suffix = c.addedKeysTruncated ? ` (total ${c.addedKeysTruncated}, truncated)` : '';
        lines.push(`  - addedKeys: ${c.addedKeys.slice(0, 10).join(', ')}${suffix}`);
      }
      if (c.removedKeys.length) {
        const suffix = c.removedKeysTruncated ? ` (total ${c.removedKeysTruncated}, truncated)` : '';
        lines.push(`  - removedKeys: ${c.removedKeys.slice(0, 10).join(', ')}${suffix}`);
      }
    }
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

module.exports = { detectKeyColumn, diffTables, computeProjectionDiff, formatMarkdown };

if (require.main === module) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.oldDir === undefined || !opts.newDir || !dirExists(opts.newDir)) {
    console.error('usage: node tablesdiff.js <oldTablesDir> <newTablesDir> --json <outJson> --md <outMd>');
    process.exit(2);
  }
  const diff = diffTables(opts.oldDir, opts.newDir);
  if (opts.jsonOut) writeJson(opts.jsonOut, diff);
  const md = formatMarkdown(diff);
  if (opts.mdOut) writeUtf8(opts.mdOut, md);
  else process.stdout.write(md);
}
