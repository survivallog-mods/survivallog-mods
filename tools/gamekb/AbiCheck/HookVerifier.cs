using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.Json;
using Mono.Cecil;

namespace AbiCheck
{
    internal sealed class ContractVerifyResult
    {
        public List<HookCheckResult> Hooks { get; set; } = new List<HookCheckResult>();
        public List<EnumCheckResult> Enums { get; set; } = new List<EnumCheckResult>();
    }

    internal sealed class HookCheckResult
    {
        public int Index { get; set; }
        public bool Ok { get; set; }
        public string Reason { get; set; }
        public string Actual { get; set; }
    }

    internal sealed class EnumCheckResult
    {
        public int Index { get; set; }
        public bool Ok { get; set; }
        public List<object> MissingUsed { get; set; } = new List<object>();
        public List<EnumMemberInfo> AllMembers { get; set; } = new List<EnumMemberInfo>();
    }

    internal sealed class EnumMemberInfo
    {
        public string Name { get; set; }
        public object Value { get; set; }
    }

    internal static class HookVerifier
    {
        public static ContractVerifyResult Verify(string contractPath, string interopDir, string coreDir, string dotnetDir, string metadataPath)
        {
            using var doc = JsonDocument.Parse(File.ReadAllText(contractPath, Encoding.UTF8));
            var root = doc.RootElement;
            using var resolver = AbiScanner.CreateResolver(interopDir, coreDir, dotnetDir);
            using var index = TypeIndex.Load(interopDir, resolver);
            Il2CppMetadataReader metaReader = null;
            bool metaLoaded = false;

            Il2CppMetadataReader GetMeta()
            {
                if (!metaLoaded)
                {
                    metaLoaded = true;
                    var path = metadataPath ?? Il2CppMetadataReader.AutoDiscover(interopDir);
                    if (path != null && File.Exists(path))
                        metaReader = Il2CppMetadataReader.TryLoad(path);
                }
                return metaReader;
            }

            var result = new ContractVerifyResult();

            if (root.TryGetProperty("hooks", out var hooksEl) && hooksEl.ValueKind == JsonValueKind.Array)
            {
                int idx = 0;
                foreach (var item in hooksEl.EnumerateArray())
                    result.Hooks.Add(VerifyHook(idx++, item, index));
            }

            if (root.TryGetProperty("enums", out var enumsEl) && enumsEl.ValueKind == JsonValueKind.Array)
            {
                int idx = 0;
                foreach (var item in enumsEl.EnumerateArray())
                    result.Enums.Add(VerifyEnum(idx++, item, index, GetMeta));
            }

            return result;
        }

        private static HookCheckResult VerifyHook(int index, JsonElement item, TypeIndex indexDb)
        {
            var typeName = GetStr(item, "type");
            var member = GetStr(item, "member");
            var kind = GetStr(item, "kind") ?? "harmony";
            var rawSig = GetStr(item, "sig");
            var rawRet = GetStr(item, "ret");
            bool? expectStatic = item.TryGetProperty("static", out var stEl)
                && (stEl.ValueKind == JsonValueKind.True || stEl.ValueKind == JsonValueKind.False)
                ? stEl.GetBoolean()
                : (bool?)null;

            var td = indexDb.FindType(typeName);
            if (td == null)
                return new HookCheckResult { Index = index, Ok = false, Reason = "missing-type", Actual = null };

            if (string.Equals(kind, "reflect-type", StringComparison.OrdinalIgnoreCase) || string.IsNullOrEmpty(member))
                return new HookCheckResult { Index = index, Ok = true, Reason = null, Actual = TypeSig.FormatClrFullName(td) };

            if (string.Equals(kind, "reflect-field", StringComparison.OrdinalIgnoreCase))
                return VerifyFieldHook(index, td, member, rawRet, expectStatic, indexDb);

            var methods = CollectMethodsByName(td, member);
            if (methods.Count == 0)
                return new HookCheckResult { Index = index, Ok = false, Reason = "missing-member", Actual = null };

            string normSig = rawSig != null ? TypeSig.NormalizeContractSig(rawSig, indexDb.FindType) : null;
            string normRet = rawRet != null ? TypeSig.NormalizeContractType(rawRet, indexDb.FindType) : null;

            foreach (var m in methods)
            {
                if (normSig != null && !string.Equals(TypeSig.FormatMethodSig(m), normSig, StringComparison.Ordinal))
                    continue;
                if (normRet != null && !string.Equals(TypeSig.FormatType(m.ReturnType), normRet, StringComparison.Ordinal))
                    continue;
                if (expectStatic.HasValue && m.IsStatic != expectStatic.Value)
                    continue;
                return new HookCheckResult { Index = index, Ok = true, Reason = null, Actual = TypeSig.FormatMethodSummary(m) };
            }

            string reason = ClassifyHookMismatch(methods, normSig, normRet, expectStatic);
            return new HookCheckResult
            {
                Index = index,
                Ok = false,
                Reason = reason,
                Actual = string.Join(" | ", methods.Select(TypeSig.FormatMethodSummary)),
            };
        }

        private static string ClassifyHookMismatch(List<MethodDefinition> methods, string normSig, string normRet, bool? expectStatic)
        {
            if (normSig != null)
            {
                var expParts = TypeSig.SplitNormalizedParams(normSig);
                bool staticDiff = methods.Any(m => TypeSig.FormatMethodSig(m) == normSig
                    && (normRet == null || TypeSig.FormatType(m.ReturnType) == normRet)
                    && expectStatic.HasValue && m.IsStatic != expectStatic.Value);
                bool retDiff = methods.Any(m => TypeSig.FormatMethodSig(m) == normSig
                    && (!expectStatic.HasValue || m.IsStatic == expectStatic.Value)
                    && normRet != null && TypeSig.FormatType(m.ReturnType) != normRet);
                bool optAdded = methods.Any(m =>
                {
                    if (expectStatic.HasValue && m.IsStatic != expectStatic.Value) return false;
                    if (normRet != null && TypeSig.FormatType(m.ReturnType) != normRet) return false;
                    if (m.Parameters.Count <= expParts.Count) return false;
                    for (int i = 0; i < expParts.Count; i++)
                        if (TypeSig.FormatParameter(m.Parameters[i]) != expParts[i]) return false;
                    for (int i = expParts.Count; i < m.Parameters.Count; i++)
                        if (!m.Parameters[i].IsOptional) return false;
                    return true;
                });
                return staticDiff ? "static-mismatch"
                    : retDiff ? "return-type-changed"
                    : optAdded ? "optional-param-added"
                    : "param-mismatch";
            }
            if (expectStatic.HasValue && methods.All(m => m.IsStatic != expectStatic.Value))
                return "static-mismatch";
            if (normRet != null && methods.All(m => TypeSig.FormatType(m.ReturnType) != normRet))
                return "return-type-changed";
            return "param-mismatch";
        }

        private static HookCheckResult VerifyFieldHook(int index, TypeDefinition td, string member, string rawRet, bool? expectStatic, TypeIndex indexDb)
        {
            string normRet = rawRet != null ? TypeSig.NormalizeContractType(rawRet, indexDb.FindType) : null;
            var visited = new HashSet<string>(StringComparer.Ordinal);
            TypeDefinition cur = td;
            var actuals = new List<string>();
            bool seenStaticMismatch = false;
            bool seenTypeMismatch = false;

            while (cur != null && visited.Add(cur.FullName))
            {
                foreach (var f in cur.Fields)
                {
                    if (f.Name != member) continue;
                    var ft = TypeSig.FormatType(f.FieldType);
                    actuals.Add($"{(f.IsStatic ? "static " : "")}{ft} {f.Name}");
                    bool stOk = !expectStatic.HasValue || f.IsStatic == expectStatic.Value;
                    bool tpOk = normRet == null || ft == normRet;
                    if (stOk && tpOk)
                        return new HookCheckResult { Index = index, Ok = true, Reason = null, Actual = actuals[^1] };
                    if (!stOk) seenStaticMismatch = true;
                    if (!tpOk) seenTypeMismatch = true;
                }
                foreach (var p in cur.Properties)
                {
                    if (p.Name != member) continue;
                    var pt = TypeSig.FormatType(p.PropertyType);
                    bool isStatic = (p.GetMethod ?? p.SetMethod)?.IsStatic ?? false;
                    actuals.Add($"{(isStatic ? "static " : "")}{pt} {p.Name}");
                    bool stOk = !expectStatic.HasValue || isStatic == expectStatic.Value;
                    bool tpOk = normRet == null || pt == normRet;
                    if (stOk && tpOk)
                        return new HookCheckResult { Index = index, Ok = true, Reason = null, Actual = actuals[^1] };
                    if (!stOk) seenStaticMismatch = true;
                    if (!tpOk) seenTypeMismatch = true;
                }
                cur = cur.BaseType?.Resolve();
            }

            if (actuals.Count == 0)
                return new HookCheckResult { Index = index, Ok = false, Reason = "missing-member", Actual = null };
            string reason = seenStaticMismatch ? "static-mismatch" : (seenTypeMismatch ? "return-type-changed" : "missing-member");
            return new HookCheckResult { Index = index, Ok = false, Reason = reason, Actual = string.Join(" | ", actuals) };
        }

        private static EnumCheckResult VerifyEnum(int index, JsonElement item, TypeIndex indexDb, Func<Il2CppMetadataReader> getMeta)
        {
            var typeName = GetStr(item, "type");
            var usedList = new List<object>();
            if (item.TryGetProperty("used", out var usedEl) && usedEl.ValueKind == JsonValueKind.Array)
            {
                foreach (var u in usedEl.EnumerateArray())
                    usedList.Add(ExtractJsonScalar(u));
            }

            var td = indexDb.FindType(typeName);
            if (td == null)
                return new EnumCheckResult { Index = index, Ok = false, MissingUsed = usedList };

            var members = new List<EnumMemberInfo>();
            foreach (var f in td.Fields)
            {
                if (f.IsStatic && f.HasConstant)
                    members.Add(new EnumMemberInfo { Name = f.Name, Value = f.Constant });
            }

            if (members.Count == 0 && !td.IsEnum)
            {
                var meta = getMeta();
                if (meta != null)
                    members.AddRange(meta.ReadConstFields(td));
            }

            var missing = usedList.Where(u => !MatchesAnyMember(u, members)).ToList();
            bool ok = missing.Count == 0 && (members.Count > 0 || usedList.Count == 0);
            return new EnumCheckResult { Index = index, Ok = ok, MissingUsed = missing, AllMembers = members };
        }

        private static bool MatchesAnyMember(object used, List<EnumMemberInfo> members)
        {
            if (used is string s)
            {
                return members.Any(m => string.Equals(m.Name, s, StringComparison.Ordinal)
                    || (m.Value is string sv && string.Equals(sv, s, StringComparison.Ordinal)));
            }
            if (TryToDecimal(used, out var targetNum))
                return members.Any(m => TryToDecimal(m.Value, out var mv) && mv == targetNum);
            return members.Any(m => Equals(m.Value, used));
        }

        private static bool TryToDecimal(object v, out decimal d)
        {
            switch (v)
            {
                case sbyte x: d = x; return true;
                case byte x: d = x; return true;
                case short x: d = x; return true;
                case ushort x: d = x; return true;
                case int x: d = x; return true;
                case uint x: d = x; return true;
                case long x: d = x; return true;
                case ulong x: d = x; return true;
                case float x:
                    if (!float.IsFinite(x)) { d = 0; return false; }
                    try { d = (decimal)x; return true; } catch (OverflowException) { d = 0; return false; }
                case double x:
                    if (!double.IsFinite(x)) { d = 0; return false; }
                    try { d = (decimal)x; return true; } catch (OverflowException) { d = 0; return false; }
                case decimal x: d = x; return true;
                default: d = 0; return false;
            }
        }

        private static object ExtractJsonScalar(JsonElement el) =>
            el.ValueKind switch
            {
                JsonValueKind.Number => el.TryGetInt64(out var l) ? (object)l : el.GetDouble(),
                JsonValueKind.String => el.GetString(),
                JsonValueKind.True => true,
                JsonValueKind.False => false,
                _ => el.ToString(),
            };

        private static List<MethodDefinition> CollectMethodsByName(TypeDefinition td, string name)
        {
            var list = new List<MethodDefinition>();
            var visited = new HashSet<string>(StringComparer.Ordinal);
            TypeDefinition cur = td;
            while (cur != null && visited.Add(cur.FullName))
            {
                foreach (var m in cur.Methods)
                    if (string.Equals(m.Name, name, StringComparison.Ordinal))
                        list.Add(m);
                if (name == ".ctor" || name == ".cctor")
                    break;
                cur = cur.BaseType?.Resolve();
            }
            return list;
        }

        private static string GetStr(JsonElement el, string prop) =>
            el.TryGetProperty(prop, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;

        private sealed class TypeIndex : IDisposable
        {
            private readonly List<AssemblyDefinition> _assemblies = new List<AssemblyDefinition>();
            private readonly Dictionary<string, TypeDefinition> _byFull = new Dictionary<string, TypeDefinition>(StringComparer.Ordinal);
            private readonly Dictionary<string, TypeDefinition> _byShortNested = new Dictionary<string, TypeDefinition>(StringComparer.Ordinal);
            private readonly Dictionary<string, TypeDefinition> _byShort = new Dictionary<string, TypeDefinition>(StringComparer.Ordinal);

            public static TypeIndex Load(string interopDir, IAssemblyResolver resolver)
            {
                var idx = new TypeIndex();
                var rp = new ReaderParameters { AssemblyResolver = resolver };
                var files = Directory.GetFiles(interopDir, "*.dll")
                    .OrderBy(f => string.Equals(Path.GetFileName(f), "HotUpdate.dll", StringComparison.OrdinalIgnoreCase) ? 0 : 1)
                    .ThenBy(f => f, StringComparer.OrdinalIgnoreCase);

                foreach (var file in files)
                {
                    var asm = AssemblyDefinition.ReadAssembly(file, rp);
                    idx._assemblies.Add(asm);
                    foreach (var t in asm.MainModule.Types)
                        idx.RegisterType(t, null);
                }
                return idx;
            }

            private void RegisterType(TypeDefinition t, string shortPrefix)
            {
                _byFull.TryAdd(t.FullName, t);
                string chain = shortPrefix == null ? t.Name : $"{shortPrefix}/{t.Name}";
                if (shortPrefix != null)
                    _byShortNested.TryAdd(chain, t);
                else
                    _byShort.TryAdd(t.Name, t);

                if (t.HasNestedTypes)
                    foreach (var nt in t.NestedTypes)
                        RegisterType(nt, chain);
            }

            public TypeDefinition FindType(string query)
            {
                if (string.IsNullOrWhiteSpace(query)) return null;
                var q = query.Trim();
                var qSlash = q.Replace('+', '/');
                if (_byFull.TryGetValue(qSlash, out var hit))
                    return hit;

                if (!q.Contains('+') && q.Contains('.'))
                {
                    var chars = q.ToCharArray();
                    for (int i = chars.Length - 1; i >= 0; i--)
                    {
                        if (chars[i] != '.') continue;
                        chars[i] = '/';
                        if (_byFull.TryGetValue(new string(chars), out hit))
                            return hit;
                    }
                }

                if (_byShortNested.TryGetValue(qSlash.Replace('.', '/'), out hit))
                    return hit;

                if (!q.Contains('.') && !q.Contains('+') && !q.Contains('/') && _byShort.TryGetValue(q, out hit))
                    return hit;

                return null;
            }

            public void Dispose()
            {
                foreach (var a in _assemblies) a.Dispose();
                _assemblies.Clear();
            }
        }
    }
}
