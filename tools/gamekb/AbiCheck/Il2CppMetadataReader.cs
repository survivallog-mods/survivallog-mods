using System;
using System.Collections.Generic;
using System.IO;
using System.Text;
using Mono.Cecil;

namespace AbiCheck
{
    internal sealed class Il2CppMetadataReader
    {
        private const int TypeDefStride = 88;
        private const int FieldStride = 12;
        private const int FdvStride = 12;
        private readonly byte[] _buf;
        private readonly int _version;
        private readonly int _strOff, _strSize, _fdvOff, _fdvCount, _dvDataOff, _dvDataSize, _fieldsOff, _fieldsCount, _tdOff, _tdCount;
        private readonly Dictionary<int, int> _byvalToTd;

        private Il2CppMetadataReader(
            byte[] buf, int version,
            int strOff, int strSize,
            int fdvOff, int fdvSize,
            int dvDataOff, int dvDataSize,
            int fieldsOff, int fieldsSize,
            int tdOff, int tdSize)
        {
            _buf = buf;
            _version = version;
            _strOff = strOff;
            _strSize = strSize;
            _fdvOff = fdvOff;
            _fdvCount = fdvSize / FdvStride;
            _dvDataOff = dvDataOff;
            _dvDataSize = dvDataSize;
            _fieldsOff = fieldsOff;
            _fieldsCount = fieldsSize / FieldStride;
            _tdOff = tdOff;
            _tdCount = tdSize / TypeDefStride;

            _byvalToTd = new Dictionary<int, int>(_tdCount);
            for (int i = 0; i < _tdCount; i++)
            {
                int byval = BitConverter.ToInt32(buf, _tdOff + i * TypeDefStride + 8);
                _byvalToTd.TryAdd(byval, i);
            }
        }

        public static string AutoDiscover(string interopDir)
        {
            try
            {
                var gameRoot = Path.GetFullPath(Path.Combine(interopDir, "..", ".."));
                if (!Directory.Exists(gameRoot)) return null;
                foreach (var dataDir in Directory.GetDirectories(gameRoot, "*_Data"))
                {
                    var candidate = Path.Combine(dataDir, "il2cpp_data", "Metadata", "global-metadata.dat");
                    if (File.Exists(candidate)) return candidate;
                }
            }
            catch
            {
                return null;
            }
            return null;
        }

        public static Il2CppMetadataReader TryLoad(string path)
        {
            try
            {
                var buf = File.ReadAllBytes(path);
                if (buf.Length < 256 || BitConverter.ToUInt32(buf, 0) != 0xFAB11BAFu)
                    return null;
                int ver = BitConverter.ToInt32(buf, 4);
                if (ver < 27 || ver > 31)
                    return null;

                int strOff = BitConverter.ToInt32(buf, 6 * 4);
                int strSize = BitConverter.ToInt32(buf, 7 * 4);
                int fdvOff = BitConverter.ToInt32(buf, 16 * 4);
                int fdvSize = BitConverter.ToInt32(buf, 17 * 4);
                int dvDataOff = BitConverter.ToInt32(buf, 18 * 4);
                int dvDataSize = BitConverter.ToInt32(buf, 19 * 4);
                int fieldsOff = BitConverter.ToInt32(buf, 24 * 4);
                int fieldsSize = BitConverter.ToInt32(buf, 25 * 4);
                int tdOff = BitConverter.ToInt32(buf, 40 * 4);
                int tdSize = BitConverter.ToInt32(buf, 41 * 4);

                if (!ValidSpan(strOff, strSize, buf.Length, 1)
                    || !ValidSpan(fdvOff, fdvSize, buf.Length, FdvStride)
                    || !ValidSpan(dvDataOff, dvDataSize, buf.Length, 1)
                    || !ValidSpan(fieldsOff, fieldsSize, buf.Length, FieldStride)
                    || !ValidSpan(tdOff, tdSize, buf.Length, TypeDefStride))
                {
                    return null;
                }

                return new Il2CppMetadataReader(
                    buf, ver, strOff, strSize, fdvOff, fdvSize, dvDataOff, dvDataSize, fieldsOff, fieldsSize, tdOff, tdSize);
            }
            catch
            {
                return null;
            }
        }

        private static bool ValidSpan(int off, int size, int bufLen, int stride) =>
            off >= 0 && size >= 0 && (long)off + size <= bufLen && size % stride == 0;

        public List<EnumMemberInfo> ReadConstFields(TypeDefinition td)
        {
            var res = new List<EnumMemberInfo>();
            try
            {
                var chain = BuildNameChain(td, out var rootNs);
                int tdIdx = FindTypeDefIndex(chain, rootNs);
                if (tdIdx < 0 || tdIdx >= _tdCount) return res;

                var memberTypes = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (var p in td.Properties)
                    memberTypes.TryAdd(p.Name, p.PropertyType.FullName);
                foreach (var f in td.Fields)
                    memberTypes.TryAdd(f.Name, f.FieldType.FullName);

                int tdPos = _tdOff + tdIdx * TypeDefStride;
                int fieldStart = BitConverter.ToInt32(_buf, tdPos + 32);
                int fieldCount = BitConverter.ToUInt16(_buf, tdPos + 68);
                if (fieldStart < 0 || fieldStart > _fieldsCount) return res;

                for (int i = 0; i < fieldCount; i++)
                {
                    int fi = fieldStart + i;
                    if (fi < 0 || fi >= _fieldsCount) break;
                    long fieldEntryOff = (long)_fieldsOff + (long)fi * FieldStride;
                    if (fieldEntryOff + 4 > _buf.Length) break;

                    int fdvIdx = FindFieldDefaultValue(fi);
                    if (fdvIdx < 0 || fdvIdx >= _fdvCount) continue;
                    int dataIdx = BitConverter.ToInt32(_buf, _fdvOff + fdvIdx * FdvStride + 8);
                    if (dataIdx < 0 || dataIdx >= _dvDataSize) continue;

                    string fname = ReadCString(BitConverter.ToInt32(_buf, (int)fieldEntryOff));
                    if (string.IsNullOrEmpty(fname)) continue;
                    string clrType = memberTypes.TryGetValue(fname, out var ct) ? ct : "System.Int32";
                    if (TryDecodeValue(_dvDataOff + dataIdx, clrType, out var val))
                        res.Add(new EnumMemberInfo { Name = fname, Value = val });
                }
            }
            catch
            {
                res.Clear();
            }
            return res;
        }

        private static List<string> BuildNameChain(TypeDefinition td, out string rootNs)
        {
            var chain = new List<string>();
            TypeDefinition cur = td;
            while (cur.DeclaringType != null)
            {
                chain.Add(cur.Name);
                cur = cur.DeclaringType;
            }
            chain.Add(cur.Name);
            rootNs = cur.Namespace ?? "";
            chain.Reverse();
            return chain;
        }

        private int FindTypeDefIndex(List<string> chain, string rootNs)
        {
            string leaf = chain[^1];
            for (int i = 0; i < _tdCount; i++)
            {
                int pos = _tdOff + i * TypeDefStride;
                if (ReadCString(BitConverter.ToInt32(_buf, pos)) != leaf)
                    continue;
                if (MatchesChain(i, chain, rootNs))
                    return i;
            }
            return -1;
        }

        private bool MatchesChain(int tdIdx, List<string> chain, string rootNs)
        {
            int cur = tdIdx;
            for (int k = chain.Count - 1; k >= 0; k--)
            {
                if (cur < 0 || cur >= _tdCount) return false;
                int pos = _tdOff + cur * TypeDefStride;
                if (ReadCString(BitConverter.ToInt32(_buf, pos)) != chain[k])
                    return false;
                int declByval = BitConverter.ToInt32(_buf, pos + 12);
                if (k == 0)
                    return declByval < 0 && ReadCString(BitConverter.ToInt32(_buf, pos + 4)) == rootNs;
                if (!_byvalToTd.TryGetValue(declByval, out cur))
                    return false;
            }
            return false;
        }

        private int FindFieldDefaultValue(int fieldIndex)
        {
            if (fieldIndex < 0 || _fdvCount <= 0) return -1;
            int lo = 0, hi = _fdvCount - 1;
            while (lo <= hi)
            {
                int mid = lo + ((hi - lo) >> 1);
                long entryOff = (long)_fdvOff + (long)mid * FdvStride;
                if (entryOff < 0 || entryOff + FdvStride > _buf.Length) return -1;
                int k = BitConverter.ToInt32(_buf, (int)entryOff);
                if (k == fieldIndex) return mid;
                if (k < fieldIndex) lo = mid + 1; else hi = mid - 1;
            }
            return -1;
        }

        private bool TryDecodeValue(int pos, string clrType, out object value)
        {
            value = null;
            if (pos < _dvDataOff || pos >= _dvDataOff + _dvDataSize) return false;
            int p = pos;
            try
            {
                switch (clrType)
                {
                    case "System.Boolean": value = _buf[p] != 0; return true;
                    case "System.SByte": value = (sbyte)_buf[p]; return true;
                    case "System.Byte": value = _buf[p]; return true;
                    case "System.Int16": value = BitConverter.ToInt16(_buf, p); return true;
                    case "System.UInt16": value = BitConverter.ToUInt16(_buf, p); return true;
                    case "System.Char": value = (char)BitConverter.ToUInt16(_buf, p); return true;
                    case "System.Int32": value = _version >= 29 ? ReadCompInt32(ref p) : BitConverter.ToInt32(_buf, p); return true;
                    case "System.UInt32": value = _version >= 29 ? ReadCompUInt32(ref p) : BitConverter.ToUInt32(_buf, p); return true;
                    case "System.Int64": value = BitConverter.ToInt64(_buf, p); return true;
                    case "System.UInt64": value = BitConverter.ToUInt64(_buf, p); return true;
                    case "System.Single": value = BitConverter.ToSingle(_buf, p); return true;
                    case "System.Double": value = BitConverter.ToDouble(_buf, p); return true;
                    case "System.String":
                        int len;
                        if (_version >= 29) { len = ReadCompInt32(ref p); }
                        else { len = BitConverter.ToInt32(_buf, p); p += 4; }
                        if (len < 0) { value = null; return true; }
                        if ((long)p + len > _buf.Length) return false;
                        value = Encoding.UTF8.GetString(_buf, p, len);
                        return true;
                    default:
                        value = _version >= 29 ? ReadCompInt32(ref p) : BitConverter.ToInt32(_buf, p);
                        return true;
                }
            }
            catch
            {
                return false;
            }
        }

        private uint ReadCompUInt32(ref int p)
        {
            byte b = _buf[p++];
            if ((b & 0x80) == 0) return b;
            if ((b & 0xC0) == 0x80) return (uint)(((b & 0x7F) << 8) | _buf[p++]);
            if ((b & 0xE0) == 0xC0) return (uint)(((b & 0x3F) << 24) | (_buf[p++] << 16) | (_buf[p++] << 8) | _buf[p++]);
            if (b == 0xF0) { uint v = BitConverter.ToUInt32(_buf, p); p += 4; return v; }
            if (b == 0xFE) return uint.MaxValue - 1;
            if (b == 0xFF) return uint.MaxValue;
            throw new InvalidDataException("Invalid IL2CPP compressed uint32.");
        }

        private int ReadCompInt32(ref int p)
        {
            uint enc = ReadCompUInt32(ref p);
            if (enc == uint.MaxValue) return int.MinValue;
            bool neg = (enc & 1) != 0;
            enc >>= 1;
            return neg ? -(int)(enc + 1) : (int)enc;
        }

        private string ReadCString(int idx)
        {
            if (idx < 0 || idx >= _strSize) return "";
            int start = _strOff + idx;
            int limit = _strOff + _strSize;
            if (start < 0 || start >= _buf.Length) return "";
            int end = start;
            while (end < limit && end < _buf.Length && _buf[end] != 0) end++;
            return Encoding.UTF8.GetString(_buf, start, end - start);
        }
    }
}
