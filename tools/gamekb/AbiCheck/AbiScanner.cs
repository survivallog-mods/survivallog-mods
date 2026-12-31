using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using Mono.Cecil;

namespace AbiCheck
{
    internal sealed class ScanResult
    {
        public string Target { get; set; }
        public List<DllScanResult> Dlls { get; set; } = new List<DllScanResult>();
    }

    internal sealed class DllScanResult
    {
        public string Name { get; set; }
        public int TotalRefs { get; set; }
        public List<UnresolvedEntry> Unresolved { get; set; } = new List<UnresolvedEntry>();
    }

    internal sealed class UnresolvedEntry
    {
        public string Kind { get; set; }
        public string DeclaringType { get; set; }
        public string Member { get; set; }
        public string ExpectedSig { get; set; }
        public string ExpectedRet { get; set; }
        public bool HasThis { get; set; }
        public string Reason { get; set; }
        public List<CandidateInfo> ActualCandidates { get; set; } = new List<CandidateInfo>();
    }

    internal sealed class CandidateInfo
    {
        public string Sig { get; set; }
        public string Ret { get; set; }
        public bool HasThis { get; set; }
        public int AddedOptionalCount { get; set; }
        public bool DefaultValuesChanged { get; set; }
        public bool InsertedNonTrailing { get; set; }
    }

    internal static class AbiScanner
    {
        public static DefaultAssemblyResolver CreateResolver(string interopDir, string coreDir, string dotnetDir)
        {
            var resolver = new DefaultAssemblyResolver();
            foreach (var existing in resolver.GetSearchDirectories())
                resolver.RemoveSearchDirectory(existing);
            resolver.AddSearchDirectory(interopDir);
            resolver.AddSearchDirectory(coreDir);
            resolver.AddSearchDirectory(dotnetDir);
            return resolver;
        }

        public static HashSet<string> CollectInteropNames(string interopDir)
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var file in Directory.GetFiles(interopDir, "*.dll"))
                names.Add(Path.GetFileNameWithoutExtension(file));
            return names;
        }

        public static ScanResult Scan(string targetPath, string interopDir, string coreDir, string dotnetDir)
        {
            var interopNames = CollectInteropNames(interopDir);
            using var resolver = CreateResolver(interopDir, coreDir, dotnetDir);
            var readerParams = new ReaderParameters { AssemblyResolver = resolver };
            var result = new ScanResult { Target = targetPath };

            if (targetPath.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
            {
                using var archive = ZipFile.OpenRead(targetPath);
                var dllEntries = archive.Entries
                    .Where(e => e.Name.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                    .OrderBy(e => e.Name, StringComparer.OrdinalIgnoreCase)
                    .ToList();

                foreach (var entry in dllEntries)
                {
                    using var ms = new MemoryStream();
                    using (var es = entry.Open())
                        es.CopyTo(ms);
                    ms.Position = 0;
                    using var asm = AssemblyDefinition.ReadAssembly(ms, readerParams);
                    result.Dlls.Add(ScanModule(asm.MainModule, entry.Name, interopNames));
                }
            }
            else
            {
                using var ms = new MemoryStream(File.ReadAllBytes(targetPath));
                using var asm = AssemblyDefinition.ReadAssembly(ms, readerParams);
                result.Dlls.Add(ScanModule(asm.MainModule, Path.GetFileName(targetPath), interopNames));
            }

            return result;
        }

        private static DllScanResult ScanModule(ModuleDefinition module, string dllName, HashSet<string> interopNames)
        {
            var report = new DllScanResult { Name = dllName };
            var seen = new HashSet<string>(StringComparer.Ordinal);

            void AddUnique(UnresolvedEntry entry)
            {
                var key = $"{entry.Kind}|{entry.DeclaringType}|{entry.Member}|{entry.ExpectedSig}|{entry.ExpectedRet}|{entry.HasThis}";
                if (seen.Add(key))
                    report.Unresolved.Add(entry);
            }

            foreach (var tr in module.GetTypeReferences())
            {
                var elem = UnwrapTypeSpec(tr);
                if (elem == null || !IsInteropScope(elem, interopNames))
                    continue;
                report.TotalRefs++;
                if (elem.Resolve() == null)
                {
                    AddUnique(new UnresolvedEntry
                    {
                        Kind = "type",
                        DeclaringType = TypeSig.FormatClrFullName(elem),
                        Member = "",
                        ExpectedSig = "",
                        ExpectedRet = "",
                        HasThis = false,
                        Reason = "missing-type",
                    });
                }
            }

            foreach (var mr in module.GetMemberReferences())
            {
                var decl = mr.DeclaringType;
                if (decl == null || !IsInteropScope(decl, interopNames))
                    continue;

                if (mr is MethodReference mref)
                {
                    if (decl is ArrayType at)
                    {
                        report.TotalRefs++;
                        if (ResolveElementTypeDef(at.ElementType) == null)
                        {
                            AddUnique(BuildMethodEntry(mref, "missing-type", new List<CandidateInfo>()));
                        }
                        continue;
                    }

                    report.TotalRefs++;
                    var def = mref.Resolve();
                    if (def != null && (mref.Name == ".ctor" || mref.Name == ".cctor"))
                    {
                        var expectedDecl = ResolveElementTypeDef(decl);
                        if (expectedDecl == null
                            || !string.Equals(def.DeclaringType?.FullName, expectedDecl.FullName, StringComparison.Ordinal)
                            || !string.Equals(def.DeclaringType?.Module?.Assembly?.Name?.Name, expectedDecl.Module?.Assembly?.Name?.Name, StringComparison.Ordinal))
                        {
                            def = null;
                        }
                    }
                    if (def != null)
                    {
                        if (mref.HasThis == def.HasThis)
                            continue;

                        var declDef = ResolveElementTypeDef(decl);
                        var cands = CollectMethodCandidates(declDef, mref.Name);
                        if (!cands.Any(c => ReferenceEquals(c.Method, def)))
                            cands.Insert(0, (def, null));
                        var (_, candInfos) = ClassifyMethodMismatch(mref, cands);
                        AddUnique(BuildMethodEntry(mref, "static-mismatch", candInfos));
                        continue;
                    }

                    var resolvedDecl = ResolveElementTypeDef(decl);
                    if (resolvedDecl == null)
                    {
                        AddUnique(BuildMethodEntry(mref, "missing-type", new List<CandidateInfo>()));
                        continue;
                    }

                    var candidates = CollectMethodCandidates(resolvedDecl, mref.Name);
                    if (candidates.Count == 0)
                    {
                        AddUnique(BuildMethodEntry(mref, "missing-member", new List<CandidateInfo>()));
                        continue;
                    }

                    var (reason, infos) = ClassifyMethodMismatch(mref, candidates);
                    AddUnique(BuildMethodEntry(mref, reason, infos));
                }
                else if (mr is FieldReference fref)
                {
                    report.TotalRefs++;
                    if (fref.Resolve() != null)
                        continue;

                    var resolvedDecl = ResolveElementTypeDef(decl);
                    if (resolvedDecl == null)
                    {
                        AddUnique(BuildFieldEntry(fref, "missing-type", new List<CandidateInfo>()));
                        continue;
                    }

                    var fields = CollectFieldCandidates(resolvedDecl, fref.Name);
                    if (fields.Count == 0)
                    {
                        AddUnique(BuildFieldEntry(fref, "missing-member", new List<CandidateInfo>()));
                        continue;
                    }

                    var candInfos = fields.Select(f => new CandidateInfo
                    {
                        Sig = "",
                        Ret = TypeSig.FormatType(f.FieldType),
                        HasThis = !f.IsStatic,
                        AddedOptionalCount = 0,
                        DefaultValuesChanged = false,
                        InsertedNonTrailing = false,
                    }).ToList();
                    AddUnique(BuildFieldEntry(fref, "return-type-changed", candInfos));
                }
            }

            return report;
        }

        private static UnresolvedEntry BuildMethodEntry(MethodReference mref, string reason, List<CandidateInfo> candidates)
        {
            return new UnresolvedEntry
            {
                Kind = "method",
                DeclaringType = TypeSig.FormatClrFullName(UnwrapTypeSpec(mref.DeclaringType)),
                Member = mref.Name,
                ExpectedSig = TypeSig.FormatMethodSig(mref),
                ExpectedRet = TypeSig.FormatType(mref.ReturnType),
                HasThis = mref.HasThis,
                Reason = reason,
                ActualCandidates = candidates,
            };
        }

        private static UnresolvedEntry BuildFieldEntry(FieldReference fref, string reason, List<CandidateInfo> candidates)
        {
            return new UnresolvedEntry
            {
                Kind = "field",
                DeclaringType = TypeSig.FormatClrFullName(UnwrapTypeSpec(fref.DeclaringType)),
                Member = fref.Name,
                ExpectedSig = "",
                ExpectedRet = TypeSig.FormatType(fref.FieldType),
                HasThis = false,
                Reason = reason,
                ActualCandidates = candidates,
            };
        }

        private static (string reason, List<CandidateInfo> infos) ClassifyMethodMismatch(
            MethodReference mref,
            List<(MethodDefinition Method, Dictionary<int, TypeReference> TypeArgSub)> candidates)
        {
            var expParams = mref.Parameters.Select(p => CanonicalTypeKey(p.ParameterType, null)).ToList();
            var expRet = CanonicalTypeKey(mref.ReturnType, null);
            int expGenCount = mref.GenericParameters.Count;

            bool anyStaticMismatchExactRet = false;
            bool anyReturnChanged = false;
            bool anyOptionalAdded = false;
            bool anyStaticMismatch = false;
            var infos = new List<CandidateInfo>(candidates.Count);

            foreach (var (cand, sub) in candidates)
            {
                var candParams = cand.Parameters.Select(p => CanonicalTypeKey(p.ParameterType, sub)).ToList();
                var candRet = CanonicalTypeKey(cand.ReturnType, sub);
                bool genMatch = cand.GenericParameters.Count == expGenCount;
                bool hasThisMatch = cand.HasThis == mref.HasThis;
                bool retMatch = string.Equals(candRet, expRet, StringComparison.Ordinal);
                bool exactParams = genMatch && ParamsEqual(expParams, candParams);

                int addedOptCount = 0;
                bool trailingAllOpt = false;
                bool prefixMatch = genMatch && candParams.Count > expParams.Count && IsPrefix(expParams, candParams);
                if (prefixMatch)
                {
                    trailingAllOpt = true;
                    for (int i = expParams.Count; i < cand.Parameters.Count; i++)
                    {
                        if (!cand.Parameters[i].IsOptional)
                        {
                            trailingAllOpt = false;
                            break;
                        }
                    }
                    if (trailingAllOpt)
                        addedOptCount = candParams.Count - expParams.Count;
                }

                bool insertedNonTrailing = genMatch
                    && candParams.Count > expParams.Count
                    && expParams.Count > 0
                    && !prefixMatch
                    && IsSubsequence(expParams, candParams);

                if (exactParams && !hasThisMatch && retMatch)
                    anyStaticMismatchExactRet = true;
                if (exactParams && hasThisMatch && !retMatch)
                    anyReturnChanged = true;
                if (hasThisMatch && retMatch && prefixMatch && trailingAllOpt && addedOptCount > 0)
                    anyOptionalAdded = true;
                if (exactParams && !hasThisMatch)
                    anyStaticMismatch = true;

                infos.Add(new CandidateInfo
                {
                    Sig = TypeSig.FormatMethodSig(cand),
                    Ret = TypeSig.FormatType(cand.ReturnType),
                    HasThis = cand.HasThis,
                    AddedOptionalCount = addedOptCount,
                    DefaultValuesChanged = false,
                    InsertedNonTrailing = insertedNonTrailing,
                });
            }

            string reason = anyStaticMismatchExactRet ? "static-mismatch"
                : anyReturnChanged ? "return-type-changed"
                : anyOptionalAdded ? "optional-param-added"
                : anyStaticMismatch ? "static-mismatch"
                : "param-mismatch";

            return (reason, infos);
        }

        private static List<(MethodDefinition Method, Dictionary<int, TypeReference> TypeArgSub)> CollectMethodCandidates(
            TypeDefinition startType, string name)
        {
            var list = new List<(MethodDefinition, Dictionary<int, TypeReference>)>();
            if (startType == null)
                return list;

            var visited = new HashSet<string>(StringComparer.Ordinal);
            TypeDefinition cur = startType;
            Dictionary<int, TypeReference> sub = null;

            while (cur != null && visited.Add(cur.FullName))
            {
                foreach (var m in cur.Methods)
                {
                    if (string.Equals(m.Name, name, StringComparison.Ordinal))
                        list.Add((m, sub));
                }

                if (name == ".ctor" || name == ".cctor" || cur.BaseType == null)
                    break;

                sub = BuildBaseTypeSub(cur.BaseType, sub);
                cur = ResolveElementTypeDef(cur.BaseType);
            }

            return list;
        }

        private static List<FieldDefinition> CollectFieldCandidates(TypeDefinition startType, string name)
        {
            var list = new List<FieldDefinition>();
            var visited = new HashSet<string>(StringComparer.Ordinal);
            TypeDefinition cur = startType;
            while (cur != null && visited.Add(cur.FullName))
            {
                foreach (var f in cur.Fields)
                {
                    if (string.Equals(f.Name, name, StringComparison.Ordinal))
                        list.Add(f);
                }
                cur = cur.BaseType != null ? ResolveElementTypeDef(cur.BaseType) : null;
            }
            return list;
        }

        private static Dictionary<int, TypeReference> BuildBaseTypeSub(TypeReference baseRef, Dictionary<int, TypeReference> currentSub)
        {
            if (baseRef is not GenericInstanceType git || git.GenericArguments.Count == 0)
                return null;
            var next = new Dictionary<int, TypeReference>(git.GenericArguments.Count);
            for (int i = 0; i < git.GenericArguments.Count; i++)
            {
                var arg = git.GenericArguments[i];
                if (arg is GenericParameter gp && gp.Type == GenericParameterType.Type && currentSub != null
                    && currentSub.TryGetValue(gp.Position, out var mapped))
                {
                    next[i] = mapped;
                }
                else
                {
                    next[i] = arg;
                }
            }
            return next;
        }

        private static string CanonicalTypeKey(TypeReference t, Dictionary<int, TypeReference> typeArgSub)
        {
            while (t is RequiredModifierType || t is OptionalModifierType)
                t = ((TypeSpecification)t).ElementType;

            if (t is GenericParameter gp)
            {
                if (gp.Type == GenericParameterType.Type)
                {
                    if (typeArgSub != null && typeArgSub.TryGetValue(gp.Position, out var sub))
                        return CanonicalTypeKey(sub, null);
                    return "!" + gp.Position;
                }
                return "!!" + gp.Position;
            }
            if (t is ByReferenceType brt)
                return "byref:" + CanonicalTypeKey(brt.ElementType, typeArgSub);
            if (t is PointerType pt)
                return "ptr:" + CanonicalTypeKey(pt.ElementType, typeArgSub);
            if (t is ArrayType at)
                return $"arr{at.Rank}:" + CanonicalTypeKey(at.ElementType, typeArgSub);
            if (t is GenericInstanceType git)
            {
                var elem = CanonicalTypeKey(git.ElementType, null);
                var args = string.Join(",", git.GenericArguments.Select(a => CanonicalTypeKey(a, typeArgSub)));
                return $"{elem}<{args}>";
            }
            return t.FullName;
        }

        private static bool ParamsEqual(List<string> a, List<string> b)
        {
            if (a.Count != b.Count) return false;
            for (int i = 0; i < a.Count; i++)
                if (!string.Equals(a[i], b[i], StringComparison.Ordinal)) return false;
            return true;
        }

        private static bool IsPrefix(List<string> prefix, List<string> full)
        {
            if (prefix.Count > full.Count) return false;
            for (int i = 0; i < prefix.Count; i++)
                if (!string.Equals(prefix[i], full[i], StringComparison.Ordinal)) return false;
            return true;
        }

        private static bool IsSubsequence(List<string> sub, List<string> full)
        {
            int si = 0;
            for (int fi = 0; fi < full.Count && si < sub.Count; fi++)
                if (string.Equals(sub[si], full[fi], StringComparison.Ordinal)) si++;
            return si == sub.Count;
        }

        private static TypeReference UnwrapTypeSpec(TypeReference t)
        {
            while (t is TypeSpecification ts)
                t = ts.ElementType;
            return t is GenericParameter ? null : t;
        }

        private static TypeDefinition ResolveElementTypeDef(TypeReference t)
        {
            var elem = UnwrapTypeSpec(t);
            return elem?.Resolve();
        }

        private static bool IsInteropScope(TypeReference t, HashSet<string> interopNames)
        {
            var elem = UnwrapTypeSpec(t);
            if (elem == null)
                return false;
            while (elem.DeclaringType != null)
                elem = elem.DeclaringType;
            var scopeName = elem.Scope?.Name;
            if (string.IsNullOrEmpty(scopeName))
                return false;
            if (scopeName.EndsWith(".dll", StringComparison.OrdinalIgnoreCase))
                scopeName = scopeName.Substring(0, scopeName.Length - 4);
            return interopNames.Contains(scopeName);
        }
    }
}
