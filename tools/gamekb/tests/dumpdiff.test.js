'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const gamekbToolsDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(__dirname, '../../../..');
const dumpdiffPath = path.join(gamekbToolsDir, 'dumpdiff.js');
const sigNormPath = path.join(gamekbToolsDir, 'lib', 'sig_norm.js');
const realDumpPath = path.join(repoRoot, 'gamekb', '2026-12-25_27649819', 'il2cpp', 'dump.cs');

const dumpdiff = require(dumpdiffPath);

function loadSigNorm() {
  return require(sigNormPath);
}

function writeTempFile(dir, name, content) {
  const full = path.join(dir, name);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
  return full;
}

function assertNoUtf8Bom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must be UTF-8 without BOM`);
  return buf.toString('utf8');
}

test('用例 1：cleanLine 彻底剥除 RVA/|-RVA/短偏移/Slot/TypeDefIndex，仅偏移与 RVA 变化产出 0 changed', (t) => {
  assert.equal(typeof dumpdiff.cleanLine, 'function', 'dumpdiff must export cleanLine');
  assert.equal(typeof dumpdiff.diffDumps, 'function', 'dumpdiff must export diffDumps');

  assert.equal(
    dumpdiff.cleanLine('\t|-RVA: 0x1079890 Offset: 0x1078490 VA: 0x181079890'),
    ''
  );
  assert.equal(
    dumpdiff.cleanLine('\t// RVA: 0x2D3DD80 Offset: 0x2D3C980 VA: 0x182D3DD80 Slot: 12'),
    ''
  );
  assert.equal(
    dumpdiff.cleanLine('\t// RVA: -1 Offset: -1 Slot: 4'),
    ''
  );
  assert.equal(dumpdiff.cleanLine('\tpublic int hp; // 0x28'), '\tpublic int hp;');
  assert.equal(dumpdiff.cleanLine('\tpublic int value__; // 0x0'), '\tpublic int value__;');
  assert.equal(dumpdiff.cleanLine('\tpublic virtual void Tick() { } // Slot: 12'), '\tpublic virtual void Tick() { }');
  assert.equal(dumpdiff.cleanLine('\t// Slot: 12'), '');
  assert.equal(dumpdiff.cleanLine('public class Zombie // TypeDefIndex: 99'), 'public class Zombie');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-case1-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const oldDump = writeTempFile(tmpDir, 'old.cs', [
    '// Namespace: GameCore.HotUpdate.Battle.Logic',
    'public class Zombie // TypeDefIndex: 99',
    '{',
    '\t// Fields',
    '\tpublic int hp; // 0x28',
    '\tpublic float speed; // 0x0',
    '\t// Methods',
    '\t// RVA: 0x1001000 Offset: 0x1000000 VA: 0x181001000 Slot: 5',
    '\tpublic virtual void TakeDamage(int dmg) { } // Slot: 5',
    '\t/* GenericInstMethod :',
    '\t|',
    '\t|-RVA: 0x1079890 Offset: 0x1078490 VA: 0x181079890',
    '\t|-Zombie.Apply<int>',
    '\t*/',
    '}',
  ].join('\n'));

  const newDump = writeTempFile(tmpDir, 'new.cs', [
    '// Namespace: GameCore.HotUpdate.Battle.Logic',
    'public class Zombie // TypeDefIndex: 205',
    '{',
    '\t// Fields',
    '\tpublic int hp; // 0x30',
    '\tpublic float speed; // 0x4',
    '\t// Methods',
    '\t// RVA: 0x2009000 Offset: 0x2008000 VA: 0x182009000 Slot: 12',
    '\tpublic virtual void TakeDamage(int dmg) { } // Slot: 12',
    '\t/* GenericInstMethod :',
    '\t|',
    '\t|-RVA: 0x2999890 Offset: 0x2998490 VA: 0x182999890',
    '\t|-Zombie.Apply<int>',
    '\t*/',
    '}',
  ].join('\n'));

  const diff = dumpdiff.diffDumps(dumpdiff.parseDump(oldDump), dumpdiff.parseDump(newDump));
  assert.equal(diff.oldCount, 1);
  assert.equal(diff.newCount, 1);
  assert.deepEqual(diff.added, []);
  assert.deepEqual(diff.removed, []);
  assert.equal(Object.keys(diff.changed).length, 0);
});

test('用例 2：parseDump 识别嵌套类、状态机、闭包与泛型元数（零 #2 撞名）', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-case2-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dumpFile = writeTempFile(tmpDir, 'types.cs', [
    '// Namespace: ',
    'public static class TrapManager.TrapHudStatus // TypeDefIndex: 10050',
    '{',
    '\tpublic const int Armed = 0;',
    '\tpublic const int Prey = 1;',
    '}',
    '',
    '// Namespace: ',
    '[CompilerGenerated]',
    'private struct AwakenController.<PlayAsync>d__12 : IAsyncStateMachine // TypeDefIndex: 211',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
    '',
    '// Namespace: ',
    '[CompilerGenerated]',
    'private sealed class AwakenController.<>c // TypeDefIndex: 201',
    '{',
    '\tpublic static readonly AwakenController.<>c <>9; // 0x0',
    '}',
    '',
    '// Namespace: System',
    'public struct ValueTuple<T1> // TypeDefIndex: 500',
    '{',
    '\tpublic T1 Item1; // 0x0',
    '}',
    '',
    '// Namespace: System',
    'public struct ValueTuple<T1, T2> // TypeDefIndex: 501',
    '{',
    '\tpublic T1 Item1; // 0x0',
    '\tpublic T2 Item2; // 0x8',
    '}',
  ].join('\n'));

  const types = dumpdiff.parseDump(dumpFile);
  assert.ok(types.has('TrapManager.TrapHudStatus'), 'missing TrapManager.TrapHudStatus');
  assert.ok(types.has('AwakenController.<PlayAsync>d__12'), 'missing AwakenController.<PlayAsync>d__12');
  assert.ok(types.has('AwakenController.<>c'), 'missing AwakenController.<>c');
  assert.ok(types.has('System.ValueTuple`1'), 'missing System.ValueTuple`1');
  assert.ok(types.has('System.ValueTuple`2'), 'missing System.ValueTuple`2');

  const collisions = [...types.keys()].filter((k) => k.includes('#2'));
  assert.deepEqual(collisions, [], `Expected zero #2 collisions, got: ${collisions.join(', ')}`);
});

test('用例 3：resolveDumpType 支持 + 嵌套回退、点分嵌套回退，并在外层类不存在时返回 null', (t) => {
  const { resolveDumpType } = loadSigNorm();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-case3-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const dumpFile = writeTempFile(tmpDir, 'nested.cs', [
    '// Namespace: GameCore.HotUpdate.Battle.Logic',
    'public class TrapManager // TypeDefIndex: 10055',
    '{',
    '}',
    '',
    '// Namespace: ',
    'public static class TrapManager.TrapHudStatus // TypeDefIndex: 10050',
    '{',
    '\tpublic const int Armed = 0;',
    '}',
    '',
    '// Namespace: ',
    'public static class OrphanOuter.Status // TypeDefIndex: 10051',
    '{',
    '\tpublic const int Idle = 0;',
    '}',
  ].join('\n'));

  const types = dumpdiff.parseDump(dumpFile);

  const direct = resolveDumpType(types, 'TrapManager.TrapHudStatus');
  assert.ok(direct);
  assert.equal(direct.key, 'TrapManager.TrapHudStatus');

  const byPlus = resolveDumpType(types, 'GameCore.HotUpdate.Battle.Logic.TrapManager+TrapHudStatus');
  assert.ok(byPlus, 'Expected + nested lookup to resolve TrapManager.TrapHudStatus');
  assert.equal(byPlus.key, 'TrapManager.TrapHudStatus');

  const byDot = resolveDumpType(types, 'GameCore.HotUpdate.Battle.Logic.TrapManager.TrapHudStatus');
  assert.ok(byDot, 'Expected dot nested lookup to resolve TrapManager.TrapHudStatus');
  assert.equal(byDot.key, 'TrapManager.TrapHudStatus');

  assert.equal(
    resolveDumpType(types, 'GameCore.HotUpdate.Battle.Logic.OrphanOuter+Status'),
    null,
    'Must return null when outer type does not exist in typesMap'
  );
  assert.equal(
    resolveDumpType(types, 'GameCore.HotUpdate.Battle.Logic.OrphanOuter.Status'),
    null,
    'Must return null for dot fallback when outer type does not exist in typesMap'
  );
});

test('用例 4：normalizeSig 与 normalizeType 规范基础别名、IL2CPP 数组代理、泛型与嵌套类', () => {
  const { normalizeType, normalizeSig } = loadSigNorm();

  assert.equal(
    normalizeSig('(Il2CppStructArray<Int32> ids, out System.Single val = 1f)'),
    '(int[],out float)'
  );
  assert.equal(normalizeSig('()'), '()');
  assert.equal(normalizeSig(''), '()');
  assert.equal(
    normalizeSig('(ref System.Collections.Generic.List<System.Int32> items, in GameCore.HotUpdate.Battle.Logic.TrapManager+TrapHudStatus status, string sep = ",")'),
    '(ref List<int>,in TrapManager.TrapHudStatus,string)'
  );

  assert.equal(
    normalizeType('Il2CppReferenceArray<GameCore.HotUpdate.Battle.Logic.Furniture>'),
    'Furniture[]'
  );
  assert.equal(normalizeType('Il2CppStringArray'), 'string[]');
  assert.equal(normalizeType('Il2CppInterop.Runtime.InteropTypes.Arrays.Il2CppStringArray'), 'string[]');
  assert.equal(normalizeType('Il2CppStructArray<System.Int32>?'), 'int[]?');
  assert.equal(normalizeType('System.Collections.Generic.List<System.Int32>'), 'List<int>');
  assert.equal(normalizeType('GameCore.HotUpdate.Battle.Logic.TrapManager+TrapHudStatus'), 'TrapManager.TrapHudStatus');
  assert.equal(normalizeType('TrapManager.TrapHudStatus'), 'TrapManager.TrapHudStatus');

  const aliases = [
    ['System.Void', 'void'], ['Void', 'void'],
    ['System.Boolean', 'bool'], ['Boolean', 'bool'],
    ['System.Int32', 'int'], ['Int32', 'int'],
    ['System.Int64', 'long'], ['Int64', 'long'],
    ['System.Single', 'float'], ['Single', 'float'],
    ['System.Double', 'double'], ['Double', 'double'],
    ['System.String', 'string'], ['String', 'string'],
    ['System.Object', 'object'], ['Object', 'object'],
    ['System.Byte', 'byte'], ['Byte', 'byte'],
    ['System.SByte', 'sbyte'], ['SByte', 'sbyte'],
    ['System.Int16', 'short'], ['Int16', 'short'],
    ['System.UInt16', 'ushort'], ['UInt16', 'ushort'],
    ['System.UInt32', 'uint'], ['UInt32', 'uint'],
    ['System.UInt64', 'ulong'], ['UInt64', 'ulong'],
    ['System.Char', 'char'], ['Char', 'char'],
    ['System.Decimal', 'decimal'], ['Decimal', 'decimal'],
  ];
  for (const [input, expected] of aliases) {
    assert.equal(normalizeType(input), expected, `alias ${input} -> ${expected}`);
  }
});

test('用例 5：diffDumps 检出 newStateMachines 与 enumChanges，CLI --json/--md 落盘 UTF-8 无 BOM', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-case5-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const oldDump = writeTempFile(tmpDir, 'old.cs', [
    '// Namespace: GameCore.HotUpdate',
    'public class Foo // TypeDefIndex: 10',
    '{',
    '\tpublic void Run() { }',
    '}',
    '',
    '// Namespace: ',
    'public static class TrapManager.TrapHudStatus // TypeDefIndex: 11',
    '{',
    '\tpublic const int Armed = 0;',
    '\tpublic const int Prey = 1;',
    '\tpublic const int Halted = 3;',
    '}',
    '',
    '// Namespace: GameCore.HotUpdate',
    'public enum CompressFlavor // TypeDefIndex: 12',
    '{',
    '\tpublic int value__; // 0x0',
    '\tpublic const CompressFlavor Grain = 0;',
    '\tpublic const CompressFlavor Meat = 1;',
    '}',
  ].join('\n'));

  const newDump = writeTempFile(tmpDir, 'new.cs', [
    '// Namespace: GameCore.HotUpdate',
    'public class Foo // TypeDefIndex: 10',
    '{',
    '\tpublic void Run() { }',
    '}',
    '',
    '// Namespace: ',
    '[CompilerGenerated]',
    'private struct Foo.<Fire>d__9 : IAsyncStateMachine // TypeDefIndex: 13',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
    '',
    '// Namespace: ',
    'public static class TrapManager.TrapHudStatus // TypeDefIndex: 11',
    '{',
    '\tpublic const int Armed = 0;',
    '\tpublic const int Prey = 1;',
    '\tpublic const int Halted = 3;',
    '\tpublic const int PetCollecting = 4;',
    '}',
    '',
    '// Namespace: GameCore.HotUpdate',
    'public enum CompressFlavor // TypeDefIndex: 12',
    '{',
    '\tpublic int value__; // 0x0',
    '\tpublic const CompressFlavor Grain = 0;',
    '\tpublic const CompressFlavor Meat = 2;',
    '\tpublic const CompressFlavor Rat = 8;',
    '}',
  ].join('\n'));

  const diff = dumpdiff.diffDumps(dumpdiff.parseDump(oldDump), dumpdiff.parseDump(newDump));
  assert.ok(diff.added.includes('Foo.<Fire>d__9'));

  const fooChange = diff.changed['GameCore.HotUpdate.Foo'];
  assert.ok(fooChange, 'Foo must appear in changed when new nested state machine is added');
  assert.deepEqual(fooChange.newStateMachines, ['<Fire>d__9']);
  assert.deepEqual(fooChange.addedLines, []);
  assert.deepEqual(fooChange.removedLines, []);

  const trapChange = diff.changed['TrapManager.TrapHudStatus'];
  assert.ok(trapChange, 'TrapManager.TrapHudStatus must appear in changed');
  assert.deepEqual(trapChange.enumChanges.added, [{ name: 'PetCollecting', value: 4 }]);
  assert.deepEqual(trapChange.enumChanges.removed, []);
  assert.deepEqual(trapChange.enumChanges.valueChanged, []);

  const flavorChange = diff.changed['GameCore.HotUpdate.CompressFlavor'];
  assert.ok(flavorChange, 'CompressFlavor must appear in changed');
  assert.deepEqual(flavorChange.enumChanges.added, [{ name: 'Rat', value: 8 }]);
  assert.deepEqual(flavorChange.enumChanges.valueChanged, [{ name: 'Meat', oldValue: 1, newValue: 2 }]);

  const outJson = path.join(tmpDir, 'nested', 'out', 'diff_il2cpp.json');
  const outMd = path.join(tmpDir, 'nested', 'out', 'diff_il2cpp.md');
  const res = spawnSync(process.execPath, [dumpdiffPath, oldDump, newDump, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(res.status, 0, `CLI exited ${res.status}\nstderr:\n${res.stderr}`);
  assert.ok(fs.existsSync(outJson), 'JSON output must be created');
  assert.ok(fs.existsSync(outMd), 'MD output must be created');

  const jsonText = assertNoUtf8Bom(outJson);
  const mdText = assertNoUtf8Bom(outMd);
  const parsed = JSON.parse(jsonText);
  assert.equal(parsed.oldCount, 3);
  assert.equal(parsed.newCount, 4);
  assert.deepEqual(parsed.changed['GameCore.HotUpdate.Foo'].newStateMachines, ['<Fire>d__9']);
  assert.deepEqual(parsed.changed['TrapManager.TrapHudStatus'].enumChanges.added, [
    { name: 'PetCollecting', value: 4 },
  ]);
  assert.match(mdText, /TrapManager\.TrapHudStatus/);
  assert.match(mdText, /<Fire>d__9/);

  const stdoutRes = spawnSync(process.execPath, [dumpdiffPath, oldDump, newDump, 'Foo'], {
    encoding: 'utf8',
  });
  assert.equal(stdoutRes.status, 0, `CLI stdout mode exited ${stdoutRes.status}\nstderr:\n${stdoutRes.stderr}`);
  assert.match(stdoutRes.stdout, /OLD types=3\s+NEW types=4/);
  assert.match(stdoutRes.stdout, /==== FOCUS ====/);
  assert.match(stdoutRes.stdout, /## GameCore\.HotUpdate\.Foo: CHANGED/);
});

test('用例 6：真实 gamekb dump.cs 可查到 TrapManager.TrapHudStatus 且 #2 撞名总数 < 20', () => {
  assert.ok(fs.existsSync(realDumpPath), `Missing real dump fixture: ${realDumpPath}`);
  const types = dumpdiff.parseDump(realDumpPath);

  assert.ok(types.has('TrapManager.TrapHudStatus'), 'Real dump must contain TrapManager.TrapHudStatus');
  const hash2Count = [...types.keys()].filter((k) => k.includes('#2')).length;
  assert.ok(hash2Count < 20, `Expected #2 collision count < 20, got ${hash2Count}`);
});

test('用例 7（Fix Round 1 回归）：@image 与泛型嵌套外层状态机归属、<where>d__1、泛型点分嵌套与内层 Object 保真', (t) => {
  const { normalizeType, normalizeSig, resolveDumpType } = loadSigNorm();
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-r1-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // Important #3: 5 real namespaces, generic outer + dotted nested, inner +Object stays Object, tab in param, dotted generic resolveDumpType
  assert.equal(normalizeType('AmbientAnimal.AmbientAnimalPen'), 'AmbientAnimalPen');
  assert.equal(normalizeType('AOT.MonoPInvokeCallbackAttribute'), 'MonoPInvokeCallbackAttribute');
  assert.equal(normalizeType('FMODUnityResonance.FmodResonanceAudio'), 'FmodResonanceAudio');
  assert.equal(normalizeType('FXTools.EffectCtrl'), 'EffectCtrl');
  assert.equal(normalizeType('VLB_Samples.Rotater'), 'Rotater');
  assert.equal(normalizeType('System.Collections.Generic.List<System.Int32>.Enumerator'), 'List<int>.Enumerator');
  assert.equal(normalizeType('List<System.Int32>.Enumerator'), 'List<int>.Enumerator');
  assert.equal(normalizeType('GameCore.HotUpdate.Foo+Object'), 'Foo.Object');
  assert.equal(normalizeSig('(System.Int32\tx, out System.Single\ty)'), '(int,out float)');

  const genMap = new Map([
    ['System.Collections.Generic.List`1', { key: 'System.Collections.Generic.List`1' }],
    ['List.Enumerator`1', { key: 'List.Enumerator`1' }],
  ]);
  assert.equal(
    resolveDumpType(genMap, 'System.Collections.Generic.List`1.Enumerator')?.key,
    'List.Enumerator`1'
  );

  // Important #1 & #2 + Minors: @image & Concat._Concat`1 state machine attribution, <where>d__1, generic const enum, negative hex, {}
  const oldDump = writeTempFile(tmpDir, 'old.cs', [
    '// Image 0: UniTask.Linq.dll - 0',
    '// Image 1: R3.dll - 100',
    '',
    '// Namespace:',
    'private class Concat._Concat<T> // TypeDefIndex: 10',
    '{}',
    '// Namespace: GameCore.HotUpdate',
    'public class Query // TypeDefIndex: 11',
    '{',
    '}',
    '// Namespace:',
    'public enum KeyCollisionBehavior<TKey, TValue> // TypeDefIndex: 12',
    '{',
    '\tpublic int value__; // 0x0',
    '\tpublic const ImmutableDictionary.KeyCollisionBehavior<TKey, TValue> SetValue = 0;',
    '\tpublic const ImmutableDictionary.KeyCollisionBehavior<TKey, TValue> NegHex = -0x10;',
    '}',
    '// Namespace:',
    'private class Concat._Concat<T> // TypeDefIndex: 110',
    '{',
    '}',
  ].join('\n'));

  const newDump = writeTempFile(tmpDir, 'new.cs', [
    '// Image 0: UniTask.Linq.dll - 0',
    '// Image 1: R3.dll - 100',
    '',
    '// Namespace:',
    'private class Concat._Concat<T> // TypeDefIndex: 10',
    '{}',
    '// Namespace: GameCore.HotUpdate',
    'public class Query // TypeDefIndex: 11',
    '{',
    '}',
    '// Namespace:',
    'private struct Query.<where>d__1 : IAsyncStateMachine // TypeDefIndex: 13',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
    '// Namespace:',
    'public enum KeyCollisionBehavior<TKey, TValue> // TypeDefIndex: 12',
    '{',
    '\tpublic int value__; // 0x0',
    '\tpublic const ImmutableDictionary.KeyCollisionBehavior<TKey, TValue> SetValue = 0;',
    '\tpublic const ImmutableDictionary.KeyCollisionBehavior<TKey, TValue> NegHex = -0x20;',
    '\tpublic const ImmutableDictionary.KeyCollisionBehavior<TKey, TValue> Ignore = 1;',
    '}',
    '// Namespace:',
    'private class Concat._Concat<T> // TypeDefIndex: 110',
    '{',
    '}',
    '// Namespace:',
    'private struct Concat._Concat.<MoveNext>d__5<T> : IAsyncStateMachine // TypeDefIndex: 111',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
  ].join('\n'));

  const oldTypes = dumpdiff.parseDump(oldDump);
  const newTypes = dumpdiff.parseDump(newDump);
  assert.ok(newTypes.has('Query.<where>d__1'), 'DECL_RE must not truncate <where>d__1');
  assert.ok(oldTypes.has('Concat._Concat`1@R3.dll'), 'Cross-image duplicate must keep @R3.dll key');

  const diff = dumpdiff.diffDumps(oldTypes, newTypes);
  assert.deepEqual(diff.changed['GameCore.HotUpdate.Query']?.newStateMachines, ['<where>d__1']);
  assert.deepEqual(diff.changed['Concat._Concat`1@R3.dll']?.newStateMachines, ['<MoveNext>d__5`1']);
  assert.deepEqual(diff.changed['KeyCollisionBehavior`2']?.enumChanges.added, [{ name: 'Ignore', value: 1 }]);
  assert.deepEqual(diff.changed['KeyCollisionBehavior`2']?.enumChanges.valueChanged, [
    { name: 'NegHex', oldValue: -16, newValue: -32 },
  ]);
});

test('用例 8（Fix Round 2 回归）：跨 DLL 多元数与同 DLL 泛型/非泛型同名兄弟状态机精准归属（零误归属）', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-r2-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const oldDump = writeTempFile(tmpDir, 'old.cs', [
    '// Image 0: R3.dll - 0',
    '// Image 1: UniTask.Linq.dll - 100',
    '// Image 2: System.Collections.Immutable.dll - 200',
    '',
    '// Namespace:',
    'private sealed class CombineLatest._CombineLatest<T> // TypeDefIndex: 10',
    '{',
    '\tpublic void Dispose() { }',
    '}',
    '// Namespace:',
    'private class CombineLatest._CombineLatest<T1, T2, TResult> // TypeDefIndex: 110',
    '{',
    '\t[AsyncStateMachine(typeof(CombineLatest._CombineLatest.<DisposeAsync>d__27<T1, T2, TResult>))]',
    '\tpublic void DisposeAsync() { }',
    '}',
    '// Namespace:',
    'private class CombineLatest._CombineLatest<T1, T2, T3, TResult> // TypeDefIndex: 111',
    '{',
    '\t[AsyncStateMachine(typeof(CombineLatest._CombineLatest.<DisposeAsync>d__29<T1, T2, T3, TResult>))]',
    '\tpublic void DisposeAsync() { }',
    '}',
    '// Namespace: System.Collections.Immutable',
    'public static class ImmutableDictionary // TypeDefIndex: 210',
    '{',
    '\t[IteratorStateMachine(typeof(ImmutableDictionary.<Enumerate>d__40))]',
    '\tpublic static void Enumerate() { }',
    '}',
    '// Namespace: System.Collections.Immutable',
    'public sealed class ImmutableDictionary<TKey, TValue> // TypeDefIndex: 211',
    '{',
    '\t[IteratorStateMachine(typeof(ImmutableDictionary.<get_Keys>d__25<TKey, TValue>))]',
    '\tpublic void get_Keys() { }',
    '\t[IteratorStateMachine(typeof(ImmutableDictionary.<Enumerate>d__4))]',
    '\tpublic void EnumerateOne() { }',
    '}',
  ].join('\n'));

  const newDump = writeTempFile(tmpDir, 'new.cs', [
    fs.readFileSync(oldDump, 'utf8'),
    '// Namespace:',
    'private struct CombineLatest._CombineLatest.<DisposeAsync>d__27<T1, T2, TResult> : IAsyncStateMachine // TypeDefIndex: 112',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
    '// Namespace:',
    'private struct CombineLatest._CombineLatest.<DisposeAsync>d__29<T1, T2, T3, TResult> : IAsyncStateMachine // TypeDefIndex: 113',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
    '// Namespace:',
    'private sealed class ImmutableDictionary.<get_Keys>d__25<TKey, TValue> : IEnumerator<TKey> // TypeDefIndex: 212',
    '{',
    '\tprivate int <>1__state; // 0x0',
    '}',
    '// Namespace:',
    'private sealed class ImmutableDictionary.<Enumerate>d__4 : IEnumerator // TypeDefIndex: 213',
    '{',
    '\tprivate int <>1__state; // 0x0',
    '}',
  ].join('\n'));

  const diff = dumpdiff.diffDumps(dumpdiff.parseDump(oldDump), dumpdiff.parseDump(newDump));

  assert.equal(diff.changed['CombineLatest._CombineLatest`1'], undefined, 'R3.dll sibling must NOT receive UniTask.Linq state machines');
  assert.deepEqual(diff.changed['CombineLatest._CombineLatest`3']?.newStateMachines, ['<DisposeAsync>d__27`3']);
  assert.deepEqual(diff.changed['CombineLatest._CombineLatest`4']?.newStateMachines, ['<DisposeAsync>d__29`4']);

  assert.equal(
    diff.changed['System.Collections.Immutable.ImmutableDictionary'],
    undefined,
    'Non-generic ImmutableDictionary (with d__40) must NOT receive d__25`2 or d__4'
  );
  assert.deepEqual(
    diff.changed['System.Collections.Immutable.ImmutableDictionary`2']?.newStateMachines,
    ['<Enumerate>d__4', '<get_Keys>d__25`2']
  );
});

test('用例 9（P1-7 回归）：过滤本地函数/lambda 闭包噪音（<*>g__/*b__/DisplayClass 及紧邻 [CompilerGenerated]），严格保留 <*>d__* 状态机与 k__BackingField', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dumpdiff-p17-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  const oldDump = writeTempFile(tmpDir, 'old.cs', [
    '// Namespace: GameCore.HotUpdate',
    'public class ClosureOnlyShift // TypeDefIndex: 10',
    '{',
    '\tpublic void RealMethod() { }',
    '\t[CompilerGenerated]',
    '\tinternal static int <Calc>g__Add|143_0(int x, ref ClosureOnlyShift.<>c__DisplayClass143_0 ) { }',
    '\t[CompilerGenerated]',
    '\tprivate void <Run>b__12_0() { }',
    '}',
    '',
    '// Namespace: GameCore.HotUpdate',
    'public class SaveWithStateMachine // TypeDefIndex: 11',
    '{',
    '\t[CompilerGenerated]',
    '\tinternal static void <Load>g__Helper|10_0(ref SaveWithStateMachine.<>c__DisplayClass10_0 ) { }',
    '\tpublic void Save() { }',
    '}',
  ].join('\n'));

  const newDump = writeTempFile(tmpDir, 'new.cs', [
    '// Namespace: GameCore.HotUpdate',
    'public class ClosureOnlyShift // TypeDefIndex: 10',
    '{',
    '\tpublic void RealMethod() { }',
    '\t[CompilerGenerated]',
    '\tinternal static int <Calc>g__Add|147_0(int x, ref ClosureOnlyShift.<>c__DisplayClass147_0 ) { }',
    '\t[CompilerGenerated]',
    '\tprivate void <Run>b__15_0() { }',
    '}',
    '',
    '// Namespace: GameCore.HotUpdate',
    'public class SaveWithStateMachine // TypeDefIndex: 11',
    '{',
    '\t[CompilerGenerated]',
    '\tprivate int <NewProp>k__BackingField;',
    '\tpublic int NewProp { get; set; }',
    '\t[CompilerGenerated]',
    '\tinternal static void <Load>g__Helper|18_0(ref SaveWithStateMachine.<>c__DisplayClass18_0 ) { }',
    '\t[AsyncStateMachine(typeof(SaveWithStateMachine.<SaveAsync>d__22))]',
    '\tpublic void SaveAsync() { }',
    '\tpublic void Save() { }',
    '}',
    '',
    '// Namespace: ',
    '[CompilerGenerated]',
    'private struct SaveWithStateMachine.<SaveAsync>d__22 : IAsyncStateMachine // TypeDefIndex: 12',
    '{',
    '\tpublic int <>1__state; // 0x0',
    '}',
  ].join('\n'));

  const diff = dumpdiff.diffDumps(dumpdiff.parseDump(oldDump), dumpdiff.parseDump(newDump));
  assert.equal(diff.changed['GameCore.HotUpdate.ClosureOnlyShift'], undefined, 'closure/lambda-only shift must produce 0 member diff');

  const smChg = diff.changed['GameCore.HotUpdate.SaveWithStateMachine'];
  assert.ok(smChg, 'SaveWithStateMachine must be in changed');
  assert.deepEqual(smChg.removedLines, [], 'closure index shift must NOT leak into removedLines');
  assert.ok(smChg.addedLines.some((l) => l.includes('NewProp { get; set; }')), 'real property must be preserved');
  assert.ok(smChg.addedLines.some((l) => l.includes('<NewProp>k__BackingField')), 'k__BackingField must be preserved');
  assert.ok(smChg.addedLines.some((l) => l.includes('<SaveAsync>d__22')), 'state machine attribute must be preserved');
  assert.equal(smChg.addedLines.some((l) => /g__|b__|<>c__DisplayClass/.test(l)), false, 'closure/lambda lines must be filtered out');
  assert.deepEqual(smChg.newStateMachines, ['<SaveAsync>d__22'], 'newStateMachines tracking must be strictly preserved');
});
