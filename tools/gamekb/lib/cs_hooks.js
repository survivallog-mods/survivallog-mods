// lib/cs_hooks.js — C#/Lua 注释剥离、平衡括号解析与 Harmony/AccessTools 反射目标抽取
'use strict';
const { normalizeSig } = require('./sig_norm.js');

const EXCLUDED_NS = [
  'SurvivalLog.', 'System.', 'Microsoft.', 'Il2CppSystem.', 'Il2CppInterop.',
  'BepInEx.', 'HarmonyLib.', 'UnityEngine.', 'Unity.', 'TMPro.', 'R3.', 'ObservableCollections.',
];
const GAME_NS = ['GameCore.', 'Vuplex.', 'HotUpdate.'];
const NON_GAME_SHORT = new Set([
  'Object', 'String', 'Type', 'Assembly', 'Exception', 'List', 'Dictionary', 'HashSet',
  'Math', 'File', 'Path', 'Directory', 'GameObject', 'Component', 'MonoBehaviour', 'Transform',
  'Shader', 'Material', 'Texture2D', 'AssetBundle', 'AudioClip', 'Vector2', 'Vector3', 'Color',
  'Rect', 'Harmony', 'HarmonyMethod', 'AccessTools', 'BasePlugin', 'ConfigEntry', 'ManualLogSource',
  'JsonElement', 'JsonDocument', 'JsonSerializer', 'MethodBase', 'MethodInfo', 'FieldInfo',
  'PropertyInfo', 'BindingFlags', 'StringBuilder', 'IntPtr', 'Marshal', 'Process', 'Task',
  'Action', 'Func', 'Array', 'Enum', 'Convert', 'BitConverter', 'Time', 'Debug', 'Application',
  'Screen', 'Camera', 'Canvas', 'Sprite', 'Font', 'Text', 'Image', 'Button', 'RectTransform',
  'Collider', 'Rigidbody', 'Animator', 'Renderer', 'MeshRenderer', 'ParticleSystem', 'LineRenderer',
  'Light', 'Resources', 'Input', 'KeyCode', 'Cursor', 'Coroutine', 'WaitForSeconds', 'PlayerPrefs',
]);

function skipQuoted(code, i, verbatim) {
  const q = code[i];
  let j = i + 1;
  while (j < code.length) {
    if (verbatim && q === '"') {
      if (code[j] === '"' && code[j + 1] === '"') { j += 2; continue; }
      if (code[j] === '"') return j + 1;
    } else {
      if (code[j] === '\\') { j += 2; continue; }
      if (code[j] === q) return j + 1;
    }
    j++;
  }
  return code.length;
}

function stripCsComments(code) {
  let out = '';
  for (let i = 0; i < code.length; ) {
    const c = code[i], n = code[i + 1];
    if (c === '@' && n === '"') { const j = skipQuoted(code, i + 1, true); out += code.slice(i, j); i = j; continue; }
    if (c === '"' || c === "'") { const j = skipQuoted(code, i, false); out += code.slice(i, j); i = j; continue; }
    if (c === '/' && n === '/') {
      let j = i + 2;
      while (j < code.length && code[j] !== '\n') j++;
      out += ' '.repeat(j - i); i = j; continue;
    }
    if (c === '/' && n === '*') {
      const end = code.indexOf('*/', i + 2);
      const stop = end < 0 ? code.length : end + 2;
      out += code.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue;
    }
    out += c; i++;
  }
  return out;
}

function stripLuaComments(code) {
  let out = '';
  for (let i = 0; i < code.length; ) {
    const c = code[i];
    if (c === '"' || c === "'") { const j = skipQuoted(code, i, false); out += code.slice(i, j); i = j; continue; }
    if (c === '-' && code[i + 1] === '-') {
      const lm = code.slice(i + 2).match(/^\[(=*)\[/);
      if (lm) {
        const endTok = `]${lm[1]}]`;
        const end = code.indexOf(endTok, i + 2 + lm[0].length);
        const stop = end < 0 ? code.length : end + endTok.length;
        out += code.slice(i, stop).replace(/[^\n]/g, ' '); i = stop; continue;
      }
      let j = i + 2;
      while (j < code.length && code[j] !== '\n') j++;
      out += ' '.repeat(j - i); i = j; continue;
    }
    out += c; i++;
  }
  return out;
}

function readBalanced(code, openIdx, openCh, closeCh) {
  let depth = 0;
  for (let i = openIdx; i < code.length; i++) {
    const c = code[i];
    if (c === '@' && code[i + 1] === '"') { i = skipQuoted(code, i + 1, true) - 1; continue; }
    if (c === '"' || c === "'") { i = skipQuoted(code, i, false) - 1; continue; }
    if (c === openCh) depth++;
    else if (c === closeCh && --depth === 0) return i;
  }
  return -1;
}

function splitTopArgs(text) {
  const res = [];
  let depth = 0, start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '@' && text[i + 1] === '"') { i = skipQuoted(text, i + 1, true) - 1; continue; }
    if (c === '"' || c === "'") { i = skipQuoted(text, i, false) - 1; continue; }
    if (c === '(' || c === '[' || c === '{' || c === '<') depth++;
    else if (c === ')' || c === ']' || c === '}' || c === '>') depth--;
    else if (c === ',' && depth === 0) { res.push(text.slice(start, i).trim()); start = i + 1; }
  }
  const tail = text.slice(start).trim();
  if (tail) res.push(tail);
  return res;
}

function parseTypeofExpr(expr) {
  const m = expr && expr.trim().match(/^typeof\s*\(\s*([^)]+)\s*\)$/);
  return m ? m[1].trim() : null;
}

function parseStringLit(expr) {
  if (!expr) return null;
  const t = expr.trim();
  const m = t.match(/^"([^"]+)"$/);
  if (m) return m[1];
  const nm = t.match(/^nameof\s*\(\s*([^)]+)\s*\)$/);
  return nm ? nm[1].trim().split('.').pop() : null;
}

function parseParamSig(expr) {
  if (!expr) return null;
  if (/\bType\.EmptyTypes\b/.test(expr)) return '()';
  const types = [...expr.matchAll(/\btypeof\s*\(\s*([^)]+)\s*\)\s*(\.\s*MakeByRefType\s*\(\s*\))?/g)]
    .map((m) => (m[2] ? `${m[1].trim()}&` : m[1].trim()));
  return types.length ? normalizeSig(`(${types.join(', ')})`) : null;
}

function buildFileCtx(code, ownTypes) {
  const gameUsings = [], aliases = new Map(), varTypes = new Map();
  for (const m of code.matchAll(/\busing\s+([A-Za-z_]\w*)\s*=\s*([A-Za-z_][\w.]+)\s*;/g)) aliases.set(m[1], m[2]);
  for (const m of code.matchAll(/\busing\s+([A-Za-z_][\w.]+)\s*;/g)) {
    if (GAME_NS.some((p) => m[1] === p.slice(0, -1) || m[1].startsWith(p))) gameUsings.push(m[1]);
  }
  for (const m of code.matchAll(/\b(?:var|Type)\s+([A-Za-z_]\w*)\s*=\s*(?:typeof\s*\(\s*([^)]+)\s*\)|(?:HarmonyLib\.)?AccessTools\.TypeByName\s*\(\s*"([^"]+)"\s*\)|[^;]*?\.GetType\s*\(\s*"([^"]+)"\s*\))/g)) {
    varTypes.set(m[1], (m[2] || m[3] || m[4]).trim());
  }
  return { gameUsings, aliases, varTypes, ownTypes };
}

function classifyType(raw, ctx) {
  if (!raw) return { type: '', isGame: false };
  let t = raw.trim().replace(/^global::/, '');
  t = (parseTypeofExpr(t) || ctx.varTypes.get(t) || t).replace(/^global::/, '');
  if (ctx.aliases.has(t)) t = ctx.aliases.get(t);
  t = t.replace(/\s+/g, '');
  if (!t || EXCLUDED_NS.some((p) => t.startsWith(p))) return { type: t, isGame: false };
  if (GAME_NS.some((p) => t.startsWith(p))) return { type: t, isGame: true };
  const root = t.split(/[.<+]/)[0];
  if (!/^[A-Z]/.test(root) || ctx.ownTypes.has(root) || NON_GAME_SHORT.has(root)) return { type: t, isGame: false };
  if (ctx.gameUsings.length > 0) {
    return { type: ctx.gameUsings.length === 1 && !t.includes('.') ? `${ctx.gameUsings[0]}.${t}` : t, isGame: true };
  }
  return { type: t, isGame: false };
}

function parseAccessCall(methodKind, argStr, ctx) {
  const args = splitTopArgs(argStr);
  if (!args.length) return null;
  if (methodKind === 'TypeByName' || methodKind === 'GetDeclaredMethods') {
    const raw = methodKind === 'TypeByName' ? parseStringLit(args[0]) : args[0];
    if (!raw) return null;
    const c = classifyType(raw, ctx);
    return { type: c.type, member: '*', kind: 'reflect-type', sig: null, isGame: c.isGame };
  }
  const strPair = parseStringLit(args[0]);
  if (strPair && strPair.includes(':')) {
    const [tn, mem] = strPair.split(':');
    const c = classifyType(tn, ctx);
    return { type: c.type, member: mem, kind: (methodKind === 'Field' || methodKind === 'Property') ? 'reflect-field' : 'reflect-method', sig: parseParamSig(args[1]), isGame: c.isGame };
  }
  const c = classifyType(args[0], ctx);
  if (!c.type) return null;
  if (methodKind === 'Constructor') return { type: c.type, member: '.ctor', kind: 'reflect-method', sig: parseParamSig(args[1]), isGame: c.isGame };
  const mem = parseStringLit(args[1]);
  if (!mem) return null;
  if (methodKind === 'PropertyGetter') return { type: c.type, member: `get_${mem}`, kind: 'reflect-method', sig: null, isGame: c.isGame };
  if (methodKind === 'PropertySetter') return { type: c.type, member: `set_${mem}`, kind: 'reflect-method', sig: null, isGame: c.isGame };
  return { type: c.type, member: mem, kind: (methodKind === 'Field' || methodKind === 'Property') ? 'reflect-field' : 'reflect-method', sig: methodKind === 'Method' ? parseParamSig(args[2]) : null, isGame: c.isGame };
}

function scanAccessCalls(slice, ctx, baseOff, out, opts) {
  const re = /\b(?:HarmonyLib\.)?AccessTools\.(Method|Constructor|Field|Property|PropertyGetter|PropertySetter|TypeByName|GetDeclaredMethods)\s*\(/g;
  let m;
  while ((m = re.exec(slice)) !== null) {
    const absPos = baseOff + m.index;
    if (opts.skipSpans && opts.skipSpans.some(([s, e]) => absPos >= s && absPos < e)) continue;
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = readBalanced(slice, openIdx, '(', ')');
    if (closeIdx < 0) continue;
    const p = parseAccessCall(m[1], slice.slice(openIdx + 1, closeIdx), ctx);
    if (!p || !p.type) continue;
    if (!opts.forceHarmony && !p.isGame) continue;
    if (opts.forceHarmony && EXCLUDED_NS.some((ns) => p.type.startsWith(ns))) continue;
    out.push({ type: p.type, member: p.member, kind: opts.forceHarmony ? 'harmony' : p.kind, ...(p.sig ? { sig: p.sig } : {}), _src: opts.forceHarmony ? 'harmony' : 'accessTools' });
  }
}

function scanDotReflect(slice, ctx, baseOff, out, opts) {
  const re = /(typeof\s*\([^)]+\)|\b[A-Za-z_]\w*)\.(GetMethod|GetField|GetProperty)\s*\(/g;
  let m;
  while ((m = re.exec(slice)) !== null) {
    const absPos = baseOff + m.index;
    if (opts.skipSpans && opts.skipSpans.some(([s, e]) => absPos >= s && absPos < e)) continue;
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = readBalanced(slice, openIdx, '(', ')');
    if (closeIdx < 0) continue;
    const c = classifyType(m[1], ctx);
    if (!opts.forceHarmony && !c.isGame) continue;
    if (opts.forceHarmony && (!c.type || EXCLUDED_NS.some((ns) => c.type.startsWith(ns)))) continue;
    const args = splitTopArgs(slice.slice(openIdx + 1, closeIdx));
    const mem = parseStringLit(args[0]);
    if (!mem) continue;
    const sig = m[2] === 'GetMethod' ? args.slice(1).map(parseParamSig).find(Boolean) : null;
    out.push({ type: c.type, member: mem, kind: opts.forceHarmony ? 'harmony' : (m[2] === 'GetMethod' ? 'reflect-method' : 'reflect-field'), ...(sig ? { sig } : {}), _src: opts.forceHarmony ? 'harmony' : 'reflect' });
  }
}

function extractCsHooks(code, ownTypes) {
  const ctx = buildFileCtx(code, ownTypes);
  const hooks = [], harmonySpans = [];
  let m;

  // 1) 无参 [HarmonyPatch] 类内的 TargetMethod() / TargetMethods()
  const bareRe = /\[(?:HarmonyLib\.)?HarmonyPatch\s*(?:\(\s*\))?\]/g;
  while ((m = bareRe.exec(code)) !== null) {
    const braceIdx = code.indexOf('{', m.index + m[0].length);
    if (braceIdx < 0) continue;
    const endBrace = readBalanced(code, braceIdx, '{', '}');
    if (endBrace < 0) continue;
    const clsBody = code.slice(braceIdx, endBrace + 1);
    const tmRe = /\bTargetMethods?\s*\(\s*\)\s*(?:=>|\{)/g;
    let tm;
    while ((tm = tmRe.exec(clsBody)) !== null) {
      const bStart = tm[0].endsWith('=>') ? tm.index + tm[0].length : tm.index + tm[0].length - 1;
      const bEnd = tm[0].endsWith('=>') ? clsBody.indexOf(';', bStart) : readBalanced(clsBody, bStart, '{', '}');
      if (bEnd < 0) continue;
      harmonySpans.push([braceIdx + bStart, braceIdx + bEnd + 1]);
      const body = clsBody.slice(bStart, bEnd + 1);
      scanAccessCalls(body, ctx, braceIdx + bStart, hooks, { forceHarmony: true });
      scanDotReflect(body, ctx, braceIdx + bStart, hooks, { forceHarmony: true });
    }
  }

  // 2) 带参 [HarmonyPatch(...)]（含叠加类+方法特性）
  const attrRe = /\[(?:HarmonyLib\.)?HarmonyPatch\s*\(/g;
  let pendingType = null, pendingEnd = -1;
  while ((m = attrRe.exec(code)) !== null) {
    const openIdx = m.index + m[0].length - 1;
    const closeIdx = readBalanced(code, openIdx, '(', ')');
    if (closeIdx < 0) continue;
    let type = null, member = null, sig = null, mType = null;
    for (const a of splitTopArgs(code.slice(openIdx + 1, closeIdx))) {
      const tp = parseTypeofExpr(a);
      if (tp && !type) { type = classifyType(tp, ctx).type; continue; }
      const sl = parseStringLit(a);
      if (sl && !member) { member = sl; continue; }
      if (/MethodType\.(Getter|Setter|Constructor)/.test(a)) { mType = a.match(/MethodType\.(\w+)/)[1]; continue; }
      const ps = parseParamSig(a);
      if (ps) sig = ps;
    }
    if (type && !member && mType !== 'Constructor') { pendingType = type; pendingEnd = closeIdx + 2; continue; }
    if (!type && pendingType && m.index - pendingEnd < 200) type = pendingType;
    pendingType = null;
    if (!type || EXCLUDED_NS.some((ns) => type.startsWith(ns))) continue;
    if (mType === 'Constructor') member = '.ctor';
    else if (mType === 'Getter' && member) member = `get_${member}`;
    else if (mType === 'Setter' && member) member = `set_${member}`;
    if (member) hooks.push({ type, member, kind: 'harmony', ...(sig ? { sig } : {}), _src: 'harmony' });
  }

  // 3) 常规 AccessTools.* 与 GetMethod/Field/Property（跳过已归入 TargetMethod 的区间）
  scanAccessCalls(code, ctx, 0, hooks, { skipSpans: harmonySpans });
  scanDotReflect(code, ctx, 0, hooks, { skipSpans: harmonySpans });
  return hooks;
}

module.exports = { stripCsComments, stripLuaComments, extractCsHooks };
