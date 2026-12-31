'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const toolsDir = path.resolve(__dirname, '..');
const workshopdiffPath = path.join(toolsDir, 'workshopdiff.js');
const realGuideDir = 'E:\\SteamLibrary\\steamapps\\common\\Survival Log\\Mods\\_Guide';

function mkTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTmp(base, rel, content) {
  const full = path.join(base, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, typeof content === 'string' ? content : JSON.stringify(content, null, 2) + '\n', 'utf8');
  return full;
}

function assertNoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must be UTF-8 without BOM`);
  return buf.toString('utf8');
}

function seedMinimalGuide(dir, overrides = {}) {
  writeTmp(dir, 'schema/mod.schema.json', overrides.modSchema || {
    type: 'object',
    properties: {
      format: { type: 'integer', minimum: 1, maximum: 23 },
      api: { type: 'integer', minimum: 1, maximum: 17 },
      tags: { type: 'array', maxItems: 5, items: { enum: ['Food', 'Crafting'] } },
    },
  });
  writeTmp(dir, 'schema/content.schema.json', overrides.contentSchema || {
    type: 'object',
    properties: {
      items: { type: 'array', maxItems: 200 },
    },
    definitions: {
      item: {
        type: 'object',
        properties: {
          price: { type: 'integer', minimum: 0, maximum: 1000 },
        },
      },
    },
  });
  writeTmp(dir, 'ChangeLog_zh.md', overrides.changelog || [
    '# 更新记录',
    '',
    '## v1.3.25706',
    '',
    '- **已有条目**　旧说明。',
  ].join('\n'));
  writeTmp(dir, 'types/zh/slgame_mod_api.lua', overrides.luaApi || [
    '---@alias SL.WorldEventName "action_done"|"day_start"',
    '',
    '---@class SL.Event.item.on_use',
    '---@field actor SL.Handle',
    '---@field item SL.ItemRef',
    '',
    '---@param a SL.Handle',
    '---@return boolean',
    'function actor.exists(a) end',
  ].join('\n'));
  writeTmp(dir, 'data/OfficialItems.json', overrides.items || {
    format: 1,
    items: [{ id: 20001, name: { zh: '纸片' } }, { id: 20004, name: { zh: '铁皮' } }],
  });
  writeTmp(dir, 'data/OfficialRecipes.json', overrides.recipes || {
    format: 1,
    recipes: [
      { id: 1, materials: [{ id: 20004, count: 8 }, { id: 26140, count: 1 }], disabled: false },
      { id: 5, materials: [{ id: 20102, count: 1 }, { id: 20101, count: 2 }], disabled: true },
    ],
  });
  writeTmp(dir, 'data/OfficialCooking.json', overrides.cooking || {
    format: 1,
    recipes: [
      { id: 100, name: { zh: '黑暗料理' }, ingredients: null, kinds: null },
      { id: 5001, name: { zh: '炖菜' }, ingredients: null, kinds: [{ subCategory: 2, count: 1 }] },
      { id: 3002, name: { zh: '卤蛋拌饭' }, ingredients: [{ id: 2117, count: 1 }, { id: 2103, count: 1 }] },
    ],
  });
}

test('workshopdiff: detects changelog hotfix & categories, schema constraints, lua API, items, and disabled recipes', (t) => {
  const { diffWorkshop } = require(workshopdiffPath);
  const oldDir = mkTmp(t, 'ws-old-');
  const newDir = mkTmp(t, 'ws-new-');

  seedMinimalGuide(oldDir);
  seedMinimalGuide(newDir, {
    modSchema: {
      type: 'object',
      properties: {
        format: { type: 'integer', minimum: 1, maximum: 24 },
        api: { type: 'integer', minimum: 1, maximum: 18 },
        tags: { type: 'array', maxItems: 6, items: { enum: ['Food', 'Crafting', 'Decoration'] } },
        newTopField: { type: 'string' },
      },
    },
    contentSchema: {
      type: 'object',
      properties: {
        items: { type: 'array', maxItems: 400 },
        planNodes: { type: 'array', maxItems: 64 },
      },
      definitions: {
        item: {
          type: 'object',
          properties: {
            price: { type: 'integer', minimum: 1, maximum: 1000 },
            throw: { type: 'object' },
          },
        },
        planNode: { type: 'object', properties: { key: { type: 'string' } } },
      },
    },
    changelog: [
      '# 更新记录',
      '',
      '## v1.3.25706',
      '',
      '- **已有条目**　旧说明。',
      '- **新占用：一组制作材料**　铁皮 ×6、炸药 ×1。',
      '- **收紧：夜里限额**　不能刷钱。',
      '- **移除：旧接口**　不再开放。',
      '- **行为变化：堆叠规则**　自动合并。',
      '- **脚本接口级别 18（可选，`api` 18）**　新增接口。',
      '  - 子项 A：详情。',
      '- **修正：小问题**　常规修补。',
    ].join('\n'),
    luaApi: [
      '---@alias SL.WorldEventName "action_done"|"plan_bought"',
      '',
      '---@class SL.Event.item.on_use',
      '---@field actor SL.Handle',
      '---@field item SL.ItemRef',
      '---@field count integer',
      '',
      '---@class SL.Event.furniture.on_display_sync',
      '---@field instance SL.Handle',
      '',
      '---@param a SL.Handle',
      '---@param strict? boolean',
      '---@return boolean',
      'function actor.exists(a, strict) end',
      '',
      '---@param options? {to?: SL.Handle|"entrance", use?: SL.Handle[]}',
      'function plan.give(options) end',
    ].join('\n'),
    items: {
      format: 1,
      items: [{ id: 20001, name: { zh: '纸片' } }, { id: 20399, name: { zh: '新零件' } }],
    },
    recipes: {
      format: 1,
      recipes: [
        // order swapped on disabled recipe id=5 -> MUST remain identical (unordered multiset!)
        { id: 5, materials: [{ id: 20101, count: 2 }, { id: 20102, count: 1 }], disabled: true },
        // modified recipe id=1: 20004:8,26140:1 -> 20004:6,26140:1
        { id: 1, materials: [{ id: 26140, count: 1 }, { id: 20004, count: 6 }], disabled: false },
        // newly added disabled recipe MUST be tracked!
        { id: 99, materials: [{ id: 20005, count: 2 }, { id: 20001, count: 1 }], disabled: true },
      ],
    },
    cooking: {
      format: 1,
      recipes: [
        { id: 100, name: { zh: '黑暗料理' }, ingredients: null, kinds: null },
        { id: 3002, name: { zh: '卤蛋拌饭' }, ingredients: [{ id: 2103, count: 1 }, { id: 2117, count: 1 }] },
        { id: 3099, name: { zh: '新菜' }, ingredients: [{ id: 2537, count: 2 }, { id: 2306, count: 1 }], disabled: true },
      ],
    },
  });

  // Malformed file under examples/ must be ignored
  writeTmp(newDir, 'examples/broken/mod.json', '{bad json');

  const diff = diffWorkshop(oldDir, newDir);
  assert.equal(diff.baselineMissing, false);
  assert.equal(diff.formatMax, 24);
  assert.equal(diff.apiMax, 18);

  // Changelog in-place hotfix capture & 6 categories
  assert.equal(diff.changelogAdded.length, 6);
  const byCat = Object.fromEntries(diff.changelogAdded.map((e) => [e.category, e]));
  assert.ok(byCat['新占用']);
  assert.ok(byCat['收紧']);
  assert.ok(byCat['移除']);
  assert.ok(byCat['行为变化']);
  assert.ok(byCat['格式']);
  assert.ok(byCat['格式'].text.includes('子项 A'));
  assert.ok(byCat['其他']);

  // Schema changes
  assert.ok(diff.schemaChanges.mod.added.includes('properties.newTopField'));
  assert.ok(
    diff.schemaChanges.mod.constraintsChanged.some(
      (c) => c.path === 'properties.api' && c.keyword === 'maximum' && c.oldVal === 17 && c.newVal === 18
    )
  );
  assert.ok(
    diff.schemaChanges.mod.constraintsChanged.some(
      (c) => c.keyword === 'enum' && c.path.includes('tags')
    )
  );
  assert.ok(diff.schemaChanges.content.added.includes('properties.planNodes'));
  assert.ok(diff.schemaChanges.content.added.includes('definitions.planNode'));
  assert.ok(diff.schemaChanges.content.added.includes('definitions.item.properties.throw'));
  assert.ok(
    diff.schemaChanges.content.constraintsChanged.some(
      (c) => c.path === 'properties.items' && c.keyword === 'maxItems' && c.oldVal === 200 && c.newVal === 400
    )
  );

  // Lua API changes
  assert.ok(diff.luaApiChanges.added.some((x) => x.name === 'plan.give'));
  assert.ok(diff.luaApiChanges.added.some((x) => x.name === 'event:plan_bought'));
  assert.ok(diff.luaApiChanges.added.some((x) => x.name === 'callback:furniture.on_display_sync'));
  assert.ok(diff.luaApiChanges.removed.some((x) => x.name === 'event:day_start'));
  assert.ok(diff.luaApiChanges.changed.some((x) => x.name === 'actor.exists'));
  assert.ok(diff.luaApiChanges.changed.some((x) => x.name === 'callback:item.on_use'));

  // Official data changes (preserving disabled recipes & unordered multiset normalization)
  assert.deepEqual(diff.officialDataChanges.addedItems, [20399]);
  assert.deepEqual(diff.officialDataChanges.removedItems, [20004]);
  assert.deepEqual(diff.officialDataChanges.recipeCombosAdded, ['20001:1,20005:2', '20004:6,26140:1']);
  assert.deepEqual(diff.officialDataChanges.recipeCombosRemoved, ['20004:8,26140:1']);
  assert.deepEqual(diff.officialDataChanges.cookingCombosAdded, ['2306:1,2537:2']);
  assert.deepEqual(diff.officialDataChanges.cookingCombosRemoved, []);
});

test('workshopdiff: missing oldGuideDir outputs baselineMissing=true with formatMax/apiMax and exit 0', (t) => {
  const { diffWorkshop } = require(workshopdiffPath);
  const tmp = mkTmp(t, 'ws-empty-');
  const newDir = path.join(tmp, 'new');
  seedMinimalGuide(newDir);

  const d = diffWorkshop('', newDir);
  assert.equal(d.baselineMissing, true);
  assert.equal(d.formatMax, 23);
  assert.equal(d.apiMax, 17);
  assert.deepEqual(d.changelogAdded, []);

  const outJson = path.join(tmp, 'out', 'ws.json');
  const outMd = path.join(tmp, 'out', 'ws.md');
  const r = spawnSync(process.execPath, [workshopdiffPath, path.join(tmp, 'missing'), newDir, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `expected exit 0, stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.equal(parsed.baselineMissing, true);
  assert.equal(parsed.formatMax, 23);
  assert.equal(parsed.apiMax, 17);
  const md = assertNoBom(outMd);
  assert.ok(md.includes('formatMax'));
});

test('workshopdiff: schema diff recurses into additionalProperties, propertyNames, if/then/else, not', (t) => {
  const { diffWorkshop } = require(workshopdiffPath);
  const oldDir = mkTmp(t, 'ws-subschema-old-');
  const newDir = mkTmp(t, 'ws-subschema-new-');

  seedMinimalGuide(oldDir, {
    contentSchema: {
      type: 'object',
      properties: {
        mapObj: {
          type: 'object',
          additionalProperties: { type: 'integer', maximum: 10 },
          propertyNames: { enum: ['a', 'b'] },
        },
        condObj: {
          type: 'object',
          if: { properties: { kind: { enum: ['x'] } } },
          then: { properties: { limit: { maximum: 5 } } },
          else: { properties: { fallback: { minimum: 1 } } },
          not: { properties: { forbidden: { enum: ['bad'] } } },
        },
      },
    },
  });
  seedMinimalGuide(newDir, {
    contentSchema: {
      type: 'object',
      properties: {
        mapObj: {
          type: 'object',
          additionalProperties: { type: 'integer', maximum: 20 },
          propertyNames: { enum: ['a', 'b', 'c'] },
        },
        condObj: {
          type: 'object',
          if: { properties: { kind: { enum: ['x', 'y'] } } },
          then: { properties: { limit: { maximum: 15 }, extraThen: { type: 'string' } } },
          else: { properties: { fallback: { minimum: 2 } } },
          not: { properties: { forbidden: { enum: ['bad', 'worse'] } } },
        },
      },
    },
  });

  const diff = diffWorkshop(oldDir, newDir);
  const cc = diff.schemaChanges.content.constraintsChanged;
  assert.ok(cc.some((c) => c.path === 'properties.mapObj.additionalProperties' && c.keyword === 'maximum' && c.oldVal === 10 && c.newVal === 20));
  assert.ok(cc.some((c) => c.path === 'properties.mapObj.propertyNames' && c.keyword === 'enum'));
  assert.ok(cc.some((c) => c.path === 'properties.condObj.if.properties.kind' && c.keyword === 'enum'));
  assert.ok(cc.some((c) => c.path === 'properties.condObj.then.properties.limit' && c.keyword === 'maximum'));
  assert.ok(cc.some((c) => c.path === 'properties.condObj.else.properties.fallback' && c.keyword === 'minimum'));
  assert.ok(cc.some((c) => c.path === 'properties.condObj.not.properties.forbidden' && c.keyword === 'enum'));
  assert.ok(diff.schemaChanges.content.added.includes('properties.condObj.then.properties.extraThen'));
});

test('workshopdiff: smoke test against real Mods/_Guide directory', (t) => {
  if (!fs.existsSync(realGuideDir)) return;
  const { diffWorkshop } = require(workshopdiffPath);

  const emptyBase = diffWorkshop('', realGuideDir);
  assert.equal(emptyBase.baselineMissing, true);
  assert.equal(emptyBase.formatMax, 23);
  assert.equal(emptyBase.apiMax, 18);

  const selfDiff = diffWorkshop(realGuideDir, realGuideDir);
  assert.equal(selfDiff.baselineMissing, false);
  assert.equal(selfDiff.formatMax, 23);
  assert.equal(selfDiff.apiMax, 18);
  assert.deepEqual(selfDiff.changelogAdded, []);
  assert.deepEqual(selfDiff.schemaChanges.mod.added, []);
  assert.deepEqual(selfDiff.schemaChanges.mod.removed, []);
  assert.deepEqual(selfDiff.schemaChanges.mod.constraintsChanged, []);
  assert.deepEqual(selfDiff.schemaChanges.content.added, []);
  assert.deepEqual(selfDiff.schemaChanges.content.removed, []);
  assert.deepEqual(selfDiff.schemaChanges.content.constraintsChanged, []);
  assert.deepEqual(selfDiff.luaApiChanges.added, []);
  assert.deepEqual(selfDiff.luaApiChanges.removed, []);
  assert.deepEqual(selfDiff.luaApiChanges.changed, []);
  assert.deepEqual(selfDiff.officialDataChanges.addedItems, []);
  assert.deepEqual(selfDiff.officialDataChanges.removedItems, []);
  assert.deepEqual(selfDiff.officialDataChanges.recipeCombosAdded, []);
  assert.deepEqual(selfDiff.officialDataChanges.recipeCombosRemoved, []);
  assert.deepEqual(selfDiff.officialDataChanges.cookingCombosAdded, []);
  assert.deepEqual(selfDiff.officialDataChanges.cookingCombosRemoved, []);

  // Also test CLI against real Guide (empty baseline -> exit 0, UTF-8 no BOM)
  const tmp = mkTmp(t, 'ws-real-cli-');
  const outJson = path.join(tmp, 'ws.json');
  const outMd = path.join(tmp, 'ws.md');
  const r = spawnSync(process.execPath, [workshopdiffPath, '', realGuideDir, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.equal(parsed.formatMax, 23);
  assert.equal(parsed.apiMax, 18);
  assertNoBom(outMd);
});
