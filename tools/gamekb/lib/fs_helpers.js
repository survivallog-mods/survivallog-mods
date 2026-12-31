// lib/fs_helpers.js — gamekb 共享 IO / SemVer / SDK-style .csproj 解析辅助（零外部依赖）
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

function writeUtf8(filePath, text) {
  const clean = String(text).replace(/^\uFEFF/, '');
  fs.mkdirSync(path.dirname(path.resolve(filePath)), { recursive: true });
  fs.writeFileSync(filePath, clean, 'utf8');
}

function writeJson(filePath, obj) {
  writeUtf8(filePath, JSON.stringify(obj, null, 2) + '\n');
}

function readJson(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
  return JSON.parse(raw);
}

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function asciiSort(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function dirExists(p) {
  if (!p) return false;
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

function walkFiles(dir, opts = {}) {
  if (!dir || !fs.existsSync(dir)) return [];
  let st;
  try { st = fs.statSync(dir); } catch { return []; }
  if (!st.isDirectory()) return [];

  const skipSet = new Set(opts.skipDirs ? [...opts.skipDirs].map((s) => String(s).replace(/\\/g, '/')) : []);
  const out = [];

  function visit(curAbs, relPrefix) {
    const entries = fs.readdirSync(curAbs, { withFileTypes: true });
    for (const ent of entries) {
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (skipSet.has(ent.name) || skipSet.has(rel)) continue;
        visit(path.join(curAbs, ent.name), rel);
      } else if (ent.isFile()) {
        out.push(rel);
      }
    }
  }

  visit(path.resolve(dir), '');
  out.sort(asciiSort);
  return out;
}

const SEMVER_RE = /v?(\d+)\.(\d+)\.(\d+)/;

function parseSemVer(name) {
  if (typeof name !== 'string') return null;
  const m = name.match(SEMVER_RE);
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

function compareSemVer(a, b) {
  const pa = a && typeof a === 'object' && 'major' in a ? a : parseSemVer(a);
  const pb = b && typeof b === 'object' && 'major' in b ? b : parseSemVer(b);
  if (!pa && !pb) return asciiSort(String(a ?? ''), String(b ?? ''));
  if (!pa) return -1;
  if (!pb) return 1;
  if (pa.major !== pb.major) return pa.major - pb.major;
  if (pa.minor !== pb.minor) return pa.minor - pb.minor;
  return pa.patch - pb.patch;
}

// ---- SDK-style .csproj 解析 ----

function globToRegExp(glob) {
  let re = '';
  for (let i = 0; i < glob.length; ) {
    if (glob.startsWith('**/', i)) { re += '(?:.*/)?'; i += 3; }
    else if (glob.startsWith('**', i)) { re += '.*'; i += 2; }
    else if (glob[i] === '*') { re += '[^/]*'; i += 1; }
    else if (glob[i] === '?') { re += '[^/]'; i += 1; }
    else { re += glob[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); i += 1; }
  }
  return new RegExp(`^${re}$`, 'i');
}

function expandPattern(baseDir, rawPattern, skipDirs = ['bin', 'obj']) {
  const norm = rawPattern.trim().replace(/\\/g, '/');
  if (!norm) return [];
  if (!/[*?]/.test(norm)) {
    const full = path.resolve(baseDir, norm);
    try { return fs.statSync(full).isFile() ? [full] : []; } catch { return []; }
  }
  const segs = norm.split('/');
  const concrete = [];
  let idx = 0;
  while (idx < segs.length && !/[*?]/.test(segs[idx])) { concrete.push(segs[idx]); idx++; }
  const rootDir = path.resolve(baseDir, concrete.length ? concrete.join('/') : '.');
  const matcher = globToRegExp(segs.slice(idx).join('/'));
  const files = walkFiles(rootDir, skipDirs ? { skipDirs } : undefined);
  return files.filter((rel) => matcher.test(rel)).map((rel) => path.resolve(rootDir, rel));
}

function expandSpecList(baseDir, spec, skipDirs) {
  if (!spec) return [];
  const out = [];
  for (const part of spec.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    for (const f of expandPattern(baseDir, trimmed, skipDirs)) out.push(f);
  }
  return out;
}

function parseXmlAttrs(attrText) {
  const attrs = {};
  const re = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    attrs[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  }
  return attrs;
}

function pathKey(p) {
  return path.resolve(p).replace(/\\/g, '/').toLowerCase();
}

const MODSHARED_RE = /(?:^|[\\/])ModShared(?:[\\/]|$)/i;
const IGNORED_DISABLED_SEG_RE = /^(?:design-proto|prototype|tests?|obj|bin)$/i;
const RESOURCES_PNG_RE = /(?:^|[\\/])Resources[\\/].+\.png$/i;

function isProtoOrTestPath(projDir, absPath) {
  const rel = path.relative(projDir, absPath).replace(/\\/g, '/');
  return rel.split('/').some((seg) => IGNORED_DISABLED_SEG_RE.test(seg));
}

function parseCsproj(csprojPath) {
  const absCsproj = path.resolve(csprojPath);
  const projDir = path.dirname(absCsproj);
  const raw = fs.readFileSync(absCsproj, 'utf8').replace(/^\uFEFF/, '');
  const xml = raw.replace(/<!--[\s\S]*?-->/g, '');

  // 默认编译集：项目目录 **/*.cs (排除 bin/、obj/)
  const compileMap = new Map();
  for (const rel of walkFiles(projDir, { skipDirs: ['bin', 'obj'] })) {
    if (rel.toLowerCase().endsWith('.cs')) {
      const abs = path.resolve(projDir, rel);
      compileMap.set(pathKey(abs), abs);
    }
  }

  const disabledMap = new Map();
  const embeddedWebMap = new Map();
  const embeddedPngMap = new Map();
  const modSharedMap = new Map();
  let usesModShared = false;

  const tagRe = /<(Compile|EmbeddedResource)\b([^>]*?)\/?>/gi;
  let m;
  while ((m = tagRe.exec(xml)) !== null) {
    const tag = m[1].toLowerCase();
    const attrs = parseXmlAttrs(m[2]);

    if (tag === 'compile') {
      if (attrs.include) {
        const excludedKeys = new Set(expandSpecList(projDir, attrs.exclude).map(pathKey));
        for (const part of attrs.include.split(';')) {
          const item = part.trim();
          if (!item) continue;
          const isModSharedPat = MODSHARED_RE.test(item);
          if (isModSharedPat) usesModShared = true;
          const expanded = expandPattern(projDir, item);
          if (isModSharedPat) {
            if (expanded.length) {
              for (const f of expanded) {
                const k = pathKey(f);
                if (!excludedKeys.has(k)) modSharedMap.set(k, f);
              }
            } else if (!/[*?]/.test(item)) {
              const abs = path.resolve(projDir, item);
              modSharedMap.set(pathKey(abs), abs);
            }
            continue;
          }
          for (const f of expanded) {
            const k = pathKey(f);
            if (excludedKeys.has(k)) continue;
            if (MODSHARED_RE.test(f)) {
              usesModShared = true;
              modSharedMap.set(k, f);
              continue;
            }
            compileMap.set(k, f);
          }
        }
      }
      if (attrs.remove) {
        for (const f of expandSpecList(projDir, attrs.remove)) {
          const k = pathKey(f);
          compileMap.delete(k);
          if (f.toLowerCase().endsWith('.cs') && !isProtoOrTestPath(projDir, f)) {
            disabledMap.set(k, f);
          }
        }
      }
    } else if (tag === 'embeddedresource' && attrs.include) {
      const excludedKeys = new Set(expandSpecList(projDir, attrs.exclude).map(pathKey));
      for (const part of attrs.include.split(';')) {
        const item = part.trim();
        if (!item) continue;
        const expanded = expandPattern(projDir, item);
        for (const f of expanded) {
          const k = pathKey(f);
          if (excludedKeys.has(k)) continue;
          if (/\.(?:js|css)$/i.test(f)) embeddedWebMap.set(k, f);
          if (RESOURCES_PNG_RE.test(f)) {
            const base = path.basename(f);
            embeddedPngMap.set(base.toLowerCase(), base);
          }
        }
        if (!expanded.length && !/[*?]/.test(item) && RESOURCES_PNG_RE.test(item)) {
          const base = path.basename(item.replace(/\\/g, '/'));
          embeddedPngMap.set(base.toLowerCase(), base);
        }
      }
    }
  }

  // 兜底剔除任何落入 ../ModShared/** 的文件
  for (const [k, f] of compileMap) {
    if (MODSHARED_RE.test(path.relative(projDir, f))) {
      usesModShared = true;
      modSharedMap.set(k, f);
      compileMap.delete(k);
    }
  }

  return {
    compileFiles: [...compileMap.values()].sort(asciiSort),
    disabledFiles: [...disabledMap.values()].sort(asciiSort),
    embeddedWebFiles: [...embeddedWebMap.values()].sort(asciiSort),
    embeddedResourcePngs: [...embeddedPngMap.values()].sort(asciiSort),
    usesModShared,
    modSharedFiles: [...modSharedMap.values()].sort(asciiSort),
  };
}

module.exports = {
  writeUtf8,
  writeJson,
  readJson,
  sha256File,
  asciiSort,
  dirExists,
  walkFiles,
  parseSemVer,
  compareSemVer,
  parseCsproj,
};
