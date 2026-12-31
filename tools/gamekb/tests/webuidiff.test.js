'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const toolsDir = path.resolve(__dirname, '..');
const repoRoot = path.resolve(__dirname, '../../../..');
const helpersPath = path.join(toolsDir, 'lib', 'fs_helpers.js');
const webuidiffPath = path.join(toolsDir, 'webuidiff.js');
const realWebuiDir = path.join(repoRoot, 'gamekb', '2026-12-25_27649819', 'webui');

function mkTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTmp(base, rel, content) {
  const full = path.join(base, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
}

function assertNoBom(filePath) {
  const buf = fs.readFileSync(filePath);
  const hasBom = buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf;
  assert.equal(hasBom, false, `${filePath} must be UTF-8 without BOM`);
  return buf.toString('utf8');
}

// ===== lib/fs_helpers.js tests =====

test('fs_helpers: writeUtf8/writeJson/readJson/sha256File/walkFiles', (t) => {
  const h = require(helpersPath);
  const tmp = mkTmp(t, 'fshelpers-io-');

  const txtFile = path.join(tmp, 'nested', 'a.txt');
  h.writeUtf8(txtFile, '\uFEFFhello 中文\n');
  assert.equal(assertNoBom(txtFile), 'hello 中文\n');

  const jsonFile = path.join(tmp, 'nested', 'b.json');
  h.writeJson(jsonFile, { ok: true, n: 42 });
  const raw = assertNoBom(jsonFile);
  assert.ok(raw.endsWith('\n'));
  assert.deepEqual(h.readJson(jsonFile), { ok: true, n: 42 });

  // readJson tolerates UTF-8 BOM
  const bomJson = path.join(tmp, 'bom.json');
  fs.writeFileSync(bomJson, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('{"bom":1}', 'utf8')]));
  assert.deepEqual(h.readJson(bomJson), { bom: 1 });

  // sha256File returns lowercase 64-char hex
  const hash = h.sha256File(txtFile);
  assert.match(hash, /^[0-9a-f]{64}$/);

  // walkFiles returns sorted forward-slash relative paths & supports skipDirs
  writeTmp(tmp, 'walk/z.txt', 'z');
  writeTmp(tmp, 'walk/a/b.txt', 'b');
  writeTmp(tmp, 'walk/examples/skip.txt', 'skip');
  writeTmp(tmp, 'walk/sub/examples/also_skip.txt', 'skip2');
  assert.deepEqual(
    h.walkFiles(path.join(tmp, 'walk'), { skipDirs: ['examples'] }),
    ['a/b.txt', 'z.txt']
  );
  assert.deepEqual(h.walkFiles(path.join(tmp, 'nonexistent')), []);
});

test('fs_helpers: parseSemVer & compareSemVer numerical ordering', () => {
  const h = require(helpersPath);
  assert.deepEqual(h.parseSemVer('v1.14.1'), { major: 1, minor: 14, patch: 1 });
  assert.deepEqual(h.parseSemVer('1.9.0'), { major: 1, minor: 9, patch: 0 });
  assert.deepEqual(h.parseSemVer('release_v2.0.10_rc1'), { major: 2, minor: 0, patch: 10 });
  assert.equal(h.parseSemVer('no-version-here'), null);
  assert.equal(h.parseSemVer(null), null);

  assert.ok(h.compareSemVer('v1.14.1', 'v1.9.0') > 0);
  assert.ok(h.compareSemVer('v1.9.0', 'v1.14.1') < 0);
  assert.equal(h.compareSemVer('v1.9.0', '1.9.0'), 0);

  const sorted = ['v1.9.0', 'v1.14.1', 'v1.2.3', 'v1.14.0', 'v2.0.0'].sort(h.compareSemVer);
  assert.deepEqual(sorted, ['v1.2.3', 'v1.9.0', 'v1.14.0', 'v1.14.1', 'v2.0.0']);
});

test('fs_helpers: parseCsproj handles default glob, external Include/Exclude, Remove, ModShared, EmbeddedResource', (t) => {
  const h = require(helpersPath);
  const tmp = mkTmp(t, 'fshelpers-csproj-');

  writeTmp(tmp, 'DefenseShared/ModDevices.cs', 'class A {}');
  writeTmp(tmp, 'DefenseShared/ModDevices.Tests.cs', 'class T {}');
  writeTmp(tmp, 'ExpandShared/Sub/Deep.cs', 'class D {}');
  writeTmp(tmp, 'ExpandShared/obj/SkipMe.cs', 'class SkipObj {}');
  writeTmp(tmp, 'ExpandShared/bin/SkipBin.cs', 'class SkipBin {}');
  writeTmp(tmp, 'ModShared/BagTableRw.cs', 'class M {}');
  writeTmp(tmp, 'MyMod/Plugin.cs', 'class P {}');
  writeTmp(tmp, 'MyMod/DisabledFeat.cs', 'class DF {}');
  writeTmp(tmp, 'MyMod/design-proto/Spike.cs', 'class S {}');
  writeTmp(tmp, 'MyMod/tests/Unit.cs', 'class U {}');
  writeTmp(tmp, 'MyMod/obj/Gen.cs', 'class O {}');
  writeTmp(tmp, 'MyMod/bin/Out.cs', 'class B {}');
  writeTmp(tmp, 'MyMod/panel.js', 'console.log(1);');
  writeTmp(tmp, 'MyMod/panel.css', 'body{}');
  writeTmp(tmp, 'MyMod/Resources/my_icon.png', Buffer.from([137, 80, 78, 71]));
  writeTmp(tmp, 'MyMod/Resources/Sub/nested_icon.png', Buffer.from([137, 80, 78, 71]));
  writeTmp(tmp, 'MyMod/modcenter.json', '{}');

  const csproj = writeTmp(tmp, 'MyMod/MyMod.csproj', `
<Project Sdk="Microsoft.NET.Sdk">
  <!-- <Compile Include="commented_out.cs" /> -->
  <ItemGroup>
    <Compile Include="../DefenseShared/*.cs" Exclude="../DefenseShared/*.Tests.cs" />
    <Compile Include="../ExpandShared/**/*.cs" />
    <Compile Include="../ModShared/BagTableRw.cs" />
    <Compile Remove="DisabledFeat.cs" />
    <Compile Remove="design-proto/**" />
    <Compile Remove="tests/**" />
  </ItemGroup>
  <ItemGroup>
    <EmbeddedResource Include="modcenter.json" />
    <EmbeddedResource Include="panel.js" LogicalName="MyMod.panel.js" />
    <EmbeddedResource Include="panel.css" />
    <EmbeddedResource Include="Resources\\my_icon.png" />
    <EmbeddedResource Include="Resources\\Sub\\nested_icon.png" />
  </ItemGroup>
</Project>`);

  const res = h.parseCsproj(csproj);
  const baseNames = (arr) => arr.map((f) => path.basename(f)).sort();

  assert.deepEqual(baseNames(res.compileFiles), ['Deep.cs', 'ModDevices.cs', 'Plugin.cs']);
  assert.deepEqual(baseNames(res.disabledFiles), ['DisabledFeat.cs']);
  assert.deepEqual(baseNames(res.embeddedWebFiles), ['panel.css', 'panel.js']);
  assert.deepEqual(res.embeddedResourcePngs, ['my_icon.png', 'nested_icon.png']);
  assert.equal(res.usesModShared, true);
  assert.equal(res.modSharedFiles.length, 1);
  assert.ok(res.modSharedFiles[0].replace(/\\/g, '/').endsWith('ModShared/BagTableRw.cs'));
});

test('fs_helpers: parseCsproj smoke on real RedAlertTowers and CabinetEverywhere csproj', () => {
  const h = require(helpersPath);
  const raProj = path.join(repoRoot, 'RedAlertTowers', 'SurvivalLog.RedAlertTowers', 'SurvivalLog.RedAlertTowers.csproj');
  const ceProj = path.join(repoRoot, 'CabinetEverywhere', 'SurvivalLog.CabinetEverywhere', 'SurvivalLog.CabinetEverywhere.csproj');
  if (fs.existsSync(raProj)) {
    const ra = h.parseCsproj(raProj);
    assert.equal(ra.usesModShared, true);
    assert.ok(ra.disabledFiles.some((f) => path.basename(f) === 'PrismHitSound.cs'));
    assert.ok(!ra.compileFiles.some((f) => path.basename(f) === 'PrismHitSound.cs'));
    assert.ok(!ra.compileFiles.some((f) => /ModShared[\\/]/i.test(f)));
    assert.ok(!ra.compileFiles.some((f) => f.endsWith('.Tests.cs')));
    assert.ok(ra.embeddedResourcePngs.includes('eg_tesla_coil.png'));
    assert.ok(ra.embeddedResourcePngs.includes('ra_nuclear_reactor.png'));
  }
  if (fs.existsSync(ceProj)) {
    const ce = h.parseCsproj(ceProj);
    assert.equal(ce.usesModShared, true);
    assert.equal(ce.disabledFiles.length, 0, 'design-proto/** must not be reported as disabledFiles');
    assert.ok(ce.embeddedWebFiles.some((f) => path.basename(f) === 'railui.page.js'));
    assert.ok(ce.embeddedWebFiles.some((f) => path.basename(f) === 'railui.css'));
  }
});

// ===== webuidiff.js tests =====

test('webuidiff: groups Root / UI/<PageDir> / assets and filters Res/ excludeIcons case-insensitively', (t) => {
  const { diffWebui } = require(webuidiffPath);
  const oldDir = mkTmp(t, 'webui-old-');
  const newDir = mkTmp(t, 'webui-new-');

  // Root files
  writeTmp(oldDir, 'Root.html', '<html><script>function initRoot(a) {}</script></html>');
  writeTmp(newDir, 'Root.html', '<html><script>function initRoot(a, b) {}</script></html>');
  writeTmp(oldDir, 'webui-core.js', 'window.syncCore = function(x) { return x; };\n');
  writeTmp(newDir, 'webui-core.js', 'window.syncCore = function(x) { return x; };\n');

  // UI pages: one unchanged, one modified, one removed, one added
  writeTmp(oldDir, 'UI/SamePage/SamePage.html', '<div>same</div>');
  writeTmp(newDir, 'UI/SamePage/SamePage.html', '<div>same</div>');
  writeTmp(oldDir, 'UI/OldPage/OldPage.html', '<div>old</div>');
  writeTmp(newDir, 'UI/NewPage/NewPage.html', '<script>const el = document.querySelector("#brand-new");</script>');

  writeTmp(oldDir, 'UI/MaterialRack/MaterialRack.html', [
    '<script>',
    'const existing = document.querySelector(".rack-root");',
    'const oldH = box.offsetHeight;',
    'function renderRack(a) { return a; }',
    '</script>',
  ].join('\n'));
  writeTmp(newDir, 'UI/MaterialRack/MaterialRack.html', [
    '<script>',
    'const existing = document.querySelector(".rack-root");',
    'const oldH = box.offsetHeight;',
    'document.body.style.zoom = 0.85;',
    'const _fit = createViewportFit({ needFit: true, cartLock: false });',
    'const w = el.offsetWidth;',
    'const badge = document.querySelector(".new-rack-badge");',
    'const title = document.getElementById("rack-title");',
    'function renderRack(a, b) { return a + b; }',
    'window.rackRefresh = function(id) {};',
    '</script>',
  ].join('\n'));

  // Assets: Res/ and fonts/ (binary content change should be skipped; excludeIcons filters Res/ only)
  writeTmp(oldDir, 'Res/Item/icon_same.png', Buffer.from([1, 2, 3]));
  writeTmp(newDir, 'Res/Item/icon_same.png', Buffer.from([9, 9, 9]));
  writeTmp(oldDir, 'Res/Item/icon_removed.png', Buffer.from([1]));
  writeTmp(newDir, 'Res/Item/icon_added.png', Buffer.from([2]));
  writeTmp(newDir, 'Res/Item/eg_tesla_coil.png', Buffer.from([3]));
  writeTmp(newDir, 'fonts/newfont.woff2', Buffer.from([4]));

  const diff = diffWebui(oldDir, newDir, { excludeIcons: new Set(['EG_TESLA_COIL.PNG']) });

  assert.equal(diff.baselineMissing, false);
  assert.equal(diff.root.changed, true);
  assert.equal(diff.root.nonWhitespaceChanged, true);
  assert.deepEqual(diff.root.files, ['Root.html']);
  assert.ok(diff.root.changedGlobals.some((g) => g.name === 'initRoot' && g.oldArity === 1 && g.newArity === 2));

  assert.deepEqual(diff.pages.added, ['NewPage']);
  assert.deepEqual(diff.pages.removed, ['OldPage']);
  assert.deepEqual(Object.keys(diff.pages.changed), ['MaterialRack']);

  const mr = diff.pages.changed.MaterialRack;
  assert.equal(mr.nonWhitespaceChanged, true);
  assert.deepEqual(mr.files, ['UI/MaterialRack/MaterialRack.html']);

  // zoomHits captures newly added/modified lines only (NOT unchanged offsetHeight line)
  const hitKeywords = mr.zoomHits.map((h) => h.keyword);
  assert.ok(hitKeywords.includes('body.style.zoom'));
  assert.ok(hitKeywords.includes('createViewportFit'));
  assert.ok(hitKeywords.includes('offsetWidth'));
  assert.ok(!hitKeywords.includes('offsetHeight'), 'unchanged line must not trigger zoomHits');

  // addedDomQueries captures new selectors, NOT existing ".rack-root"
  const selectors = mr.addedDomQueries.map((q) => q.selector);
  assert.ok(selectors.includes('.new-rack-badge'));
  assert.ok(selectors.includes('rack-title'));
  assert.ok(!selectors.includes('.rack-root'));

  // changedGlobals captures arity change and new window.foo global
  assert.ok(mr.changedGlobals.some((g) => g.name === 'renderRack' && g.oldArity === 1 && g.newArity === 2));
  assert.ok(mr.changedGlobals.some((g) => g.name === 'rackRefresh' && g.kind === 'added' && g.newArity === 1));

  // assets: binary same-path edit ignored; excluded Res icon ignored
  assert.deepEqual(diff.assets.added, ['Res/Item/icon_added.png', 'fonts/newfont.woff2']);
  assert.deepEqual(diff.assets.removed, ['Res/Item/icon_removed.png']);
});

test('webuidiff: whitespace-only changes set nonWhitespaceChanged=false', (t) => {
  const { diffWebui } = require(webuidiffPath);
  const oldDir = mkTmp(t, 'webui-ws-old-');
  const newDir = mkTmp(t, 'webui-ws-new-');

  writeTmp(oldDir, 'webui-common.css', '.a { color: red; }\n');
  writeTmp(newDir, 'webui-common.css', '.a  {\r\n  color: red;\r\n}\r\n');
  writeTmp(oldDir, 'UI/ShopUI/ShopUI.js', 'function foo(a) { return a; }\n');
  writeTmp(newDir, 'UI/ShopUI/ShopUI.js', 'function foo(a) {\r\n    return a;\r\n}\r\n');

  const diff = diffWebui(oldDir, newDir);
  assert.equal(diff.root.changed, true);
  assert.equal(diff.root.nonWhitespaceChanged, false);
  assert.equal(diff.pages.changed.ShopUI.nonWhitespaceChanged, false);
});

test('webuidiff: empty baseline ("" or nonexistent) exits 0 with baselineMissing=true and UTF-8 no BOM', (t) => {
  const { diffWebui } = require(webuidiffPath);
  const tmp = mkTmp(t, 'webui-emptybase-');
  const newDir = path.join(tmp, 'new');
  writeTmp(newDir, 'Root.html', '<html></html>');
  writeTmp(newDir, 'UI/ShopUI/ShopUI.html', '<div></div>');

  const d1 = diffWebui('', newDir);
  assert.equal(d1.baselineMissing, true);
  assert.equal(d1.root.changed, false);
  assert.deepEqual(d1.pages.added, []);

  const d2 = diffWebui(path.join(tmp, 'does-not-exist'), newDir);
  assert.equal(d2.baselineMissing, true);

  // CLI check with empty string oldDir
  const outJson = path.join(tmp, 'out', 'webui.json');
  const outMd = path.join(tmp, 'out', 'webui.md');
  const r = spawnSync(process.execPath, [webuidiffPath, '', newDir, '--json', outJson, '--md', outMd], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, `expected exit 0, stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.equal(parsed.baselineMissing, true);
  const md = assertNoBom(outMd);
  assert.ok(md.length > 0);
});

test('webuidiff: CLI --exclude-icons filters Res icons and writes UTF-8 no BOM outputs', (t) => {
  const tmp = mkTmp(t, 'webui-cli-');
  const oldDir = path.join(tmp, 'old');
  const newDir = path.join(tmp, 'new');
  writeTmp(oldDir, 'Root.html', '<html></html>');
  writeTmp(newDir, 'Root.html', '<html><body>hi</body></html>');
  writeTmp(newDir, 'Res/Item/ra_nuclear_reactor.png', Buffer.from([1]));
  writeTmp(newDir, 'Res/Item/official_new.png', Buffer.from([2]));
  const iconsJson = writeTmp(tmp, 'icons.json', JSON.stringify(['ra_nuclear_reactor.png']));
  const outJson = path.join(tmp, 'out.json');
  const outMd = path.join(tmp, 'out.md');

  const r = spawnSync(
    process.execPath,
    [webuidiffPath, oldDir, newDir, '--json', outJson, '--md', outMd, '--exclude-icons', iconsJson],
    { encoding: 'utf8' }
  );
  assert.equal(r.status, 0, `stderr: ${r.stderr}`);
  const parsed = JSON.parse(assertNoBom(outJson));
  assert.deepEqual(parsed.assets.added, ['Res/Item/official_new.png']);
  assertNoBom(outMd);
});

test('webuidiff: IIFE global export (global.foo = foo) and regex literals with quotes are handled accurately', (t) => {
  const { diffWebui } = require(webuidiffPath);
  const oldDir = mkTmp(t, 'webui-iife-old-');
  const newDir = mkTmp(t, 'webui-iife-new-');

  writeTmp(oldDir, 'webui-core.js', [
    '(function(global) {',
    "  const re = /['\"]/;",
    '  function createWebUICore(pageId) { return pageId; }',
    '  global.createWebUICore = createWebUICore;',
    '})(window);',
  ].join('\n'));
  writeTmp(newDir, 'webui-core.js', [
    '(function(global) {',
    "  const re = /['\"]/;",
    '  function createWebUICore(pageId, opts = { a: (1 + 2) }) { return pageId; }',
    '  global.createWebUICore = createWebUICore;',
    '})(window);',
  ].join('\n'));

  const diff = diffWebui(oldDir, newDir);
  assert.ok(
    diff.root.changedGlobals.some(
      (g) => g.name === 'createWebUICore' && g.kind === 'arity_changed' && g.oldArity === 1 && g.newArity === 2
    )
  );
});

test('engineering cap: physical line counts (split(/\\r?\\n/).length) stay within hard limits', () => {
  const limits = [
    [path.join(toolsDir, 'lib', 'fs_helpers.js'), 300],
    [path.join(toolsDir, 'webuidiff.js'), 500],
    [path.join(toolsDir, 'tablesdiff.js'), 500],
    [path.join(toolsDir, 'workshopdiff.js'), 500],
  ];
  for (const [filePath, maxLines] of limits) {
    const lineCount = fs.readFileSync(filePath, 'utf8').split(/\r?\n/).length;
    assert.ok(
      lineCount <= maxLines,
      `${path.basename(filePath)} has ${lineCount} physical lines (limit <= ${maxLines})`
    );
  }
});

test('webuidiff: root/pages track addedFiles/modifiedFiles/removedFiles and diffLines excludes unchanged lines', (t) => {
  const { diffWebui } = require(webuidiffPath);
  const oldDir = mkTmp(t, 'webui-difflines-old-');
  const newDir = mkTmp(t, 'webui-difflines-new-');

  // Root: existing Root.html untouched, only standalone webui-seal.js added
  writeTmp(oldDir, 'Root.html', '<html><body>root</body></html>\n');
  writeTmp(newDir, 'Root.html', '<html><body>root</body></html>\n');
  writeTmp(newDir, 'webui-seal.js', 'window.drawSeal = function() {};\n');

  // Changed page: untouched body.style.zoom line must NOT appear in diffLines, only edited lines
  writeTmp(oldDir, 'UI/ShopUI/ShopUI.html', [
    '<script>',
    'document.body.style.zoom = 0.85;',
    'const oldLabel = "v1";',
    '</script>',
  ].join('\n'));
  writeTmp(newDir, 'UI/ShopUI/ShopUI.html', [
    '<script>',
    'document.body.style.zoom = 0.85;',
    'const newLabel = "v2";',
    '</script>',
  ].join('\n'));
  writeTmp(oldDir, 'UI/ShopUI/obsolete.js', 'const gone = 1;\n');
  writeTmp(newDir, 'UI/ShopUI/extra.js', 'const addedExtra = 2;\n');

  // Brand-new page: addedDetails should not bloat with diffLines
  writeTmp(newDir, 'UI/FreshPage/FreshPage.html', '<div>fresh</div>\n');

  const diff = diffWebui(oldDir, newDir);
  assert.deepEqual(diff.root.addedFiles, ['webui-seal.js']);
  assert.deepEqual(diff.root.modifiedFiles, []);
  assert.deepEqual(diff.root.removedFiles, []);
  assert.deepEqual(diff.root.files, ['webui-seal.js']);
  assert.ok(diff.root.diffLines.includes('window.drawSeal = function() {};'));

  const shop = diff.pages.changed.ShopUI;
  assert.deepEqual(shop.addedFiles, ['UI/ShopUI/extra.js']);
  assert.deepEqual(shop.modifiedFiles, ['UI/ShopUI/ShopUI.html']);
  assert.deepEqual(shop.removedFiles, ['UI/ShopUI/obsolete.js']);
  assert.ok(shop.diffLines.includes('const newLabel = "v2";'));
  assert.ok(shop.diffLines.includes('const oldLabel = "v1";'));
  assert.ok(shop.diffLines.includes('const addedExtra = 2;'));
  assert.ok(shop.diffLines.includes('const gone = 1;'));
  assert.equal(shop.diffLines.some((l) => l.includes('body.style.zoom')), false, 'unchanged line must NOT be in diffLines');
  assert.equal(diff.pages.addedDetails.FreshPage.diffLines, undefined, 'brand-new page addedDetails should not embed diffLines');
});

test('webuidiff: real gamekb webui self-diff produces zero changes', () => {
  if (!fs.existsSync(realWebuiDir)) return;
  const { diffWebui } = require(webuidiffPath);
  const diff = diffWebui(realWebuiDir, realWebuiDir);
  assert.equal(diff.baselineMissing, false);
  assert.equal(diff.root.changed, false);
  assert.deepEqual(diff.pages.added, []);
  assert.deepEqual(diff.pages.removed, []);
  assert.deepEqual(diff.pages.changed, {});
  assert.deepEqual(diff.assets.added, []);
  assert.deepEqual(diff.assets.removed, []);
});
