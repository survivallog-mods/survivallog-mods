'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../../..');
const suiteRoot = path.resolve(__dirname, '../../..');
const probeDir = path.join(suiteRoot, 'SurvivalLog.ConfigDumpProbe');
const pluginPath = path.join(probeDir, 'ConfigDumpProbePlugin.cs');
const dllPath = path.join(probeDir, 'bin', 'Release', 'SurvivalLog.ConfigDumpProbe.dll');
const dotnetExe = path.join(repoRoot, 'sdk', 'dotnet', 'dotnet.exe');

const src = fs.readFileSync(pluginPath, 'utf8');

test('源码不超过 500 行工程上限', () => {
  const lines = src.split(/\r?\n/).length;
  assert.ok(lines <= 500, `ConfigDumpProbePlugin.cs 行数=${lines} 超过 500`);
});

test('不再硬编码 MakeGenericMethod(typeof(int))，支持动态 keyType', () => {
  assert.equal(
    /MakeGenericMethod\s*\(\s*typeof\s*\(\s*int\s*\)/.test(src),
    false,
    '不应硬编码 MakeGenericMethod(typeof(int), ...)'
  );
  assert.match(src, /MakeGenericMethod\s*\(\s*keyType\s*,\s*rowType\s*\)/);
});

test('包含按 rowType 去重（优先 int/string 键，排除 ValueTuple 等复合键二级字典）', () => {
  assert.match(src, /ValueTuple/, '必须显式识别并跳过 ValueTuple 复合键');
  assert.match(src, /Dictionary<\s*Type\s*,/, '必须按 rowType (Type) 建立去重表');
  assert.match(src, /typeof\s*\(\s*int\s*\)/);
  assert.match(src, /typeof\s*\(\s*string\s*\)/);
});

test('过滤 Il2CppObjectBase、Il2CppSystem.Object、索引器及 *_k__BackingField 重复列', () => {
  assert.match(src, /typeof\s*\(\s*Il2CppObjectBase\s*\)/);
  assert.match(src, /typeof\s*\(\s*Il2CppSystem\.Object\s*\)/);
  assert.match(src, /GetIndexParameters\s*\(\s*\)/);
  assert.match(src, /_k__BackingField/);
});

test('写出 keyType 与安全 _key，且 columns 排除 "_key"', () => {
  assert.match(src, /keyType\s*=/);
  assert.match(src, /\[\s*"_key"\s*\]/);
  assert.match(src, /ValueToJson\s*\([^;]*_key/);
  assert.match(src, /!=\s*"_key"|!==\s*"_key"/);
});

test('单表枚举、JsonSerializer.Serialize 与 WriteAllText 均包裹在单表 try/catch 内', () => {
  const dumpStart = src.indexOf('private void DumpAll');
  const dumpEnd = src.indexOf('private static string Sha256File');
  assert.ok(dumpStart !== -1 && dumpEnd > dumpStart, '未找到 DumpAll 方法');
  const dumpBody = src.slice(dumpStart, dumpEnd);

  const loopIdx = dumpBody.indexOf('foreach');
  assert.ok(loopIdx !== -1, 'DumpAll 中未找到 foreach');
  const loopBody = dumpBody.slice(loopIdx);

  const tryIdx = loopBody.indexOf('try');
  const enumIdx = loopBody.indexOf('EnumerateRows');
  const serIdx = loopBody.indexOf('JsonSerializer.Serialize');
  const writeIdx = loopBody.indexOf('WriteAllText');
  const catchIdx = loopBody.lastIndexOf('catch', loopBody.indexOf('_index.json'));

  assert.ok(tryIdx !== -1, '单表循环缺少 try');
  assert.ok(catchIdx > tryIdx, '单表循环缺少 catch');
  assert.ok(enumIdx > tryIdx && enumIdx < catchIdx, 'EnumerateRows 必须在单表 try/catch 内');
  assert.ok(serIdx > tryIdx && serIdx < catchIdx, 'JsonSerializer.Serialize 必须在单表 try/catch 内');
  assert.ok(writeIdx > tryIdx && writeIdx < catchIdx, 'File.WriteAllText 必须在单表 try/catch 内');
  assert.match(loopBody.slice(catchIdx, loopBody.indexOf('_index.json')), /_degraded\.Add/);
});

test('dotnet build -c Release 零错误编译并生成 SurvivalLog.ConfigDumpProbe.dll', () => {
  assert.ok(fs.existsSync(dotnetExe), `未找到便携 dotnet: ${dotnetExe}`);
  const out = execFileSync(dotnetExe, ['build', probeDir, '-c', 'Release'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  assert.ok(fs.existsSync(dllPath), `编译产物不存在: ${dllPath}\n${out}`);
  assert.ok(fs.statSync(dllPath).size > 0, '编译产物为空文件');
});
