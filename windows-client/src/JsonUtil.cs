using System;
using System.Collections.Generic;
using System.Text;

namespace SMBM.LabClient
{
    /// <summary>
    /// Minimal zero-dependency JSON helper compatible with both C# 5 (.NET Framework 4.x)
    /// and .NET 8 without requiring System.Web.Extensions or NuGet packages.
    /// </summary>
    internal static class JsonUtil
    {
        public static string Escape(string value)
        {
            if (value == null) return "null";
            StringBuilder sb = new StringBuilder();
            sb.Append('"');
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                if (c == '"') sb.Append("\\\"");
                else if (c == '\\') sb.Append("\\\\");
                else if (c == '\b') sb.Append("\\b");
                else if (c == '\f') sb.Append("\\f");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\t') sb.Append("\\t");
                else if (c < 0x20) sb.Append("\\u" + ((int)c).ToString("x4"));
                else sb.Append(c);
            }
            sb.Append('"');
            return sb.ToString();
        }

        public static string BuildObject(params string[] keyValuePairs)
        {
            StringBuilder sb = new StringBuilder();
            sb.Append('{');
            for (int i = 0; i + 1 < keyValuePairs.Length; i += 2)
            {
                if (i > 0) sb.Append(',');
                sb.Append(Escape(keyValuePairs[i]));
                sb.Append(':');
                sb.Append(Escape(keyValuePairs[i + 1]));
            }
            sb.Append('}');
            return sb.ToString();
        }

        public static Dictionary<string, string> ParseFlatObject(string json)
        {
            Dictionary<string, string> map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (string.IsNullOrEmpty(json)) return map;

            int idx = 0;
            int len = json.Length;
            SkipWhitespace(json, ref idx);
            if (idx >= len || json[idx] != '{') return map;
            idx++;

            while (idx < len)
            {
                SkipWhitespace(json, ref idx);
                if (idx >= len) break;
                if (json[idx] == '}') break;
                if (json[idx] == ',')
                {
                    idx++;
                    continue;
                }

                string key = ReadString(json, ref idx);
                SkipWhitespace(json, ref idx);
                if (idx >= len || json[idx] != ':') break;
                idx++;
                SkipWhitespace(json, ref idx);

                string val = ReadValue(json, ref idx);
                if (key != null)
                {
                    map[key] = val;
                }
            }
            return map;
        }

        private static void SkipWhitespace(string s, ref int idx)
        {
            while (idx < s.Length && char.IsWhiteSpace(s[idx])) idx++;
        }

        private static string ReadString(string s, ref int idx)
        {
            if (idx >= s.Length || s[idx] != '"') return null;
            idx++;
            StringBuilder sb = new StringBuilder();
            while (idx < s.Length)
            {
                char c = s[idx++];
                if (c == '"') return sb.ToString();
                if (c == '\\' && idx < s.Length)
                {
                    char esc = s[idx++];
                    if (esc == '"') sb.Append('"');
                    else if (esc == '\\') sb.Append('\\');
                    else if (esc == '/') sb.Append('/');
                    else if (esc == 'b') sb.Append('\b');
                    else if (esc == 'f') sb.Append('\f');
                    else if (esc == 'n') sb.Append('\n');
                    else if (esc == 'r') sb.Append('\r');
                    else if (esc == 't') sb.Append('\t');
                    else if (esc == 'u' && idx + 4 <= s.Length)
                    {
                        string hex = s.Substring(idx, 4);
                        int code;
                        if (int.TryParse(hex, System.Globalization.NumberStyles.HexNumber, null, out code))
                        {
                            sb.Append((char)code);
                        }
                        idx += 4;
                    }
                }
                else
                {
                    sb.Append(c);
                }
            }
            return sb.ToString();
        }

        private static string ReadValue(string s, ref int idx)
        {
            if (idx >= s.Length) return "";
            char c = s[idx];
            if (c == '"')
            {
                return ReadString(s, ref idx);
            }
            if (c == '{' || c == '[')
            {
                char open = c;
                char close = (c == '{') ? '}' : ']';
                int start = idx;
                int depth = 1;
                idx++;
                bool inStr = false;
                while (idx < s.Length && depth > 0)
                {
                    char ch = s[idx++];
                    if (ch == '"' && (idx < 2 || s[idx - 2] != '\\')) inStr = !inStr;
                    if (!inStr)
                    {
                        if (ch == open) depth++;
                        else if (ch == close) depth--;
                    }
                }
                return s.Substring(start, idx - start);
            }
            int vStart = idx;
            while (idx < s.Length && s[idx] != ',' && s[idx] != '}' && !char.IsWhiteSpace(s[idx]))
            {
                idx++;
            }
            string raw = s.Substring(vStart, idx - vStart);
            if (raw == "null") return null;
            return raw;
        }
    }
}
