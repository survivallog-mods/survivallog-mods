'use strict';

const PRIMITIVE_ENTRIES = [
  ['Void', 'void'],
  ['Boolean', 'bool'],
  ['Int32', 'int'],
  ['Int64', 'long'],
  ['Single', 'float'],
  ['Double', 'double'],
  ['String', 'string'],
  ['Object', 'object'],
  ['Byte', 'byte'],
  ['SByte', 'sbyte'],
  ['Int16', 'short'],
  ['UInt16', 'ushort'],
  ['UInt32', 'uint'],
  ['UInt64', 'ulong'],
  ['Char', 'char'],
  ['Decimal', 'decimal'],
];

const PRIMITIVES = new Map();
for (const [clr, alias] of PRIMITIVE_ENTRIES) {
  PRIMITIVES.set(clr, alias);
  PRIMITIVES.set(alias, alias);
  PRIMITIVES.set('System.' + clr, alias);
  PRIMITIVES.set('Il2CppSystem.' + clr, alias);
}

const KNOWN_NS_ROOTS = new Set([
  'System', 'UnityEngine', 'Unity', 'UnityEditor', 'UnityEngineInternal',
  'GameCore', 'HotUpdate', 'Il2CppSystem', 'Il2CppInterop', 'Il2Cpp',
  'Cysharp', 'BepInEx', 'HarmonyLib', 'TMPro', 'Vuplex', 'Microsoft',
  'Mono', 'Newtonsoft', 'MemoryPack', 'R3', 'Sentry', 'FMOD', 'FMODUnity',
  'YooAsset', 'Lua', 'GLTFast', 'ProjectDawn', 'Cinemachine', 'Steamworks',
  'ObservableCollections', 'WebSocketSharp', 'UnityWebSocketSharp',
  'Linework', 'CutsceneTools', 'VLB', 'MK', 'VolumetricFogAndMist2',
  'AptabaseSDK', 'JetBrains', 'MS', 'Internal', 'FxResources',
  'MainUIShow', 'ZombieAmbient', 'MeshTerrain',
  'AOT', 'AmbientAnimal', 'FMODUnityResonance', 'FXTools', 'VLB_Samples',
]);

function splitTopLevel(text, sep) {
  const res = [];
  let depth = 0;
  let start = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '<' || c === '(' || c === '[') depth++;
    else if (c === '>' || c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      res.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  res.push(text.slice(start).trim());
  return res;
}

function findTopLevelChar(text, ch) {
  let depth = 0;
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote) {
      if (c === '\\') { i++; continue; }
      if (c === quote) quote = '';
      continue;
    }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === ch && depth === 0) return i;
    if (c === '<' || c === '(' || c === '[') depth++;
    else if (c === '>' || c === ')' || c === ']') depth--;
  }
  return -1;
}

function stripArity(name) {
  return name.replace(/`\d+$/, '');
}

function stripParamName(token) {
  let depth = 0;
  let lastSpace = -1;
  for (let i = 0; i < token.length; i++) {
    const c = token[i];
    if (c === '<' || c === '[' || c === '(') depth++;
    else if (c === '>' || c === ']' || c === ')') depth--;
    else if ((c === ' ' || c === '\t') && depth === 0) lastSpace = i;
  }
  return lastSpace > 0 ? token.slice(0, lastSpace).trim() : token;
}

function normalizeSimpleName(raw, forceStripNs, isInnerNested) {
  const s = stripArity(raw.trim().replace(/^global::/, ''));
  if (!s) return '';
  if (!isInnerNested) {
    if (PRIMITIVES.has(s)) return PRIMITIVES.get(s);
    if (s === 'Il2CppStringArray' || s.endsWith('.Il2CppStringArray')) return 'string[]';
  }

  if (s.includes('.')) {
    const first = s.slice(0, s.indexOf('.'));
    if (forceStripNs || (!isInnerNested && KNOWN_NS_ROOTS.has(first))) {
      return stripArity(s.slice(s.lastIndexOf('.') + 1));
    }
  }
  return s;
}

function normalizeType(rawType) {
  if (!rawType) return '';
  let t = String(rawType).trim().replace(/^global::/, '');
  if (!t) return '';

  if (t.endsWith('&')) return 'ref ' + normalizeType(t.slice(0, -1));
  if (t.endsWith('?')) return normalizeType(t.slice(0, -1)) + '?';
  if (t.endsWith('*')) return normalizeType(t.slice(0, -1)) + '*';
  const arrMatch = t.match(/(\[,*\])$/);
  if (arrMatch) return normalizeType(t.slice(0, -arrMatch[1].length)) + arrMatch[1];

  if (findTopLevelChar(t, '+') >= 0) {
    const segs = splitTopLevel(t, '+');
    return segs.map((seg, idx) => normalizeSegment(seg, idx === 0, idx > 0)).join('.');
  }

  return normalizeSegment(t, false, false);
}

function normalizeSegment(seg, forceStripOuterNs, isInnerNested) {
  const t = seg.trim();
  const dotParts = splitTopLevel(t, '.');
  const firstGenIdx = dotParts.findIndex((part) => findTopLevelChar(part, '<') >= 0);
  if (firstGenIdx >= 0 && firstGenIdx < dotParts.length - 1) {
    const head = dotParts.slice(0, firstGenIdx + 1).join('.');
    const headNorm = normalizeSegment(head, forceStripOuterNs, isInnerNested);
    const tailNorm = dotParts.slice(firstGenIdx + 1).map((p) => normalizeSegment(p, false, true));
    return [headNorm, ...tailNorm].join('.');
  }

  const lt = findTopLevelChar(t, '<');
  if (lt >= 0 && t.endsWith('>')) {
    const outerRaw = t.slice(0, lt).trim();
    const innerRaw = t.slice(lt + 1, -1);
    const args = splitTopLevel(innerRaw, ',').filter(Boolean).map(normalizeType);
    const outerNorm = normalizeSimpleName(outerRaw, forceStripOuterNs, isInnerNested);
    if (!isInnerNested && args.length === 1 && (outerNorm === 'Il2CppStructArray' || outerNorm === 'Il2CppReferenceArray')) {
      return args[0] + '[]';
    }
    return `${outerNorm}<${args.join(',')}>`;
  }
  return normalizeSimpleName(t, forceStripOuterNs, isInnerNested);
}

function normalizeSig(rawSig) {
  if (!rawSig) return '()';
  let s = String(rawSig).trim();
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1).trim();
  if (!s) return '()';

  const parts = splitTopLevel(s, ',');
  const normed = [];
  for (const rawPart of parts) {
    let p = rawPart.trim();
    if (!p) continue;
    while (p.startsWith('[')) {
      const close = p.indexOf(']');
      if (close < 0) break;
      p = p.slice(close + 1).trim();
    }
    const eq = findTopLevelChar(p, '=');
    if (eq >= 0) p = p.slice(0, eq).trim();

    let mod = '';
    while (true) {
      const m = p.match(/^(out|ref|in|params|this|readonly)\s+/);
      if (!m) break;
      if (m[1] === 'out' || m[1] === 'ref' || m[1] === 'in') mod = m[1];
      p = p.slice(m[0].length).trim();
    }

    p = stripParamName(p);
    let normType = normalizeType(p);
    if (mod && normType.startsWith('ref ')) {
      normType = normType.slice(4);
    }
    normed.push(mod ? `${mod} ${normType}` : normType);
  }
  return `(${normed.join(',')})`;
}

function resolveDumpType(typesMap, typeName) {
  if (!typesMap || !typeName) return null;
  typeName = String(typeName).trim();
  if (!typeName) return null;
  const direct = typesMap.get(typeName);
  if (direct) return direct;

  if (typeName.includes('+')) {
    const parts = typeName.split('+');
    const outerFull = parts[0];
    if (!typesMap.has(outerFull)) return null;
    const dot = outerFull.lastIndexOf('.');
    const outerShort = dot >= 0 ? outerFull.slice(dot + 1) : outerFull;
    const shortNested = [outerShort, ...parts.slice(1)].join('.');
    const hit = typesMap.get(shortNested);
    if (hit) return hit;

    const arityMatch = outerShort.match(/^(.+)(`\d+)$/);
    if (arityMatch) {
      const alt = [arityMatch[1], ...parts.slice(1)].join('.');
      return typesMap.get(alt + arityMatch[2]) || typesMap.get(alt) || null;
    }
    return null;
  }

  const segs = typeName.split('.');
  for (let i = segs.length - 1; i >= 2; i--) {
    const outerFull = segs.slice(0, i).join('.');
    if (typesMap.has(outerFull)) {
      const outerShort = segs[i - 1];
      const rest = segs.slice(i);
      const shortNested = [outerShort, ...rest].join('.');
      const hit = typesMap.get(shortNested);
      if (hit) return hit;

      const arityMatch = outerShort.match(/^(.+)(`\d+)$/);
      if (arityMatch) {
        const alt = [arityMatch[1], ...rest].join('.');
        const altHit = typesMap.get(alt + arityMatch[2]) || typesMap.get(alt);
        if (altHit) return altHit;
      }
    }
  }
  return null;
}

module.exports = {
  normalizeType,
  normalizeSig,
  resolveDumpType,
};
