using System;
using System.Numerics;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;

namespace SMBM.LabUpdater
{
    /// <summary>
    /// Pure C# 5 RFC 8032 Ed25519 signature verifier using System.Numerics.BigInteger & SHA-512.
    /// Zero external dependencies. Cross-verified directly against Node.js crypto.sign('ed25519').
    /// </summary>
    internal static class Ed25519Verifier
    {
        // p = 2^255 - 19
        private static readonly BigInteger P = BigInteger.Pow(2, 255) - 19;
        // l = 2^252 + 27742317777372353535851937790883648493
        private static readonly BigInteger L =
            BigInteger.Pow(2, 252) + BigInteger.Parse("27742317777372353535851937790883648493");
        // d = -121665 / 121666 mod p
        private static readonly BigInteger D = Mod(new BigInteger(-121665) * ModInv(new BigInteger(121666), P), P);
        // sqrt(-1) mod p = 2^((p - 1) / 4) mod p
        private static readonly BigInteger SqrtM1 = BigInteger.ModPow(2, (P - 1) / 4, P);
        // Base point B
        private static readonly BigInteger[] BasePoint = MakeBasePoint();

        // RFC 8410 DER prefix for Ed25519 SubjectPublicKeyInfo (12 bytes + 32-byte raw key = 44 bytes)
        private static readonly byte[] SpkiPrefix = new byte[] {
            0x30, 0x2A, 0x30, 0x05, 0x06, 0x03, 0x2B, 0x65, 0x70, 0x03, 0x21, 0x00
        };

        private static BigInteger Mod(BigInteger x, BigInteger m)
        {
            BigInteger r = x % m;
            return r < 0 ? r + m : r;
        }

        private static BigInteger ModInv(BigInteger x, BigInteger m)
        {
            return BigInteger.ModPow(Mod(x, m), m - 2, m);
        }

        private static BigInteger[] MakeBasePoint()
        {
            BigInteger y = Mod(new BigInteger(4) * ModInv(new BigInteger(5), P), P);
            BigInteger x = RecoverX(y, 0);
            BigInteger z = BigInteger.One;
            BigInteger t = Mod(x * y, P);
            return new BigInteger[] { x, y, z, t };
        }

        private static BigInteger RecoverX(BigInteger y, int sign)
        {
            if (y >= P) return -1;
            BigInteger y2 = Mod(y * y, P);
            BigInteger num = Mod(y2 - 1, P);
            BigInteger den = Mod(D * y2 + 1, P);
            BigInteger x2 = Mod(num * ModInv(den, P), P);
            if (x2 == 0)
            {
                return sign != 0 ? -1 : BigInteger.Zero;
            }
            BigInteger x = BigInteger.ModPow(x2, (P + 3) / 8, P);
            if (Mod(x * x - x2, P) != 0)
            {
                x = Mod(x * SqrtM1, P);
            }
            if (Mod(x * x - x2, P) != 0)
            {
                return -1;
            }
            if ((int)(x & 1) != sign)
            {
                x = P - x;
            }
            return x;
        }

        private static BigInteger[] PointAdd(BigInteger[] pt1, BigInteger[] pt2)
        {
            BigInteger A = Mod((pt1[1] - pt1[0]) * (pt2[1] - pt2[0]), P);
            BigInteger B = Mod((pt1[1] + pt1[0]) * (pt2[1] + pt2[0]), P);
            BigInteger C = Mod(2 * pt1[3] * pt2[3] * D, P);
            BigInteger Dd = Mod(2 * pt1[2] * pt2[2], P);
            BigInteger E = Mod(B - A, P);
            BigInteger F = Mod(Dd - C, P);
            BigInteger G = Mod(Dd + C, P);
            BigInteger H = Mod(B + A, P);
            return new BigInteger[] {
                Mod(E * F, P),
                Mod(G * H, P),
                Mod(F * G, P),
                Mod(E * H, P)
            };
        }

        private static BigInteger[] ScalarMul(BigInteger s, BigInteger[] pt)
        {
            BigInteger[] res = new BigInteger[] { BigInteger.Zero, BigInteger.One, BigInteger.One, BigInteger.Zero };
            BigInteger[] add = pt;
            BigInteger k = s;
            while (k > 0)
            {
                if ((k & 1) == 1)
                {
                    res = PointAdd(res, add);
                }
                add = PointAdd(add, add);
                k >>= 1;
            }
            return res;
        }

        private static bool PointsEqual(BigInteger[] a, BigInteger[] b)
        {
            if (Mod(a[0] * b[2] - b[0] * a[2], P) != 0) return false;
            if (Mod(a[1] * b[2] - b[1] * a[2], P) != 0) return false;
            return true;
        }

        private static BigInteger[] DecodePoint(byte[] enc)
        {
            if (enc == null || enc.Length != 32) return null;
            byte[] copy = new byte[33];
            Array.Copy(enc, 0, copy, 0, 32);
            int sign = (copy[31] & 0x80) != 0 ? 1 : 0;
            copy[31] &= 0x7F;
            BigInteger y = new BigInteger(copy);
            if (y >= P) return null;
            BigInteger x = RecoverX(y, sign);
            if (x < 0) return null;
            return new BigInteger[] { x, y, BigInteger.One, Mod(x * y, P) };
        }

        private static BigInteger FromLittleEndian(byte[] bytes, int offset, int length)
        {
            byte[] buf = new byte[length + 1];
            Array.Copy(bytes, offset, buf, 0, length);
            buf[length] = 0; // force unsigned positive
            return new BigInteger(buf);
        }

        public static byte[] ExtractRawPublicKeyFromPem(string pem)
        {
            if (string.IsNullOrEmpty(pem)) return null;
            if (pem.IndexOf("PRIVATE KEY", StringComparison.OrdinalIgnoreCase) >= 0) return null;
            string body = Regex.Replace(pem, "-----BEGIN [A-Z0-9 ]+-----|-----END [A-Z0-9 ]+-----|\\s+", "");
            byte[] der;
            try
            {
                der = Convert.FromBase64String(body);
            }
            catch
            {
                return null;
            }
            if (der.Length != 44) return null;
            for (int i = 0; i < SpkiPrefix.Length; i++)
            {
                if (der[i] != SpkiPrefix[i]) return null;
            }
            byte[] raw = new byte[32];
            Array.Copy(der, 12, raw, 0, 32);
            return raw;
        }

        public static bool VerifyPem(byte[] message, byte[] signature, string publicKeyPem)
        {
            byte[] rawKey = ExtractRawPublicKeyFromPem(publicKeyPem);
            if (rawKey == null) return false;
            return Verify(message, signature, rawKey);
        }

        public static bool Verify(byte[] message, byte[] signature, byte[] publicKey32)
        {
            if (message == null || signature == null || publicKey32 == null) return false;
            if (signature.Length != 64 || publicKey32.Length != 32) return false;

            BigInteger[] A = DecodePoint(publicKey32);
            if (A == null) return false;

            byte[] rBytes = new byte[32];
            Array.Copy(signature, 0, rBytes, 0, 32);
            BigInteger[] R = DecodePoint(rBytes);
            if (R == null) return false;

            BigInteger S = FromLittleEndian(signature, 32, 32);
            if (S < 0 || S >= L) return false;

            byte[] digest;
            using (SHA512 sha = SHA512.Create())
            {
                byte[] combined = new byte[32 + 32 + message.Length];
                Array.Copy(rBytes, 0, combined, 0, 32);
                Array.Copy(publicKey32, 0, combined, 32, 32);
                Array.Copy(message, 0, combined, 64, message.Length);
                digest = sha.ComputeHash(combined);
            }

            BigInteger k = Mod(FromLittleEndian(digest, 0, digest.Length), L);
            BigInteger[] lhs = ScalarMul(S, BasePoint);
            BigInteger[] rhs = PointAdd(R, ScalarMul(k, A));
            return PointsEqual(lhs, rhs);
        }
    }
}
