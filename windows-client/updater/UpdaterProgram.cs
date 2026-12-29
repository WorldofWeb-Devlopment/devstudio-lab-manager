using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using SMBM.LabClient;

namespace SMBM.LabUpdater
{
    /// <summary>
    /// Dedicated Student Client Auto-Updater component (v1.1.0).
    /// - Offline LAN HTTPS only (zero public internet dependency)
    /// - Verifies Ed25519 publisher digital signatures (RFC 8032), SHA-256 checksums, PE header & semver
    /// - Defers installation if an interactive student session is active (writes tray notification signal)
    /// - Backs up previous working binaries and rolls back automatically on failure
    /// - Preserves device-config.json, enrollment, device identity, student accounts, profiles & files
    /// </summary>
    internal static class UpdaterProgram
    {
        public const string UpdaterVersion = "1.1.0";
        private const string ServiceName = "SMBMLabClientService";

        private static readonly string DefaultDataRoot = Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
            "SMBM Lab Manager");

        private static readonly string[] CoreBinaries = new string[] {
            "SMBM-Lab-Client.exe",
            "SMBM-Lab-Service.exe",
            "SMBM-Lab-Tray.exe",
            "SMBM-Lab-Updater.exe"
        };

        [DllImport("kernel32.dll")]
        private static extern uint WTSGetActiveConsoleSessionId();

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

        /// <summary>
        /// Builds the exact canonical JSON byte sequence matching backend/src/updateRoutes.mjs buildCanonicalManifestBytes().
        /// Keys in strict alphabetical order!
        /// </summary>
        public static byte[] BuildCanonicalManifestBytes(Dictionary<string, string> manifest)
        {
            string component = GetField(manifest, "component");
            string fileName = GetField(manifest, "fileName");
            string minReq = GetField(manifest, "minRequiredVersion");
            if (string.IsNullOrEmpty(minReq)) minReq = "0.0.0";
            string pubAt = GetField(manifest, "publishedAtIso");
            string pubId = GetField(manifest, "publisherId");
            string notes = GetField(manifest, "releaseNotes");
            string sha = GetField(manifest, "sha256").ToUpperInvariant();
            string sizeStr = GetField(manifest, "sizeBytes");
            long sizeBytes = 0;
            long.TryParse(sizeStr, out sizeBytes);
            string version = GetField(manifest, "version");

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

        private static string GetField(Dictionary<string, string> d, string key)
        {
            string val;
            return (d != null && d.TryGetValue(key, out val) && val != null) ? val : "";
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

        private static string LoadTrustedPublisherKey(string trustedKeysJsonPath, string publisherId)
        {
            if (string.IsNullOrEmpty(trustedKeysJsonPath) || !File.Exists(trustedKeysJsonPath)) return null;
            string raw = File.ReadAllText(trustedKeysJsonPath, Encoding.UTF8);
            Dictionary<string, string> map = JsonUtil.ParseFlatObject(raw);
            string pem;
            if (map.TryGetValue(publisherId, out pem) && !string.IsNullOrEmpty(pem)) return pem;
            return null;
        }

        private static bool VerifyPackage(
            string manifestWrapperJsonPath,
            string installerPath,
            string trustedKeysPath,
            string currentVersion,
            bool allowRollback,
            out string errorMessage,
            out string verifiedVersion)
        {
            errorMessage = "";
            verifiedVersion = "";

            if (!File.Exists(manifestWrapperJsonPath)) { errorMessage = "Manifest file missing."; return false; }
            if (!File.Exists(installerPath)) { errorMessage = "Installer executable missing."; return false; }

            Dictionary<string, string> wrapper = JsonUtil.ParseFlatObject(File.ReadAllText(manifestWrapperJsonPath, Encoding.UTF8));
            string manifestRaw = GetField(wrapper, "manifest");
            string sigB64 = GetField(wrapper, "signatureBase64");
            if (string.IsNullOrEmpty(manifestRaw) || string.IsNullOrEmpty(sigB64))
            {
                errorMessage = "Manifest or Ed25519 signature missing (unsigned package rejected).";
                return false;
            }

            Dictionary<string, string> manifest = JsonUtil.ParseFlatObject(manifestRaw);
            string component = GetField(manifest, "component");
            string version = GetField(manifest, "version");
            string minReq = GetField(manifest, "minRequiredVersion");
            string publisherId = GetField(manifest, "publisherId");
            string expectedSha = GetField(manifest, "sha256").ToUpperInvariant();
            long expectedSize = 0;
            long.TryParse(GetField(manifest, "sizeBytes"), out expectedSize);

            if (component != "student_client") { errorMessage = "Package is not a student_client update."; return false; }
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

            string pubPem = LoadTrustedPublisherKey(trustedKeysPath, publisherId);
            if (string.IsNullOrEmpty(pubPem))
            {
                errorMessage = "Untrusted publisher: " + publisherId;
                return false;
            }

            byte[] sigBytes;
            try
            {
                sigBytes = Convert.FromBase64String(sigB64);
            }
            catch
            {
                errorMessage = "Malformed Base64 signature.";
                return false;
            }

            byte[] canonicalBytes = BuildCanonicalManifestBytes(manifest);
            if (!Ed25519Verifier.VerifyPem(canonicalBytes, sigBytes, pubPem))
            {
                errorMessage = "Ed25519 digital signature verification FAILED.";
                return false;
            }

            // Verify PE MZ header, size, and SHA-256 checksum
            FileInfo fi = new FileInfo(installerPath);
            if (fi.Length != expectedSize || fi.Length < 64)
            {
                errorMessage = "Installer byte size mismatch (expected " + expectedSize + ", got " + fi.Length + ").";
                return false;
            }
            byte[] header = new byte[2];
            using (FileStream fs = File.OpenRead(installerPath))
            {
                fs.Read(header, 0, 2);
            }
            if (header[0] != 0x4D || header[1] != 0x5A)
            {
                errorMessage = "Installer is not a valid Windows PE executable.";
                return false;
            }
            string actualSha = ComputeFileSha256(installerPath);
            if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
            {
                errorMessage = "SHA-256 checksum mismatch (corrupted or modified package).";
                return false;
            }

            verifiedVersion = version;
            return true;
        }

        private static string BackupCurrentBinaries(string installDir, string currentVersion)
        {
            string bkDir = Path.Combine(DefaultDataRoot, "update-rollback", "v" + currentVersion);
            Directory.CreateDirectory(bkDir);
            for (int i = 0; i < CoreBinaries.Length; i++)
            {
                string src = Path.Combine(installDir, CoreBinaries[i]);
                if (File.Exists(src))
                {
                    File.Copy(src, Path.Combine(bkDir, CoreBinaries[i]), true);
                }
            }
            return bkDir;
        }

        private static bool RestoreBackupBinaries(string backupDir, string installDir, out string error)
        {
            error = "";
            if (!Directory.Exists(backupDir))
            {
                error = "Rollback backup directory not found: " + backupDir;
                return false;
            }
            try
            {
                Directory.CreateDirectory(installDir);
                for (int i = 0; i < CoreBinaries.Length; i++)
                {
                    string src = Path.Combine(backupDir, CoreBinaries[i]);
                    if (File.Exists(src))
                    {
                        File.Copy(src, Path.Combine(installDir, CoreBinaries[i]), true);
                    }
                }
                return true;
            }
            catch (Exception ex)
            {
                error = "Rollback copy failed: " + ex.Message;
                return false;
            }
        }

        private static bool HasActiveInteractiveSession()
        {
            try
            {
                // Detect active interactive explorer.exe process (student logged on at desktop)
                Process[] procs = Process.GetProcessesByName("explorer");
                return procs != null && procs.Length > 0;
            }
            catch
            {
                return false;
            }
        }

        private static void WriteTrayNotice(string level, string title, string message)
        {
            try
            {
                Directory.CreateDirectory(DefaultDataRoot);
                string noticeFile = Path.Combine(DefaultDataRoot, "pending-update-notice.txt");
                string id = Guid.NewGuid().ToString("N");
                string json = "{" +
                    "\"id\":\"" + id + "\"" +
                    ",\"level\":\"" + JsonEscape(level) + "\"" +
                    ",\"title\":\"" + JsonEscape(title) + "\"" +
                    ",\"message\":\"" + JsonEscape(message) + "\"" +
                    "}";
                File.WriteAllText(noticeFile, json, Encoding.UTF8);
            }
            catch { }
        }

        private static void Log(string msg)
        {
            try
            {
                Directory.CreateDirectory(DefaultDataRoot);
                string logPath = Path.Combine(DefaultDataRoot, "updater.log");
                File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + msg + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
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
                Console.WriteLine("SMBM-Lab-Updater v" + UpdaterVersion + " OK (Ed25519 + SHA-256 + Auto-Rollback)");
                return 0;
            }

            if (mode == "--verify-manifest")
            {
                string err;
                string ver;
                bool ok = VerifyPackage(
                    GetField(opts, "manifest"),
                    GetField(opts, "installer"),
                    GetField(opts, "trusted-keys"),
                    GetField(opts, "current-version"),
                    opts.ContainsKey("allow-rollback"),
                    out err,
                    out ver);
                if (ok)
                {
                    Console.WriteLine("VERIFIED v" + ver);
                    return 0;
                }
                Console.Error.WriteLine("REJECTED: " + err);
                return 2;
            }

            if (mode == "--rollback")
            {
                string bkDir = GetField(opts, "backup-dir");
                string instDir = GetField(opts, "install-dir");
                string err;
                bool ok = RestoreBackupBinaries(bkDir, instDir, out err);
                if (!ok)
                {
                    Console.Error.WriteLine(err);
                    return 3;
                }
                if (!opts.ContainsKey("skip-service"))
                {
                    try
                    {
                        using (ServiceController sc = new ServiceController(ServiceName))
                        {
                            if (sc.Status != ServiceControllerStatus.Running)
                            {
                                sc.Start();
                                sc.WaitForStatus(ServiceControllerStatus.Running, TimeSpan.FromSeconds(20));
                            }
                        }
                    }
                    catch (Exception ex)
                    {
                        Log("Rollback service restart warning: " + ex.Message);
                    }
                }
                Console.WriteLine("ROLLBACK_OK");
                return 0;
            }

            if (mode == "--check-and-stage")
            {
                string cfgPath = GetField(opts, "config");
                string trustedKeys = GetField(opts, "trusted-keys");
                string installDir = GetField(opts, "install-dir");
                bool forceNow = opts.ContainsKey("force-now");
                bool dryRun = opts.ContainsKey("dry-run");

                if (string.IsNullOrEmpty(cfgPath) || !File.Exists(cfgPath))
                {
                    Console.Error.WriteLine("Config file not found.");
                    return 4;
                }
                ClientConfig cfg = ConfigStore.Load(cfgPath, System.Security.Cryptography.DataProtectionScope.LocalMachine);
                if (cfg == null || string.IsNullOrEmpty(cfg.DeviceToken) || cfg.Status != "approved")
                {
                    Console.WriteLine("SKIP_NOT_ENROLLED");
                    return 0;
                }

                ApiResponse resp = ApiClient.SendJson("GET", cfg.ServerUrl.TrimEnd('/') + "/api/client/updates/latest", null, cfg.DeviceToken, cfg.CertFingerprintSha256);
                if (!resp.Ok)
                {
                    Log("Update check failed: " + (resp.Error ?? "unreachable"));
                    return 5;
                }
                string availStr;
                if (!resp.Data.TryGetValue("updateAvailable", out availStr) || !string.Equals(availStr, "true", StringComparison.OrdinalIgnoreCase))
                {
                    Console.WriteLine("UP_TO_DATE");
                    return 0;
                }

                string pkgRaw = GetField(resp.Data, "package");
                Dictionary<string, string> pkg = JsonUtil.ParseFlatObject(pkgRaw);
                string pkgId = GetField(pkg, "id");
                string targetVer = GetField(pkg, "version");
                string dlPath = GetField(resp.Data, "downloadPath");

                // Notify user update is available & report start of download (0%)
                ReportStatus(cfg, pkgId, targetVer, "downloading", 0, 0, null, null);
                WriteTrayNotice("info", "Update Available (v" + targetVer + ")", "Downloading verified SMBM Lab Client update over school LAN...");

                string stageDir = Path.Combine(DefaultDataRoot, "updates-staged", "v" + targetVer);
                Directory.CreateDirectory(stageDir);
                string tmpInstaller = Path.Combine(stageDir, "SMBM-Lab-Setup.exe");
                string tmpManifest = Path.Combine(stageDir, "manifest-wrapper.json");

                string wrapperJson = "{\"manifest\":" + GetField(resp.Data, "manifest") + ",\"signatureBase64\":\"" + JsonEscape(GetField(pkg, "signatureBase64")) + "\"}";
                File.WriteAllText(tmpManifest, wrapperJson, Encoding.UTF8);

                int lastReportedPct = 0;
                DateTime lastReportUtc = DateTime.UtcNow;
                bool dlOk = DownloadFileWithPin(
                    cfg.ServerUrl.TrimEnd('/') + dlPath,
                    cfg.DeviceToken,
                    cfg.CertFingerprintSha256,
                    tmpInstaller,
                    delegate(int pct)
                    {
                        if (pct >= 100 || pct - lastReportedPct >= 10 || (DateTime.UtcNow - lastReportUtc).TotalMilliseconds >= 500)
                        {
                            lastReportedPct = pct;
                            lastReportUtc = DateTime.UtcNow;
                            ReportStatus(cfg, pkgId, targetVer, "downloading", pct, 0, null, null);
                        }
                    });
                if (!dlOk)
                {
                    WriteTrayNotice("error", "Update Download Failed", "Could not download SMBM Lab Client v" + targetVer + ". Will retry automatically.");
                    ReportStatus(cfg, pkgId, targetVer, "failed", lastReportedPct, 0, null, "Download interrupted over LAN.");
                    return 6;
                }

                ReportStatus(cfg, pkgId, targetVer, "verifying", 100, 0, null, null);
                string verifyErr;
                string verifiedVer;
                if (!VerifyPackage(tmpManifest, tmpInstaller, trustedKeys, DeviceIdentity.ClientVersion, false, out verifyErr, out verifiedVer))
                {
                    Log("Update verification rejected: " + verifyErr);
                    try { File.Delete(tmpInstaller); } catch { }
                    WriteTrayNotice("error", "Update Rejected (Security)", verifyErr);
                    ReportStatus(cfg, pkgId, targetVer, "failed", 100, 0, null, verifyErr);
                    return 2;
                }

                // Respect active student session unless explicitly forced during maintenance window
                if (!forceNow && HasActiveInteractiveSession())
                {
                    WriteTrayNotice("warning", "Update Pending Sign-Out (v" + verifiedVer + ")", "SMBM Lab Client update is verified and ready. It will install automatically when no student is signed in.");
                    ReportStatus(cfg, pkgId, verifiedVer, "waiting_idle", 100, 0, null, "Verified & waiting for student session to end.");
                    return 0;
                }

                if (dryRun)
                {
                    WriteTrayNotice("info", "Update Verified (Dry-Run)", "SMBM Lab Client v" + verifiedVer + " verified safely.");
                    ReportStatus(cfg, pkgId, verifiedVer, "staged", 100, 0, null, "Verified in Dry-Run mode (not executed).");
                    Console.WriteLine("DRY_RUN_VERIFIED v" + verifiedVer);
                    return 0;
                }

                // Backup previous working version before upgrading
                string bkDir = BackupCurrentBinaries(installDir, DeviceIdentity.ClientVersion);
                ReportStatus(cfg, pkgId, verifiedVer, "installing", 100, 40, null, null);

                // Run documented Inno Setup silent upgrade (preserves ProgramData & student profiles!)
                string logFile = Path.Combine(DefaultDataRoot, "upgrade-v" + verifiedVer + ".log");
                ProcessStartInfo psi = new ProcessStartInfo();
                psi.FileName = tmpInstaller;
                psi.Arguments = "/VERYSILENT /NORESTART /SUPPRESSMSGBOXES /LOG=\"" + logFile + "\"";
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;

                int exitCode = -1;
                using (Process p = Process.Start(psi))
                {
                    p.WaitForExit(180000);
                    exitCode = p.HasExited ? p.ExitCode : -1;
                }

                if (exitCode != 0)
                {
                    string rbErr;
                    bool rbOk = RestoreBackupBinaries(bkDir, installDir, out rbErr);
                    WriteTrayNotice("error", "Update Failed — Rolled Back", "Upgrade to v" + verifiedVer + " failed (exit " + exitCode + "). Previous working version restored.");
                    ReportStatus(cfg, pkgId, verifiedVer, "rolled_back", 100, 0, rbOk ? "restored" : "failed", "Upgrade failed (exit " + exitCode + "). Auto-rollback " + (rbOk ? "succeeded" : "failed") + ".");
                    return 7;
                }

                // Verify service health & server reconnection post-upgrade
                Thread.Sleep(3000);
                ApiResponse postHb = ApiClient.SendHeartbeat(cfg);
                if (!postHb.Ok)
                {
                    string rbErr;
                    bool rbOk = RestoreBackupBinaries(bkDir, installDir, out rbErr);
                    WriteTrayNotice("error", "Update Rolled Back", "Post-upgrade server check failed. Previous version restored automatically.");
                    ReportStatus(cfg, pkgId, verifiedVer, "rolled_back", 100, 0, rbOk ? "restored" : "failed", "Post-upgrade server reconnection failed; auto-rolled back.");
                    return 8;
                }

                WriteTrayNotice("info", "Update Successful (v" + verifiedVer + ")", "SMBM Lab Client updated and reconnected to the Admin Server.");
                ReportStatus(cfg, pkgId, verifiedVer, "updated", 100, 100, "not_needed", "Updated successfully and verified server reconnection.");
                return 0;
            }

            Console.WriteLine("SMBM-Lab-Updater v" + UpdaterVersion);
            Console.WriteLine("Modes: --self-test | --verify-manifest | --check-and-stage | --rollback");
            return 1;
        }

        private static bool DownloadFileWithPin(string url, string token, string certPin, string destPath, Action<int> onProgress)
        {
            try
            {
                string normPin = ApiClient.NormalizeFingerprint(certPin);
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = 30000;
                req.Headers["Authorization"] = "Bearer " + token;
                req.ServerCertificateValidationCallback = delegate(object s, System.Security.Cryptography.X509Certificates.X509Certificate cert, System.Security.Cryptography.X509Certificates.X509Chain chain, System.Net.Security.SslPolicyErrors errs)
                {
                    if (cert == null) return false;
                    if (!string.IsNullOrEmpty(normPin)) return string.Equals(ApiClient.ComputeCertSha256(cert), normPin, StringComparison.OrdinalIgnoreCase);
                    return errs == System.Net.Security.SslPolicyErrors.None;
                };
                using (HttpWebResponse res = (HttpWebResponse)req.GetResponse())
                using (Stream input = res.GetResponseStream())
                using (FileStream output = File.Create(destPath))
                {
                    long totalBytes = res.ContentLength;
                    long transferred = 0;
                    byte[] buffer = new byte[16384];
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        output.Write(buffer, 0, read);
                        transferred += read;
                        if (onProgress != null && totalBytes > 0)
                        {
                            int pct = (int)Math.Min(100L, (transferred * 100L) / totalBytes);
                            onProgress(pct);
                        }
                    }
                    if (onProgress != null) onProgress(100);
                }
                return true;
            }
            catch (Exception ex)
            {
                Log("LAN download error: " + ex.Message);
                return false;
            }
        }

        private static void ReportStatus(ClientConfig cfg, string pkgId, string targetVer, string status, int dlPct, int instPct, string rbStatus, string errMsg)
        {
            try
            {
                string json = "{" +
                    "\"packageId\":\"" + JsonEscape(pkgId) + "\"" +
                    ",\"targetVersion\":\"" + JsonEscape(targetVer) + "\"" +
                    ",\"installedVersion\":\"" + JsonEscape(DeviceIdentity.ClientVersion) + "\"" +
                    ",\"status\":\"" + JsonEscape(status) + "\"" +
                    ",\"downloadProgress\":" + dlPct +
                    ",\"installProgress\":" + instPct +
                    (rbStatus != null ? ",\"rollbackStatus\":\"" + JsonEscape(rbStatus) + "\"" : "") +
                    (errMsg != null ? ",\"errorMessage\":\"" + JsonEscape(errMsg) + "\"" : "") +
                    "}";
                ApiClient.SendJson("POST", cfg.ServerUrl.TrimEnd('/') + "/api/client/updates/report", json, cfg.DeviceToken, cfg.CertFingerprintSha256);
            }
            catch { }
        }
    }
}
