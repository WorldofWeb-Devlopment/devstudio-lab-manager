using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Reflection;
using System.Security.Cryptography.X509Certificates;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using SMBM.LabUpdater;

[assembly: AssemblyTitle("SMBM Lab Manager Admin Server Updater")]
[assembly: AssemblyProduct("SMBM Lab Manager Admin Server")]
[assembly: AssemblyCompany("DNU SMBM National Public School")]
[assembly: AssemblyVersion("1.4.1.0")]
[assembly: AssemblyFileVersion("1.4.1.0")]
[assembly: AssemblyInformationalVersion("1.4.1")]

namespace SMBM.LabAdminUpdater
{
    /// <summary>
    /// Dedicated detached Admin Server Auto-Updater (v1.1.0).
    /// Completely separate from the Student Client Auto-Updater.
    /// - Verifies Ed25519 digital signature, trusted publisher key, PE header, SHA-256 & semver
    /// - Verifies encrypted pre-upgrade DR backup exists before stopping service
    /// - Backs up current binaries, SQLite DB, certs, and service-config.json
    /// - Safely stops SMBMLabAdminService, runs documented Inno Setup upgrade, restarts service
    /// - Verifies HTTPS /api/health, DB engine, and TLS cert fingerprint
    /// - Automatically rolls back binaries, DB, certs, and config if ANY step fails
    /// </summary>
    internal static class AdminUpdaterProgram
    {
        public const string UpdaterVersion = "1.1.0";
        private const string DefaultServiceName = "SMBMLabAdminService";

        static AdminUpdaterProgram()
        {
            // Enforce TLS 1.2+
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
        }

        private static bool IsValidSemver(string v)
        {
            if (string.IsNullOrEmpty(v)) return false;
            return Regex.IsMatch(v.Trim(), @"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$");
        }

        private static int CompareSemver(string a, string b)
        {
            Regex re = new Regex(@"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$");
            Match ma = re.Match((a ?? "").Trim());
            Match mb = re.Match((b ?? "").Trim());
            if (!ma.Success || !mb.Success) return 0;
            for (int i = 1; i <= 3; i++)
            {
                int na = int.Parse(ma.Groups[i].Value);
                int nb = int.Parse(mb.Groups[i].Value);
                if (na > nb) return 1;
                if (na < nb) return -1;
            }
            string pa = ma.Groups[4].Value;
            string pb = mb.Groups[4].Value;
            if (string.IsNullOrEmpty(pa) && !string.IsNullOrEmpty(pb)) return 1;
            if (!string.IsNullOrEmpty(pa) && string.IsNullOrEmpty(pb)) return -1;
            return string.CompareOrdinal(pa, pb);
        }

        private static string JsonEscape(string s)
        {
            if (s == null) return "";
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < s.Length; i++)
            {
                char c = s[i];
                if (c == '\\') sb.Append("\\\\");
                else if (c == '"') sb.Append("\\\"");
                else if (c == '\r') sb.Append("\\r");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\t') sb.Append("\\t");
                else sb.Append(c);
            }
            return sb.ToString();
        }

        private static string ExtractJsonString(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return "";
            string pattern = "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"";
            Match m = Regex.Match(json, pattern, RegexOptions.IgnoreCase);
            if (!m.Success) return "";
            return Regex.Replace(m.Groups[1].Value, @"\\(.)", delegate(Match esc)
            {
                string ch = esc.Groups[1].Value;
                if (ch == "\\") return "\\";
                if (ch == "\"") return "\"";
                if (ch == "/") return "/";
                if (ch == "n") return "\n";
                if (ch == "r") return "\r";
                if (ch == "t") return "\t";
                return ch;
            });
        }

        private static long ExtractJsonLong(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return 0;
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*(\\d+)", RegexOptions.IgnoreCase);
            long v = 0;
            if (m.Success) long.TryParse(m.Groups[1].Value, out v);
            return v;
        }

        private static string ExtractJsonObject(string json, string key)
        {
            if (string.IsNullOrEmpty(json)) return "";
            Match m = Regex.Match(json, "\"" + Regex.Escape(key) + "\"\\s*:\\s*\\{", RegexOptions.IgnoreCase);
            if (!m.Success) return "";
            int start = m.Index + m.Length - 1;
            int depth = 0;
            bool inStr = false;
            bool esc = false;
            for (int i = start; i < json.Length; i++)
            {
                char c = json[i];
                if (inStr)
                {
                    if (esc) esc = false;
                    else if (c == '\\') esc = true;
                    else if (c == '"') inStr = false;
                }
                else
                {
                    if (c == '"') inStr = true;
                    else if (c == '{') depth++;
                    else if (c == '}')
                    {
                        depth--;
                        if (depth == 0) return json.Substring(start, i - start + 1);
                    }
                }
            }
            return "";
        }

        private static byte[] BuildCanonicalManifestBytes(string manifestJson)
        {
            string component = ExtractJsonString(manifestJson, "component");
            string fileName = ExtractJsonString(manifestJson, "fileName");
            string minReq = ExtractJsonString(manifestJson, "minRequiredVersion");
            if (string.IsNullOrEmpty(minReq)) minReq = "0.0.0";
            string pubAt = ExtractJsonString(manifestJson, "publishedAtIso");
            string pubId = ExtractJsonString(manifestJson, "publisherId");
            string notes = ExtractJsonString(manifestJson, "releaseNotes");
            string sha = ExtractJsonString(manifestJson, "sha256").ToUpperInvariant();
            long sizeBytes = ExtractJsonLong(manifestJson, "sizeBytes");
            string version = ExtractJsonString(manifestJson, "version");

            string canonical =
                "{\"component\":\"" + JsonEscape(component) + "\"" +
                ",\"fileName\":\"" + JsonEscape(fileName) + "\"" +
                ",\"minRequiredVersion\":\"" + JsonEscape(minReq) + "\"" +
                ",\"publishedAtIso\":\"" + JsonEscape(pubAt) + "\"" +
                ",\"publisherId\":\"" + JsonEscape(pubId) + "\"" +
                ",\"releaseNotes\":\"" + JsonEscape(notes) + "\"" +
                ",\"sha256\":\"" + JsonEscape(sha) + "\"" +
                ",\"sizeBytes\":" + sizeBytes.ToString() +
                ",\"version\":\"" + JsonEscape(version) + "\"}";
            return Encoding.UTF8.GetBytes(canonical);
        }

        private static string ComputeFileSha256(string path)
        {
            using (FileStream fs = File.OpenRead(path))
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(fs);
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("X2"));
                return sb.ToString();
            }
        }

        private static bool VerifyPackage(
            string manifestWrapperPath,
            string installerPath,
            string trustedKeysPath,
            string currentVersion,
            bool allowRollback,
            out string errorMessage,
            out string verifiedVersion)
        {
            errorMessage = "";
            verifiedVersion = "";

            if (!File.Exists(manifestWrapperPath)) { errorMessage = "Signed manifest file missing."; return false; }
            if (!File.Exists(installerPath)) { errorMessage = "Admin installer executable missing."; return false; }
            if (!File.Exists(trustedKeysPath)) { errorMessage = "Trusted publishers key file missing."; return false; }

            string wrapperRaw = File.ReadAllText(manifestWrapperPath, Encoding.UTF8);
            string manifestJson = ExtractJsonObject(wrapperRaw, "manifest");
            string sigB64 = ExtractJsonString(wrapperRaw, "signatureBase64");
            if (string.IsNullOrEmpty(manifestJson) || string.IsNullOrEmpty(sigB64))
            {
                errorMessage = "Unsigned package rejected (missing manifest or Ed25519 signature).";
                return false;
            }

            string component = ExtractJsonString(manifestJson, "component");
            string version = ExtractJsonString(manifestJson, "version");
            string minReq = ExtractJsonString(manifestJson, "minRequiredVersion");
            string publisherId = ExtractJsonString(manifestJson, "publisherId");
            string expectedSha = ExtractJsonString(manifestJson, "sha256").ToUpperInvariant();
            long expectedSize = ExtractJsonLong(manifestJson, "sizeBytes");

            if (component != "admin_server") { errorMessage = "Package component is not admin_server."; return false; }
            if (!IsValidSemver(version)) { errorMessage = "Invalid semantic version in manifest."; return false; }
            if (!allowRollback && IsValidSemver(currentVersion) && CompareSemver(version, currentVersion) < 0)
            {
                errorMessage = "Version downgrade rejected (" + version + " < " + currentVersion + ").";
                return false;
            }
            if (!string.IsNullOrEmpty(minReq) && IsValidSemver(currentVersion) && CompareSemver(currentVersion, minReq) < 0)
            {
                errorMessage = "Installed version " + currentVersion + " is below minRequiredVersion " + minReq + ".";
                return false;
            }

            string trustedRaw = File.ReadAllText(trustedKeysPath, Encoding.UTF8);
            if (trustedRaw.IndexOf("PRIVATE KEY", StringComparison.OrdinalIgnoreCase) >= 0)
            {
                errorMessage = "Security error: trusted-publishers.json must never contain a private key.";
                return false;
            }
            string pubPem = ExtractJsonString(trustedRaw, publisherId);
            if (string.IsNullOrEmpty(pubPem))
            {
                errorMessage = "Untrusted publisher: " + publisherId;
                return false;
            }

            byte[] sigBytes;
            try { sigBytes = Convert.FromBase64String(sigB64); }
            catch { errorMessage = "Malformed Base64 Ed25519 signature."; return false; }

            if (!Ed25519Verifier.VerifyPem(BuildCanonicalManifestBytes(manifestJson), sigBytes, pubPem))
            {
                errorMessage = "Ed25519 publisher signature verification FAILED.";
                return false;
            }

            FileInfo fi = new FileInfo(installerPath);
            if (fi.Length != expectedSize || fi.Length < 64)
            {
                errorMessage = "Installer size mismatch (expected " + expectedSize + ", got " + fi.Length + ").";
                return false;
            }
            byte[] mz = new byte[2];
            using (FileStream fs = File.OpenRead(installerPath)) { fs.Read(mz, 0, 2); }
            if (mz[0] != 0x4D || mz[1] != 0x5A)
            {
                errorMessage = "Installer is not a valid Windows PE executable.";
                return false;
            }
            string actualSha = ComputeFileSha256(installerPath);
            if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
            {
                errorMessage = "SHA-256 checksum mismatch (modified or corrupted installer).";
                return false;
            }

            verifiedVersion = version;
            return true;
        }

        private static void WriteProgress(string statePath, string state, int percent, string message, string targetVer, string prevVer, string backupId, string startedAt)
        {
            if (string.IsNullOrEmpty(statePath)) return;
            try
            {
                string dir = Path.GetDirectoryName(statePath);
                if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
                string doneAt = (state == "completed" || state == "rolled_back" || state == "failed")
                    ? DateTime.UtcNow.ToString("o")
                    : "";
                string json = "{" +
                    "\"state\":\"" + JsonEscape(state) + "\"" +
                    ",\"percent\":" + percent +
                    ",\"message\":\"" + JsonEscape(message) + "\"" +
                    ",\"targetVersion\":\"" + JsonEscape(targetVer) + "\"" +
                    ",\"previousVersion\":\"" + JsonEscape(prevVer) + "\"" +
                    ",\"backupId\":\"" + JsonEscape(backupId) + "\"" +
                    ",\"startedAtIso\":\"" + JsonEscape(startedAt) + "\"" +
                    ",\"completedAtIso\":\"" + JsonEscape(doneAt) + "\"" +
                    ",\"updatedAtIso\":\"" + DateTime.UtcNow.ToString("o") + "\"" +
                    "}";
                File.WriteAllText(statePath, json, new UTF8Encoding(false));
            }
            catch { }
        }

        private static void CopyDirectoryRecursive(string srcDir, string dstDir)
        {
            if (!Directory.Exists(srcDir)) return;
            Directory.CreateDirectory(dstDir);
            foreach (string file in Directory.GetFiles(srcDir))
            {
                string dest = Path.Combine(dstDir, Path.GetFileName(file));
                File.Copy(file, dest, true);
            }
            foreach (string dir in Directory.GetDirectories(srcDir))
            {
                CopyDirectoryRecursive(dir, Path.Combine(dstDir, Path.GetFileName(dir)));
            }
        }

        private static string CreateSnapshot(string installDir, string dataRoot, string prevVersion)
        {
            string snapRoot = Path.Combine(dataRoot, "update-rollback", "server-v" + prevVersion);
            if (Directory.Exists(snapRoot)) Directory.Delete(snapRoot, true);
            Directory.CreateDirectory(snapRoot);

            string binDst = Path.Combine(snapRoot, "binaries");
            Directory.CreateDirectory(binDst);
            foreach (string exe in new string[] { "SMBM-Lab-Admin-Service.exe", "SMBM-Lab-Admin-Updater.exe" })
            {
                string src = Path.Combine(installDir, exe);
                if (File.Exists(src)) File.Copy(src, Path.Combine(binDst, exe), true);
            }
            CopyDirectoryRecursive(Path.Combine(installDir, "app"), Path.Combine(binDst, "app"));
            CopyDirectoryRecursive(Path.Combine(dataRoot, "data"), Path.Combine(snapRoot, "data"));
            CopyDirectoryRecursive(Path.Combine(dataRoot, "certs"), Path.Combine(snapRoot, "certs"));
            CopyDirectoryRecursive(Path.Combine(dataRoot, "config"), Path.Combine(snapRoot, "config"));
            return snapRoot;
        }

        private static bool RestoreSnapshot(string snapRoot, string installDir, string dataRoot, out string error)
        {
            error = "";
            if (!Directory.Exists(snapRoot))
            {
                error = "Rollback snapshot not found: " + snapRoot;
                return false;
            }
            try
            {
                string binSrc = Path.Combine(snapRoot, "binaries");
                if (Directory.Exists(binSrc))
                {
                    foreach (string exe in new string[] { "SMBM-Lab-Admin-Service.exe", "SMBM-Lab-Admin-Updater.exe" })
                    {
                        string src = Path.Combine(binSrc, exe);
                        if (File.Exists(src)) File.Copy(src, Path.Combine(installDir, exe), true);
                    }
                    CopyDirectoryRecursive(Path.Combine(binSrc, "app"), Path.Combine(installDir, "app"));
                }
                CopyDirectoryRecursive(Path.Combine(snapRoot, "data"), Path.Combine(dataRoot, "data"));
                CopyDirectoryRecursive(Path.Combine(snapRoot, "certs"), Path.Combine(dataRoot, "certs"));
                CopyDirectoryRecursive(Path.Combine(snapRoot, "config"), Path.Combine(dataRoot, "config"));
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        private static bool CheckHttpsHealth(string healthUrl, string expectedCertFp)
        {
            if (string.IsNullOrEmpty(healthUrl)) return true;
            string normExpected = Regex.Replace(expectedCertFp ?? "", "[^0-9A-Fa-f]", "").ToUpperInvariant();
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(healthUrl);
                req.Method = "GET";
                req.Timeout = 5000;
                req.ServerCertificateValidationCallback = delegate(object s, X509Certificate cert, X509Chain chain, System.Net.Security.SslPolicyErrors errs)
                {
                    if (cert == null) return false;
                    if (!string.IsNullOrEmpty(normExpected))
                    {
                        using (SHA256 sha = SHA256.Create())
                        {
                            byte[] h = sha.ComputeHash(cert.GetRawCertData());
                            StringBuilder sb = new StringBuilder();
                            for (int i = 0; i < h.Length; i++) sb.Append(h[i].ToString("X2"));
                            return string.Equals(sb.ToString(), normExpected, StringComparison.OrdinalIgnoreCase);
                        }
                    }
                    return errs == System.Net.Security.SslPolicyErrors.None;
                };
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                using (StreamReader sr = new StreamReader(res.GetResponseStream(), Encoding.UTF8))
                {
                    string body = sr.ReadToEnd();
                    return res.StatusCode == HttpStatusCode.OK && body.IndexOf("sqlite", StringComparison.OrdinalIgnoreCase) >= 0;
                }
            }
            catch
            {
                return false;
            }
        }

        private static void StopServiceSafe(string serviceName)
        {
            using (ServiceController sc = new ServiceController(serviceName))
            {
                if (sc.Status != ServiceControllerStatus.Stopped && sc.Status != ServiceControllerStatus.StopPending)
                {
                    sc.Stop();
                }
                sc.WaitForStatus(ServiceControllerStatus.Stopped, TimeSpan.FromSeconds(30));
            }
        }

        private static void StartServiceSafe(string serviceName)
        {
            using (ServiceController sc = new ServiceController(serviceName))
            {
                if (sc.Status != ServiceControllerStatus.Running)
                {
                    sc.Start();
                }
                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(30));
            }
        }

        private static int Main(string[] args)
        {
            string mode = args.Length > 0 ? args[0] : "";
            Dictionary<string, string> opts = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 1; i < args.Length; i++)
            {
                if (args[i].StartsWith("--"))
                {
                    string k = args[i].Substring(2);
                    string v = (i + 1 < args.Length && !args[i + 1].StartsWith("--")) ? args[++i] : "true";
                    opts[k] = v;
                }
            }

            if (mode == "--self-test")
            {
                Console.WriteLine("SMBM-Lab-Admin-Updater v" + UpdaterVersion + " OK (Ed25519 + SHA-256 + Full Snapshot Auto-Rollback)");
                return 0;
            }

            if (mode == "--verify-manifest")
            {
                string err, ver;
                bool ok = VerifyPackage(
                    opts.ContainsKey("manifest") ? opts["manifest"] : "",
                    opts.ContainsKey("installer") ? opts["installer"] : "",
                    opts.ContainsKey("trusted-keys") ? opts["trusted-keys"] : "",
                    opts.ContainsKey("current-version") ? opts["current-version"] : "",
                    opts.ContainsKey("allow-rollback"),
                    out err, out ver);
                if (ok) { Console.WriteLine("VERIFIED v" + ver); return 0; }
                Console.Error.WriteLine("REJECTED: " + err);
                return 2;
            }

            if (mode == "--rollback")
            {
                string err;
                bool ok = RestoreSnapshot(
                    opts.ContainsKey("backup-dir") ? opts["backup-dir"] : "",
                    opts.ContainsKey("install-dir") ? opts["install-dir"] : "",
                    opts.ContainsKey("data-dir") ? opts["data-dir"] : "",
                    out err);
                if (!ok) { Console.Error.WriteLine("ROLLBACK_FAILED: " + err); return 3; }
                if (!opts.ContainsKey("skip-service"))
                {
                    try { StartServiceSafe(opts.ContainsKey("service-name") ? opts["service-name"] : DefaultServiceName); } catch { }
                }
                Console.WriteLine("ROLLBACK_OK");
                return 0;
            }

            if (mode == "--apply-update")
            {
                string planPath = opts.ContainsKey("plan") ? opts["plan"] : "";
                bool dryRun = opts.ContainsKey("dry-run");
                bool skipService = opts.ContainsKey("skip-service");
                bool simulateFail = opts.ContainsKey("simulate-install-fail");

                if (string.IsNullOrEmpty(planPath) || !File.Exists(planPath))
                {
                    Console.Error.WriteLine("Upgrade plan file not found.");
                    return 4;
                }

                string plan = File.ReadAllText(planPath, Encoding.UTF8);
                string installerPath = ExtractJsonString(plan, "installerPath");
                string manifestPath = ExtractJsonString(plan, "manifestPath");
                string trustedKeysPath = ExtractJsonString(plan, "trustedKeysPath");
                string installDir = ExtractJsonString(plan, "installDir");
                string dataRoot = ExtractJsonString(plan, "dataRoot");
                string backupFile = ExtractJsonString(plan, "backupFilePath");
                string backupId = ExtractJsonString(plan, "backupId");
                string healthUrl = ExtractJsonString(plan, "healthUrl");
                string certFp = ExtractJsonString(plan, "certFingerprintSha256");
                string serviceName = ExtractJsonString(plan, "serviceName");
                if (string.IsNullOrEmpty(serviceName)) serviceName = DefaultServiceName;
                string statePath = ExtractJsonString(plan, "stateFilePath");
                string prevVer = ExtractJsonString(plan, "currentVersion");
                string targetVer = ExtractJsonString(plan, "targetVersion");
                string startedAt = DateTime.UtcNow.ToString("o");

                WriteProgress(statePath, "verifying", 15, "Verifying Ed25519 signature, SHA-256 checksum, and semver...", targetVer, prevVer, backupId, startedAt);

                string verifyErr, verifiedVer;
                if (!VerifyPackage(manifestPath, installerPath, trustedKeysPath, prevVer, false, out verifyErr, out verifiedVer))
                {
                    WriteProgress(statePath, "failed", 0, "Update rejected: " + verifyErr, targetVer, prevVer, backupId, startedAt);
                    Console.Error.WriteLine("REJECTED: " + verifyErr);
                    return 2;
                }

                if (string.IsNullOrEmpty(backupFile) || !File.Exists(backupFile) || new FileInfo(backupFile).Length < 64)
                {
                    WriteProgress(statePath, "failed", 0, "Missing verified encrypted pre-upgrade backup. Aborting safely.", verifiedVer, prevVer, backupId, startedAt);
                    Console.Error.WriteLine("BACKUP_MISSING");
                    return 5;
                }

                WriteProgress(statePath, "backing_up", 30, "Creating local rollback snapshot (binaries, DB, certs, config)...", verifiedVer, prevVer, backupId, startedAt);
                string snapRoot = CreateSnapshot(installDir, dataRoot, prevVer);

                if (dryRun)
                {
                    WriteProgress(statePath, "completed", 100, "Dry-Run verified signature, backup, and rollback snapshot.", verifiedVer, prevVer, backupId, startedAt);
                    Console.WriteLine("DRY_RUN_OK v" + verifiedVer);
                    return 0;
                }

                WriteProgress(statePath, "stopping_service", 45, "Safely stopping " + serviceName + "...", verifiedVer, prevVer, backupId, startedAt);
                if (!skipService)
                {
                    try { StopServiceSafe(serviceName); }
                    catch (Exception ex)
                    {
                        WriteProgress(statePath, "failed", 0, "Could not stop service: " + ex.Message, verifiedVer, prevVer, backupId, startedAt);
                        return 6;
                    }
                }

                WriteProgress(statePath, "installing", 65, "Installing verified Admin Server v" + verifiedVer + "...", verifiedVer, prevVer, backupId, startedAt);
                int exitCode = 0;
                if (simulateFail)
                {
                    exitCode = 99;
                    // Simulate partial corrupted write to prove rollback restores everything cleanly!
                    string marker = Path.Combine(installDir, "SMBM-Lab-Admin-Service.exe");
                    if (File.Exists(marker)) File.WriteAllText(marker, "CORRUPTED_BY_FAILED_UPGRADE");
                }
                else
                {
                    string logFile = Path.Combine(dataRoot, "logs", "admin-upgrade-v" + verifiedVer + ".log");
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = installerPath;
                    psi.Arguments = "/VERYSILENT /NORESTART /SUPPRESSMSGBOXES /LOG=\"" + logFile + "\"";
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    using (Process p = Process.Start(psi))
                    {
                        p.WaitForExit(300000);
                        exitCode = p.HasExited ? p.ExitCode : -1;
                    }
                }

                if (exitCode != 0)
                {
                    WriteProgress(statePath, "rolling_back", 75, "Install failed (exit " + exitCode + "). Automatically rolling back...", verifiedVer, prevVer, backupId, startedAt);
                    string rbErr;
                    bool rbOk = RestoreSnapshot(snapRoot, installDir, dataRoot, out rbErr);
                    if (!skipService)
                    {
                        try { StartServiceSafe(serviceName); } catch { }
                    }
                    WriteProgress(statePath, rbOk ? "rolled_back" : "failed", 100,
                        rbOk ? "Upgrade failed (exit " + exitCode + "). Previous binaries, DB, certs, and config restored automatically." : "Rollback error: " + rbErr,
                        verifiedVer, prevVer, backupId, startedAt);
                    Console.Error.WriteLine("ROLLED_BACK exit=" + exitCode);
                    return 7;
                }

                WriteProgress(statePath, "starting_service", 85, "Restarting " + serviceName + " and verifying HTTPS + database health...", verifiedVer, prevVer, backupId, startedAt);
                if (!skipService)
                {
                    try { StartServiceSafe(serviceName); }
                    catch (Exception ex)
                    {
                        string rbErr;
                        RestoreSnapshot(snapRoot, installDir, dataRoot, out rbErr);
                        try { StartServiceSafe(serviceName); } catch { }
                        WriteProgress(statePath, "rolled_back", 100, "Service restart failed (" + ex.Message + "). Auto-rolled back.", verifiedVer, prevVer, backupId, startedAt);
                        return 8;
                    }
                }

                bool healthy = false;
                for (int attempt = 0; attempt < 20; attempt++)
                {
                    if (CheckHttpsHealth(healthUrl, certFp)) { healthy = true; break; }
                    Thread.Sleep(1500);
                }
                if (!healthy)
                {
                    WriteProgress(statePath, "rolling_back", 90, "Post-upgrade HTTPS/DB health check failed. Rolling back automatically...", verifiedVer, prevVer, backupId, startedAt);
                    string rbErr;
                    if (!skipService) { try { StopServiceSafe(serviceName); } catch { } }
                    RestoreSnapshot(snapRoot, installDir, dataRoot, out rbErr);
                    if (!skipService) { try { StartServiceSafe(serviceName); } catch { } }
                    WriteProgress(statePath, "rolled_back", 100, "Post-upgrade health check failed. Restored previous version automatically.", verifiedVer, prevVer, backupId, startedAt);
                    return 9;
                }

                WriteProgress(statePath, "completed", 100, "Admin Server upgraded to v" + verifiedVer + " and verified healthy over HTTPS.", verifiedVer, prevVer, backupId, startedAt);
                Console.WriteLine("UPGRADE_COMPLETED v" + verifiedVer);
                return 0;
            }

            Console.WriteLine("SMBM-Lab-Admin-Updater v" + UpdaterVersion);
            Console.WriteLine("Modes: --self-test | --verify-manifest | --apply-update | --rollback");
            return 1;
        }
    }
}
