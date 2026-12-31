using System;
using System.Collections.Generic;
using System.Linq;
using Mono.Cecil;

namespace AbiCheck
{
    internal static class TypeSig
    {
        private static readonly Dictionary<string, string> PrimitiveMap = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["System.Void"] = "void", ["Void"] = "void", ["void"] = "void",
            ["System.Boolean"] = "bool", ["Boolean"] = "bool", ["bool"] = "bool",
            ["System.Byte"] = "byte", ["Byte"] = "byte", ["byte"] = "byte",
            ["System.SByte"] = "sbyte", ["SByte"] = "sbyte", ["sbyte"] = "sbyte",
            ["System.Int16"] = "short", ["Int16"] = "short", ["short"] = "short",
            ["System.UInt16"] = "ushort", ["UInt16"] = "ushort", ["ushort"] = "ushort",
            ["System.Int32"] = "int", ["Int32"] = "int", ["int"] = "int",
            ["System.UInt32"] = "uint", ["UInt32"] = "uint", ["uint"] = "uint",
            ["System.Int64"] = "long", ["Int64"] = "long", ["long"] = "long",
            ["System.UInt64"] = "ulong", ["UInt64"] = "ulong", ["ulong"] = "ulong",
            ["System.Single"] = "float", ["Single"] = "float", ["float"] = "float",
            ["System.Double"] = "double", ["Double"] = "double", ["double"] = "double",
            ["System.Char"] = "char", ["Char"] = "char", ["char"] = "char",
            ["System.Decimal"] = "decimal", ["Decimal"] = "decimal", ["decimal"] = "decimal",
            ["System.String"] = "string", ["String"] = "string", ["string"] = "string",
            ["System.Object"] = "object", ["Object"] = "object", ["object"] = "object",
            ["Il2CppSystem.Object"] = "object", ["Il2CppSystem.String"] = "string",
        };

        private static readonly string[] KnownNamespaceRoots =
        {
            "System.", "UnityEngine.", "GameCore.", "Il2CppSystem.", "Il2CppInterop.",
            "Cysharp.", "BepInEx.", "TMPro.", "Vuplex.", "Microsoft.",
        };

        public static string FormatClrFullName(TypeReference t) =>
            t == null ? "" : t.FullName.Replace('/', '+');

        public static string FormatMethodSummary(MethodDefinition m) =>
            $"{(m.IsStatic ? "static " : "")}{FormatType(m.ReturnType)} {m.Name}{FormatMethodSig(m)}";

        public static string FormatMethodSig(MethodReference m) =>
            "(" + string.Join(",", m.Parameters.Select(FormatParameter)) + ")";

        public static string FormatParameter(ParameterDefinition p)
        {
            var pt = p.ParameterType;
            while (pt is RequiredModifierType || pt is OptionalModifierType)
                pt = ((TypeSpecification)pt).ElementType;
            if (pt is ByReferenceType brt)
            {
                string mod = (p.IsOut && !p.IsIn) ? "out " : (p.IsIn && !p.IsOut) ? "in " : "ref ";
                return mod + FormatType(brt.ElementType);
            }
            return FormatType(pt);
        }

        public static string FormatType(TypeReference t)
        {
            while (t is RequiredModifierType || t is OptionalModifierType)
                t = ((TypeSpecification)t).ElementType;
            if (t is GenericParameter gp)
                return (gp.Type == GenericParameterType.Type ? "!" : "!!") + gp.Position;
            if (t is ByReferenceType brt)
                return "ref " + FormatType(brt.ElementType);
            if (t is PointerType pt)
                return FormatType(pt.ElementType) + "*";
            if (t is ArrayType at)
                return FormatType(at.ElementType) + "[" + new string(',', at.Rank - 1) + "]";
            if (t is GenericInstanceType git)
            {
                var baseShort = FormatShortTypeName(git.ElementType);
                if (git.GenericArguments.Count == 1 && (baseShort == "Il2CppStructArray" || baseShort == "Il2CppReferenceArray"))
                    return FormatType(git.GenericArguments[0]) + "[]";
                return $"{baseShort}<{string.Join(",", git.GenericArguments.Select(FormatType))}>";
            }
            if (t.Name == "Il2CppStringArray")
                return "string[]";
            if (PrimitiveMap.TryGetValue(t.FullName, out var prim))
                return prim;
            return FormatShortTypeName(t);
        }

        public static string FormatShortTypeName(TypeReference t)
        {
            var name = StripArity(t.Name);
            return t.DeclaringType != null ? $"{FormatShortTypeName(t.DeclaringType)}.{name}" : name;
        }

        public static string NormalizeContractSig(string rawSig, Func<string, TypeDefinition> resolveType)
        {
            var s = rawSig.Trim();
            if (s.StartsWith("(") && s.EndsWith(")"))
                s = s.Substring(1, s.Length - 2).Trim();
            if (s.Length == 0)
                return "()";

            var parts = SplitTopLevel(s, ',');
            var normed = new List<string>(parts.Count);
            foreach (var rawPart in parts)
            {
                var p = rawPart.Trim();
                int eq = FindTopLevelChar(p, '=');
                if (eq >= 0) p = p.Substring(0, eq).Trim();

                string mod = "";
                if (p.StartsWith("out ", StringComparison.Ordinal)) { mod = "out "; p = p.Substring(4).Trim(); }
                else if (p.StartsWith("ref ", StringComparison.Ordinal)) { mod = "ref "; p = p.Substring(4).Trim(); }
                else if (p.StartsWith("in ", StringComparison.Ordinal)) { mod = "in "; p = p.Substring(3).Trim(); }
                else if (p.StartsWith("params ", StringComparison.Ordinal)) { p = p.Substring(7).Trim(); }

                p = StripParamName(p);
                normed.Add(mod + NormalizeContractType(p, resolveType));
            }
            return "(" + string.Join(",", normed) + ")";
        }

        public static string NormalizeContractType(string rawType, Func<string, TypeDefinition> resolveType)
        {
            var t = rawType.Trim();
            if (t.EndsWith("&", StringComparison.Ordinal))
                return "ref " + NormalizeContractType(t.Substring(0, t.Length - 1), resolveType);
            if (t.EndsWith("*", StringComparison.Ordinal))
                return NormalizeContractType(t.Substring(0, t.Length - 1), resolveType) + "*";
            if (t.EndsWith("[]", StringComparison.Ordinal))
                return NormalizeContractType(t.Substring(0, t.Length - 2), resolveType) + "[]";
            if (t.EndsWith("?", StringComparison.Ordinal))
                return $"Nullable<{NormalizeContractType(t.Substring(0, t.Length - 1), resolveType)}>";

            int lt = t.IndexOf('<');
            if (lt >= 0 && t.EndsWith(">", StringComparison.Ordinal))
            {
                var outerRaw = t.Substring(0, lt).Trim();
                var innerRaw = t.Substring(lt + 1, t.Length - lt - 2);
                var args = SplitTopLevel(innerRaw, ',').Select(a => NormalizeContractType(a, resolveType)).ToList();
                var outerNorm = NormalizeSimpleTypeName(outerRaw, resolveType);
                if (args.Count == 1 && (outerNorm == "Il2CppStructArray" || outerNorm == "Il2CppReferenceArray"))
                    return args[0] + "[]";
                return $"{outerNorm}<{string.Join(",", args)}>";
            }

            if (t == "Il2CppStringArray" || t.EndsWith(".Il2CppStringArray", StringComparison.Ordinal))
                return "string[]";
            return NormalizeSimpleTypeName(t, resolveType);
        }

        public static List<string> SplitNormalizedParams(string normSig)
        {
            var inner = normSig.Length >= 2 ? normSig.Substring(1, normSig.Length - 2) : "";
            return inner.Length == 0 ? new List<string>() : SplitTopLevel(inner, ',');
        }

        private static string NormalizeSimpleTypeName(string raw, Func<string, TypeDefinition> resolveType)
        {
            var s = StripArity(raw.Trim());
            if (PrimitiveMap.TryGetValue(s, out var prim))
                return prim;

            var found = resolveType?.Invoke(s);
            if (found != null)
                return FormatShortTypeName(found);

            if (s.Contains('+'))
            {
                var segs = s.Split('+');
                int dot = segs[0].LastIndexOf('.');
                segs[0] = dot >= 0 ? segs[0].Substring(dot + 1) : segs[0];
                return string.Join(".", segs.Select(StripArity));
            }

            foreach (var ns in KnownNamespaceRoots)
            {
                if (s.StartsWith(ns, StringComparison.Ordinal))
                {
                    int dot = s.LastIndexOf('.');
                    var tail = dot >= 0 ? s.Substring(dot + 1) : s;
                    return PrimitiveMap.TryGetValue(tail, out var p2) ? p2 : tail;
                }
            }
            return s;
        }

        private static string StripArity(string name)
        {
            int idx = name.IndexOf('`');
            return idx >= 0 ? name.Substring(0, idx) : name;
        }

        private static string StripParamName(string token)
        {
            int depth = 0, lastSpace = -1;
            for (int i = 0; i < token.Length; i++)
            {
                char c = token[i];
                if (c == '<' || c == '[') depth++;
                else if (c == '>' || c == ']') depth--;
                else if (c == ' ' && depth == 0) lastSpace = i;
            }
            return lastSpace > 0 ? token.Substring(0, lastSpace).Trim() : token;
        }

        private static List<string> SplitTopLevel(string text, char sep)
        {
            var res = new List<string>();
            int depth = 0, start = 0;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '<' || c == '(' || c == '[') depth++;
                else if (c == '>' || c == ')' || c == ']') depth--;
                else if (c == sep && depth == 0)
                {
                    res.Add(text.Substring(start, i - start).Trim());
                    start = i + 1;
                }
            }
            res.Add(text.Substring(start).Trim());
            return res;
        }

        private static int FindTopLevelChar(string text, char ch)
        {
            int depth = 0;
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '<' || c == '(' || c == '[') depth++;
                else if (c == '>' || c == ')' || c == ']') depth--;
                else if (c == ch && depth == 0) return i;
            }
            return -1;
        }
    }
}
