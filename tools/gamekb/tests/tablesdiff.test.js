'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const toolsDir = path.resolve(__dirname, '..');
const tablesdiffPath = path.join(toolsDir, 'tablesdiff.js');

function mkTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJsonTmp(base, rel, obj) {
  const full = path.join(base, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  return full;
}

function assertNoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must be UTF-8 without BOM`);
  return buf.toString('utf8');
}

test('tablesdiff: detectKeyColumn follows priority _key > MainKey > ID > first non-backing column', () => {
  const { detectKeyColumn } = require(tablesdiffPath);

  assert.equal(
    detectKeyColumn({ columns: ['MainKey', 'ID', 'Name'], data: [{ _key: 1, MainKey: 'A', ID: 10 }] }),
    '_key'
  );
  assert.equal(
    detectKeyColumn({ columns: ['ID', 'MainKey', 'Name'], data: [{ ID: 10, MainKey: 'A', Name: 'x' }] }),
    'MainKey'
  );
  assert.equal(
    detectKeyColumn({ columns: ['Name', 'ID'], data: [{ Name: 'x', ID: 10 }] }),
    'ID'
  );
  assert.equal(
    detectKeyColumn({
      columns: ['<Id>k__BackingField', 'Foo_k__BackingField', 'Pointer', 'Code', 'Label'],
      data: [{ Code: 'C1', Label: 'L1' }],
    }),
    'Code'
  );
  assert.equal(detectKeyColumn({ columns: [], data: [] }), null);
});

test('tablesdiff: diffTables detects added/removed/changed tables, columns, rows, and truncates >50 keys', (t) => {
  const { diffTables } = require(tablesdiffPath);
  const oldDir = mkTmp(t, 'tables-old-');
  const newDir = mkTmp(t, 'tables-new-');

  writeJsonTmp(oldDir, '_index.json', { tables: [] });
  writeJsonTmp(newDir, '_index.json', { tables: [] });

  // Removed table
  writeJsonTmp(oldDir, 'Config_Legacy.json', {
    table: 'Config_Legacy',
    columns: ['ID', 'Val'],
    data: [{ _key: 1, ID: 1, Val: 10 }],
  });
  // Added table
  writeJsonTmp(newDir, 'Config_NewFeature.json', {
    table: 'Config_NewFeature',
    columns: ['ID', 'Val'],
    data: [{ _key: 1, ID: 1, Val: 20 }],
  });
  // Identical table except residual Pointer/ObjectClass/WasCollected noise and property order
  writeJsonTmp(oldDir, 'Config_Clean.json', {
    table: 'Config_Clean',
    columns: ['Pointer', 'ObjectClass', 'WasCollected', 'ID', 'Name'],
    data: [{ _key: 1, Pointer: 12345, ObjectClass: 99, WasCollected: false, Name: 'A', ID: 1 }],
  });
  writeJsonTmp(newDir, 'Config_Clean.json', {
    table: 'Config_Clean',
    columns: ['ID', 'Name'],
    data: [{ _key: 1, ID: 1, Name: 'A' }],
  });

  // Changed table with >50 added keys (60 added) and >50 removed keys (55 removed) + 1 modified row
  const oldRows = [{ _key: 1, ID: 1, Name: 'old', OldOnly: 1 }];
  for (let i = 100; i < 155; i++) oldRows.push({ _key: i, ID: i, Name: `r${i}`, OldOnly: 1 });
  const newRows = [{ _key: 1, ID: 1, Name: 'new', NewOnly: 2 }];
  for (let i = 200; i < 260; i++) newRows.push({ _key: i, ID: i, Name: `a${i}`, NewOnly: 2 });

  writeJsonTmp(oldDir, 'Config_Big.json', {
    table: 'Config_Big',
    columns: ['ID', 'Name', 'OldOnly'],
    data: oldRows,
  });
  writeJsonTmp(newDir, 'Config_Big.json', {
    table: 'Config_Big',
    columns: ['ID', 'Name', 'NewOnly'],
    data: newRows,
  });

  const diff = diffTables(oldDir, newDir);
  assert.equal(diff.baselineMissing, false);
  assert.deepEqual(diff.addedTables, ['Config_NewFeature']);
  assert.deepEqual(diff.removedTables, ['Config_Legacy']);
  assert.deepEqual(Object.keys(diff.changedTables), ['Config_Big']);

  const big = diff.changedTables.Config_Big;
  assert.equal(big.keyCol, '_key');
  assert.deepEqual(big.addedCols, ['NewOnly']);
  assert.deepEqual(big.removedCols, ['OldOnly']);
  assert.equal(big.oldRows, 56);
  assert.equal(big.newRows, 61);
  assert.equal(big.rowDelta, 5);
  assert.equal(big.contentChanged, true);
  assert.equal(big.modifiedRowCount, 1);

  assert.equal(big.addedKeys.length, 50);
  assert.equal(big.addedKeys[0], 200);
  assert.equal(big.addedKeys[24], 224);
  assert.equal(big.addedKeys[25], 235);
  assert.equal(big.addedKeys[49], 259);
  assert.equal(big.addedKeysTruncated, 60);

  assert.equal(big.removedKeys.length, 50);
  assert.equal(big.removedKeys[0], 100);
  assert.equal(big.removedKeys[49], 154);
  assert.equal(big.removedKeysTruncated, 55);
});

test('tablesdiff: computeProjectionDiff supports int, string, range keys and col filters', () => {
  const { computeProjectionDiff } = require(tablesdiffPath);

  const oldTbl = {
    columns: ['ID', 'Name', 'Value', 'Desc'],
    data: [
      { _key: 36001, ID: 36001, Name: 'Sandbag', Value: 100, Desc: 'old desc' },
      { _key: 36015, ID: 36015, Name: 'Turret', Value: 200, Desc: 'same' },
      { _key: 99999, ID: 99999, Name: 'Unrelated', Value: 1, Desc: 'x' },
      { _key: 'Plant_RareSeedDiscover', ID: 'Plant_RareSeedDiscover', Name: 'Rare', Value: 5, Desc: 'd1' },
    ],
  };
  const newTbl = {
    columns: ['ID', 'Name', 'Value', 'Desc'],
    data: [
      { _key: 36001, ID: 36001, Name: 'Sandbag', Value: 100, Desc: 'new desc' }, // only Desc changed
      { _key: 36015, ID: 36015, Name: 'Turret', Value: 250, Desc: 'same' }, // Value changed
      { _key: 36020, ID: 36020, Name: 'Laser', Value: 300, Desc: 'added' }, // added in range
      { _key: 99999, ID: 99999, Name: 'Unrelated', Value: 999, Desc: 'changed' }, // unrelated row
      { _key: 'Plant_RareSeedDiscover', ID: 'Plant_RareSeedDiscover', Name: 'Rare', Value: 5, Desc: 'd2' },
    ],
  };

  // Watching only 36001 + Plant_RareSeedDiscover on column ['Value'] -> unrelated Desc & unrelated rows ignored
  const noChange = computeProjectionDiff(oldTbl, newTbl, [36001, 'Plant_RareSeedDiscover'], ['Value']);
  assert.equal(noChange.changed, false);
  assert.deepEqual(noChange.addedKeys, []);
  assert.deepEqual(noChange.removedKeys, []);
  assert.deepEqual(noChange.modifiedRows, []);

  // Watching range 36001..36030 on ['Value'] -> detects 36015 Value edit and 36020 added
  const rangeDiff = computeProjectionDiff(oldTbl, newTbl, ['36001..36030'], ['Value']);
  assert.equal(rangeDiff.changed, true);
  assert.deepEqual(rangeDiff.addedKeys, [36020]);
  assert.deepEqual(rangeDiff.removedKeys, []);
  assert.deepEqual(rangeDiff.modifiedRows, [
    { key: 36015, changes: [{ col: 'Value', oldVal: 200, newVal: 250 }] },
  ]);

  // Watching full table (keysSpec=null, colsSpec='*')
  const fullDiff = computeProjectionDiff(oldTbl, newTbl, null, '*');
  assert.equal(fullDiff.changed, true);
  assert.equal(fullDiff.modifiedRows.length, 4);
});

test('tablesdiff: missing or empty oldTablesDir triggers baselineMissing=true and exit 0', (t) => {
  const { diffTables } = require(tablesdiffPath);
  const tmp = mkTmp(t, 'tables-empty-');
  const emptyOld = path.join(tmp, 'empty-old');
  fs.mkdirSync(emptyOld, { recursive: true });
  const newDir = path.join(tmp, 'new');
  writeJsonTmp(newDir, '_index.json', { tables: [{ name: 'Config_A', rows: 1, columns: ['ID'] }] });
  writeJsonTmp(newDir, 'Config_A.json', { table: 'Config_A', columns: ['ID'], data: [{ _key: 1, ID: 1 }] });

  assert.equal(diffTables('', newDir).baselineMissing, true);
  assert.equal(diffTables(path.join(tmp, 'missing'), newDir).baselineMissing, true);
  assert.equal(diffTables(emptyOld, newDir).baselineMissing, true);

  const outJson = path.join(tmp, 'out', 'tables.json');
  const outMd = path.join(tmp, 'out', 'tables.md');
  const r = spawnSync(process.execPath, [tablesdiffPath, emptyOld, newDir, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `expected exit 0, stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.equal(parsed.baselineMissing, true);
  const md = assertNoBom(outMd);
  assert.ok(md.length > 0);
});

test('tablesdiff: old snapshot without _key vs new snapshot with _key produces zero false diffs', (t) => {
  const { diffTables, computeProjectionDiff } = require(tablesdiffPath);
  const oldDir = mkTmp(t, 'tables-legacy-old-');
  const newDir = mkTmp(t, 'tables-legacy-new-');

  const oldSame = {
    table: 'Config_LegacyFmt',
    columns: ['Pointer', 'ObjectClass', 'WasCollected', 'ID', 'Name', 'Price'],
    data: [
      { Pointer: 1001, ObjectClass: 2, WasCollected: false, ID: 10, Name: 'Apple', Price: 5 },
      { Pointer: 1002, ObjectClass: 2, WasCollected: false, ID: 20, Name: 'Bread', Price: 12 },
    ],
  };
  const newSame = {
    table: 'Config_LegacyFmt',
    columns: ['ID', 'Name', 'Price'],
    data: [
      { _key: 10, ID: 10, Name: 'Apple', Price: 5 },
      { _key: 20, ID: 20, Name: 'Bread', Price: 12 },
    ],
  };
  writeJsonTmp(oldDir, 'Config_LegacyFmt.json', oldSame);
  writeJsonTmp(newDir, 'Config_LegacyFmt.json', newSame);

  // Also one table with mixed _key format AND 1 real semantic modification
  const oldEdited = {
    table: 'Config_MixedEdit',
    columns: ['MainKey', 'Value'],
    data: [
      { MainKey: 'K1', Value: 1 },
      { MainKey: 'K2', Value: 2 },
    ],
  };
  const newEdited = {
    table: 'Config_MixedEdit',
    columns: ['MainKey', 'Value'],
    data: [
      { _key: 'K1', MainKey: 'K1', Value: 1 },
      { _key: 'K2', MainKey: 'K2', Value: 99 },
    ],
  };
  writeJsonTmp(oldDir, 'Config_MixedEdit.json', oldEdited);
  writeJsonTmp(newDir, 'Config_MixedEdit.json', newEdited);

  const diff = diffTables(oldDir, newDir);
  assert.equal(diff.baselineMissing, false);
  assert.equal(diff.changedTables.Config_LegacyFmt, undefined, 'identical legacy vs _key table must not be marked changed');
  assert.deepEqual(Object.keys(diff.changedTables), ['Config_MixedEdit']);
  const edited = diff.changedTables.Config_MixedEdit;
  assert.equal(edited.keyCol, '_key');
  assert.deepEqual(edited.addedKeys, []);
  assert.deepEqual(edited.removedKeys, []);
  assert.equal(edited.modifiedRowCount, 1);

  const projSame = computeProjectionDiff(oldSame, newSame, [10, 20], '*');
  assert.equal(projSame.changed, false);
  assert.deepEqual(projSame.addedKeys, []);
  assert.deepEqual(projSame.removedKeys, []);
  assert.deepEqual(projSame.modifiedRows, []);

  const projEdited = computeProjectionDiff(oldEdited, newEdited, ['K1', 'K2'], ['Value']);
  assert.equal(projEdited.changed, true);
  assert.deepEqual(projEdited.addedKeys, []);
  assert.deepEqual(projEdited.removedKeys, []);
  assert.deepEqual(projEdited.modifiedRows, [{ key: 'K2', changes: [{ col: 'Value', oldVal: 2, newVal: 99 }] }]);
});

test('tablesdiff: CLI writes UTF-8 no BOM JSON and MD on normal diff', (t) => {
  const tmp = mkTmp(t, 'tables-cli-');
  const oldDir = path.join(tmp, 'old');
  const newDir = path.join(tmp, 'new');
  writeJsonTmp(oldDir, 'Config_Item.json', { table: 'Config_Item', columns: ['ID', 'Price'], data: [{ _key: 1, ID: 1, Price: 10 }] });
  writeJsonTmp(newDir, 'Config_Item.json', { table: 'Config_Item', columns: ['ID', 'Price'], data: [{ _key: 1, ID: 1, Price: 20 }] });

  const outJson = path.join(tmp, 'out.json');
  const outMd = path.join(tmp, 'out.md');
  const r = spawnSync(process.execPath, [tablesdiffPath, oldDir, newDir, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.equal(parsed.changedTables.Config_Item.modifiedRowCount, 1);
  const md = assertNoBom(outMd);
  assert.ok(md.includes('Config_Item'));
});
