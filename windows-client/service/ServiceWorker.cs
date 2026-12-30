using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace SMBM.LabClient
{
    /// <summary>
    /// Core background worker hosted inside SMBM-Lab-Service.exe.
    /// - Automatic startup & reconnection with exponential backoff (5s -> 10s -> 20s -> 30s -> 60s)
    /// - Preserves TLS 1.2 certificate pinning & respects admin revocation immediately
    /// - Exposes read-only status over local Named Pipe IPC (ZERO device tokens exposed!)
    /// - Executes approved provisioning jobs via LocalAccountManager (Dry-Run default!)
    /// </summary>
    internal sealed class ServiceWorker
    {
        public const string PipeName = "SMBMLabClientPipe";
        public const string ScreenPipeName = "SMBMLabScreenPipe";
        public const string SubmitPipeName = "SMBMLabSubmitPipe";

        private readonly string configPath;
        private readonly DataProtectionScope dpapiScope;
        private readonly string logPath;
        private readonly string ledgerPath;
        private readonly object stateLock = new object();

        private volatile bool stopping;
        private Thread workerThread;
        private Thread ipcThread;
        private Thread screenPipeThread;
        private Thread classroomThread;
        private Thread fileShareThread;
        private Thread submitPipeThread;

        private string stateLabel = "Starting";
        private string statusDetail = "Initializing service...";
        private string serverUrl = "";
        private string computerName = DeviceIdentity.GetComputerName();
        private string lastConnected = "—";
        private string lastJobResult = "None";
        private bool provisioningLive = false;
        private bool revoked = false;
        private volatile bool isApproved = false;
        private int backoffSeconds = 5;
        private DateTime lastUpdateCheckUtc = DateTime.MinValue;
        private int updaterRunning = 0;
        private DateTime lastDeployCheckUtc = DateTime.MinValue;
        private int deployRunning = 0;

        private readonly object classroomLock = new object();
        private bool screenLocked = false;
        private string lockMessage = "Please pay attention to your teacher.";
        private bool wallpaperLocked = true;
        private string activeWallpaperPath = "";
        private DateTime lastWallpaperEnforceUtc = DateTime.MinValue;
        private int appliedPolicyVersion = 0;
        private string activeBlockedAppsCsv = "";

        public ServiceWorker(string configPath, DataProtectionScope dpapiScope, string logPath, string ledgerPath)
        {
            this.configPath = configPath;
            this.dpapiScope = dpapiScope;
            this.logPath = logPath;
            this.ledgerPath = ledgerPath;
        }

        public void Start()
        {
            stopping = false;
            Log("Service worker starting (config: " + configPath + ").");

            workerThread = new Thread(RunLoop);
            workerThread.IsBackground = true;
            workerThread.Name = "SMBM-HeartbeatWorker";
            workerThread.Start();

            ipcThread = new Thread(RunPipeServer);
            ipcThread.IsBackground = true;
            ipcThread.Name = "SMBM-IpcPipe";
            ipcThread.Start();

            screenPipeThread = new Thread(RunScreenPipeServer);
            screenPipeThread.IsBackground = true;
            screenPipeThread.Name = "SMBM-ScreenPipe";
            screenPipeThread.Start();

            classroomThread = new Thread(RunClassroomPolicyLoop);
            classroomThread.IsBackground = true;
            classroomThread.Name = "SMBM-ClassroomPolicy";
            classroomThread.Start();

            fileShareThread = new Thread(RunFileShareLoop);
            fileShareThread.IsBackground = true;
            fileShareThread.Name = "SMBM-FileShare";
            fileShareThread.Start();

            submitPipeThread = new Thread(RunSubmitPipeServer);
            submitPipeThread.IsBackground = true;
            submitPipeThread.Name = "SMBM-SubmitPipe";
            submitPipeThread.Start();
        }

        public void Stop()
        {
            stopping = true;
            Log("Service worker stopping gracefully.");
            try
            {
                ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                if (cfg != null && !string.IsNullOrEmpty(cfg.DeviceToken) && !revoked && cfg.Status == "approved")
                {
                    ApiClient.Disconnect(cfg);
                }
            }
            catch
            {
                // Best-effort graceful disconnect
            }
            if (workerThread != null) workerThread.Join(3000);
        }

        private void UpdateState(string state, string detail, string url, string host, string connected, bool liveProv, string jobMsg)
        {
            lock (stateLock)
            {
                stateLabel = state;
                statusDetail = detail;
                if (!string.IsNullOrEmpty(url)) serverUrl = url;
                if (!string.IsNullOrEmpty(host)) computerName = host;
                if (!string.IsNullOrEmpty(connected)) lastConnected = connected;
                provisioningLive = liveProv;
                if (jobMsg != null) lastJobResult = jobMsg;
            }
        }

        public string GetStatusJson()
        {
            lock (stateLock)
            {
                return JsonUtil.BuildObject(
                    "serviceState", stateLabel,
                    "detail", statusDetail,
                    "serverUrl", serverUrl,
                    "computerName", computerName,
                    "ipAddress", DeviceIdentity.GetLanIpv4Address(),
                    "windowsVersion", DeviceIdentity.GetWindowsVersionLabel(),
                    "lastConnected", lastConnected,
                    "provisioningMode", provisioningLive ? "Live Windows Accounts" : "Dry-Run (Safe Mode)",
                    "lastJobResult", lastJobResult,
                    "revoked", revoked ? "true" : "false",
                    "clientVersion", DeviceIdentity.ClientVersion);
            }
        }

        private void RunLoop()
        {
            while (!stopping)
            {
                int sleepSeconds = 10;
                try
                {
                    ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                    if (cfg == null || string.IsNullOrEmpty(cfg.DeviceToken))
                    {
                        UpdateState("Not Enrolled", "Run SMBM-Lab-Client.exe or upgrade-pilot-client.ps1 to enroll this device.", "", DeviceIdentity.GetComputerName(), "—", false, null);
                        SleepInterruptible(10);
                        continue;
                    }

                    if (string.Equals(cfg.Status, "revoked", StringComparison.OrdinalIgnoreCase))
                    {
                        revoked = true;
                        UpdateState("Revoked", "Administrator revoked this device. Heartbeats and provisioning are halted.", cfg.ServerUrl, cfg.ComputerName, "Blocked", cfg.EnableLiveAccountProvisioning, null);
                        SleepInterruptible(30);
                        continue;
                    }

                    ApiResponse statusResp = ApiClient.CheckStatus(cfg);
                    if (!statusResp.Ok)
                    {
                        backoffSeconds = Math.Min(60, backoffSeconds * 2);
                        UpdateState("Reconnecting", (statusResp.Error ?? "Server unreachable") + " (retry in " + backoffSeconds + "s)", cfg.ServerUrl, cfg.ComputerName, lastConnected, cfg.EnableLiveAccountProvisioning, null);
                        SleepInterruptible(backoffSeconds);
                        continue;
                    }

                    string status = statusResp.Data.ContainsKey("status") ? statusResp.Data["status"] : "unknown";
                    if (status == "pending")
                    {
                        backoffSeconds = 5;
                        UpdateState("Waiting for Approval", "Enrollment submitted. Waiting for administrator approval.", cfg.ServerUrl, cfg.ComputerName, "—", cfg.EnableLiveAccountProvisioning, null);
                        SleepInterruptible(5);
                        continue;
                    }
                    if (status == "rejected" || status == "revoked")
                    {
                        revoked = true;
                        isApproved = false;
                        cfg.Status = status;
                        ConfigStore.Save(cfg, configPath, dpapiScope);
                        Log("Server reported device status '" + status + "'. Halting connectivity.");
                        UpdateState(status == "revoked" ? "Revoked" : "Rejected", "Administrator " + status + " this computer. All activity stopped.", cfg.ServerUrl, cfg.ComputerName, "Blocked", cfg.EnableLiveAccountProvisioning, null);
                        SleepInterruptible(30);
                        continue;
                    }

                    // Approved: send heartbeat
                    ApiResponse hb = ApiClient.SendHeartbeat(cfg);
                    if (!hb.Ok)
                    {
                        if (hb.StatusCode == 403 || hb.StatusCode == 401)
                        {
                            revoked = true;
                            isApproved = false;
                            cfg.Status = "revoked";
                            ConfigStore.Save(cfg, configPath, dpapiScope);
                            Log("Heartbeat rejected (" + hb.StatusCode + "). Treating as revoked.");
                            UpdateState("Revoked", "Device authorization revoked by server.", cfg.ServerUrl, cfg.ComputerName, "Blocked", cfg.EnableLiveAccountProvisioning, null);
                            SleepInterruptible(30);
                            continue;
                        }
                        backoffSeconds = Math.Min(60, backoffSeconds * 2);
                        UpdateState("Reconnecting", hb.Error ?? "Heartbeat failed", cfg.ServerUrl, cfg.ComputerName, lastConnected, cfg.EnableLiveAccountProvisioning, null);
                        SleepInterruptible(backoffSeconds);
                        continue;
                    }

                    // Connected! Reset backoff and persist "approved" status on disk so ALL worker threads unlock immediately!
                    backoffSeconds = 5;
                    revoked = false;
                    isApproved = true;
                    if (!string.Equals(cfg.Status, "approved", StringComparison.OrdinalIgnoreCase))
                    {
                        cfg.Status = "approved";
                        try
                        {
                            ConfigStore.Save(cfg, configPath, dpapiScope);
                            Log("Persisted enrollment status 'approved' to device-config.json.");
                        }
                        catch (Exception saveEx)
                        {
                            Log("Warning persisting approved status: " + saveEx.Message);
                        }
                    }
                    string intStr;
                    if (hb.Data.TryGetValue("heartbeatIntervalSeconds", out intStr))
                    {
                        int parsed;
                        if (int.TryParse(intStr, out parsed) && parsed >= 5) sleepSeconds = parsed;
                    }

                    // Claim and safely process at most 1 provisioning job per cycle
                    string jobNote = ProcessNextJob(cfg);

                    // Non-blocking periodic LAN auto-update check (every 30 minutes, no internet dependency)
                    MaybeLaunchUpdater(cfg);

                    // Non-blocking 3rd-party software deployment worker (every 60s, SHA-256 verified)
                    MaybeRunDeployments(cfg);

                    UpdateState(
                        "Connected",
                        "Authenticated HTTPS · Heartbeat every " + sleepSeconds + "s",
                        cfg.ServerUrl,
                        cfg.ComputerName,
                        DateTime.Now.ToString("HH:mm:ss"),
                        cfg.EnableLiveAccountProvisioning,
                        jobNote);
                }
                catch (Exception ex)
                {
                    backoffSeconds = Math.Min(60, backoffSeconds * 2);
                    Log("Worker error: " + ex.Message);
                    UpdateState("Error", "Retrying in " + backoffSeconds + "s.", serverUrl, computerName, lastConnected, provisioningLive, null);
                    sleepSeconds = backoffSeconds;
                }

                SleepInterruptible(sleepSeconds);
            }
        }

        private void MaybeLaunchUpdater(ClientConfig cfg)
        {
            if (cfg == null || cfg.Status != "approved") return;
            if ((DateTime.UtcNow - lastUpdateCheckUtc).TotalMinutes < 30.0) return;
            if (Interlocked.CompareExchange(ref updaterRunning, 1, 0) != 0) return;
            lastUpdateCheckUtc = DateTime.UtcNow;

            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string updaterExe = Path.Combine(appDir, "SMBM-Lab-Updater.exe");
            string trustedKeys = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "SMBM Lab Manager", "trusted-publishers.json");
            if (!File.Exists(updaterExe) || !File.Exists(trustedKeys))
            {
                Interlocked.Exchange(ref updaterRunning, 0);
                return;
            }

            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                try
                {
                    System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo();
                    psi.FileName = updaterExe;
                    psi.Arguments = "--check-and-stage --config \"" + configPath + "\" --trusted-keys \"" + trustedKeys + "\" --install-dir \"" + appDir + "\"";
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    using (System.Diagnostics.Process p = System.Diagnostics.Process.Start(psi))
                    {
                        p.WaitForExit(120000);
                    }
                }
                catch (Exception ex)
                {
                    Log("Auto-updater check warning: " + ex.Message);
                }
                finally
                {
                    Interlocked.Exchange(ref updaterRunning, 0);
                }
            });
        }

        public string ProcessNextJob(ClientConfig cfg)
        {
            ApiResponse claim = ApiClient.ClaimNextJob(cfg);
            if (!claim.Ok) return null;

            string rawJobJson;
            if (!claim.Data.TryGetValue("job", out rawJobJson) || string.IsNullOrEmpty(rawJobJson) || rawJobJson == "null")
            {
                return null;
            }

            Dictionary<string, string> job = JsonUtil.ParseFlatObject(rawJobJson);
            string jobId = job.ContainsKey("id") ? job["id"] : "";
            string action = job.ContainsKey("action") ? job["action"] : "";
            string username = job.ContainsKey("username") ? job["username"] : "";
            if (string.IsNullOrEmpty(jobId)) return null;

            LocalAccountManager mgr = new LocalAccountManager(cfg.EnableLiveAccountProvisioning, ledgerPath);
            ProvisioningResult res = mgr.ExecuteJob(job);

            // Scrub transient password from in-memory dictionary immediately
            if (job.ContainsKey("temporaryPassword"))
            {
                job["temporaryPassword"] = "";
            }

            ApiClient.AckJob(cfg, jobId, res.Success, res.DryRun, res.Message, res.ErrorCode);
            Log("Job " + jobId + " (" + action + " for " + username + "): success=" + res.Success + ", dryRun=" + res.DryRun + " - " + res.Message);
            return (res.DryRun ? "[Dry-Run] " : "") + res.Message;
        }

        private static string ComputeFileSha256(string filePath)
        {
            using (SHA256 sha = SHA256.Create())
            using (FileStream fs = File.OpenRead(filePath))
            {
                byte[] hash = sha.ComputeHash(fs);
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("X2"));
                return sb.ToString();
            }
        }

        private void MaybeRunDeployments(ClientConfig cfg)
        {
            if (cfg == null || cfg.Status != "approved") return;
            if ((DateTime.UtcNow - lastDeployCheckUtc).TotalSeconds < 60.0) return;
            if (Interlocked.CompareExchange(ref deployRunning, 1, 0) != 0) return;
            lastDeployCheckUtc = DateTime.UtcNow;

            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                try
                {
                    ApiResponse next = ApiClient.GetNextDeployment(cfg);
                    if (!next.Ok) return;
                    string hasDep;
                    if (!next.Data.TryGetValue("hasDeployment", out hasDep) || !string.Equals(hasDep, "true", StringComparison.OrdinalIgnoreCase))
                    {
                        return;
                    }

                    string pkgId = next.Data.ContainsKey("packageId") ? next.Data["packageId"] : "";
                    string name = next.Data.ContainsKey("name") ? next.Data["name"] : "Software";
                    string fileName = next.Data.ContainsKey("fileName") ? Path.GetFileName(next.Data["fileName"]) : "installer.exe";
                    string expectedSha = next.Data.ContainsKey("sha256") ? next.Data["sha256"].Trim().ToUpperInvariant() : "";
                    string installerType = next.Data.ContainsKey("installerType") ? next.Data["installerType"].ToLowerInvariant() : "exe";
                    string silentArgs = next.Data.ContainsKey("silentArgs") ? next.Data["silentArgs"] : "";
                    string dlPath = next.Data.ContainsKey("downloadPath") ? next.Data["downloadPath"] : "";
                    if (string.IsNullOrEmpty(pkgId) || string.IsNullOrEmpty(dlPath) || string.IsNullOrEmpty(expectedSha)) return;

                    // Block shell chaining operators defense-in-depth on client side too
                    if (System.Text.RegularExpressions.Regex.IsMatch(silentArgs, @"[;&|`$<>^]"))
                    {
                        ApiClient.ReportDeployment(cfg, pkgId, "failed", 0, -1, "Blocked unsafe silent install arguments.");
                        Log("Blocked unsafe silentArgs for deployment " + pkgId);
                        return;
                    }

                    string cacheDir = Path.Combine(
                        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                        "SMBM Lab Manager", "deploy-cache");
                    Directory.CreateDirectory(cacheDir);
                    string localPath = Path.Combine(cacheDir, pkgId + "-" + fileName);

                    ApiClient.ReportDeployment(cfg, pkgId, "downloading", 15, null, "Downloading " + fileName + " over school LAN...");
                    string dlErr;
                    if (!ApiClient.DownloadPinnedFile(cfg, dlPath, localPath, out dlErr))
                    {
                        ApiClient.ReportDeployment(cfg, pkgId, "failed", 0, -1, "Download failed: " + (dlErr ?? "unknown error"));
                        Log("Deployment download failed for " + name + ": " + dlErr);
                        return;
                    }

                    string actualSha = ComputeFileSha256(localPath);
                    if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
                    {
                        try { File.Delete(localPath); } catch { }
                        ApiClient.ReportDeployment(cfg, pkgId, "failed", 0, -2, "SHA-256 verification failed. File deleted.");
                        Log("Deployment SHA-256 mismatch for " + name + ". Expected " + expectedSha + " got " + actualSha);
                        return;
                    }

                    ApiClient.ReportDeployment(cfg, pkgId, "installing", 70, null, "Verified SHA-256. Installing " + name + " silently...");

                    System.Diagnostics.ProcessStartInfo psi = new System.Diagnostics.ProcessStartInfo();
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    if (installerType == "msi")
                    {
                        psi.FileName = "msiexec.exe";
                        psi.Arguments = "/i \"" + localPath + "\" " + (string.IsNullOrEmpty(silentArgs) ? "/qn /norestart" : silentArgs);
                    }
                    else
                    {
                        psi.FileName = localPath;
                        psi.Arguments = string.IsNullOrEmpty(silentArgs) ? "/S" : silentArgs;
                    }

                    int exitCode = -1;
                    using (System.Diagnostics.Process proc = System.Diagnostics.Process.Start(psi))
                    {
                        if (!proc.WaitForExit(10 * 60 * 1000))
                        {
                            try { proc.Kill(); } catch { }
                            ApiClient.ReportDeployment(cfg, pkgId, "failed", 70, -3, "Installer timed out after 10 minutes.");
                            Log("Deployment timed out for " + name);
                            return;
                        }
                        exitCode = proc.ExitCode;
                    }

                    try { File.Delete(localPath); } catch { }

                    if (exitCode == 0 || exitCode == 3010)
                    {
                        string msg = exitCode == 3010 ? "Installed successfully (reboot recommended)." : "Installed successfully.";
                        ApiClient.ReportDeployment(cfg, pkgId, "installed", 100, exitCode, msg);
                        Log("Deployment succeeded for " + name + " (exitCode=" + exitCode + ").");
                    }
                    else
                    {
                        ApiClient.ReportDeployment(cfg, pkgId, "failed", 70, exitCode, "Installer exited with code " + exitCode + ".");
                        Log("Deployment failed for " + name + " (exitCode=" + exitCode + ").");
                    }
                }
                catch (Exception ex)
                {
                    Log("Deployment worker warning: " + ex.Message);
                }
                finally
                {
                    Interlocked.Exchange(ref deployRunning, 0);
                }
            });
        }

        private static void SafeExtractZip(string zipPath, string destDir)
        {
            Directory.CreateDirectory(destDir);
            string fullDestRoot = Path.GetFullPath(destDir).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            using (System.IO.Compression.ZipArchive archive = System.IO.Compression.ZipFile.OpenRead(zipPath))
            {
                for (int i = 0; i < archive.Entries.Count; i++)
                {
                    System.IO.Compression.ZipArchiveEntry entry = archive.Entries[i];
                    if (string.IsNullOrEmpty(entry.FullName)) continue;
                    string candidate = Path.GetFullPath(Path.Combine(destDir, entry.FullName));
                    // Zip-Slip path traversal protection
                    if (!candidate.StartsWith(fullDestRoot, StringComparison.OrdinalIgnoreCase)) continue;
                    if (entry.FullName.EndsWith("/") || entry.FullName.EndsWith("\\"))
                    {
                        Directory.CreateDirectory(candidate);
                    }
                    else
                    {
                        string parent = Path.GetDirectoryName(candidate);
                        if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                        using (Stream src = entry.Open())
                        using (FileStream dst = File.Create(candidate))
                        {
                            byte[] buf = new byte[65536];
                            int r;
                            while ((r = src.Read(buf, 0, buf.Length)) > 0) dst.Write(buf, 0, r);
                        }
                    }
                }
            }
        }

        private static void WriteNoticeJsonNoBom(string fileName, string json)
        {
            string dataRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "SMBM Lab Manager");
            Directory.CreateDirectory(dataRoot);
            File.WriteAllText(Path.Combine(dataRoot, fileName), json, new UTF8Encoding(false));
        }

        private void RunFileShareLoop()
        {
            while (!stopping)
            {
                try
                {
                    ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                    if (cfg != null && !string.IsNullOrEmpty(cfg.DeviceToken) && !revoked && (isApproved || cfg.Status == "approved"))
                    {
                        ApiResponse next = ApiClient.GetNextSharedFile(cfg);
                        if (next.Ok && next.Data != null)
                        {
                            // 1. Check teacher "Submit Work" prompt request
                            string hasCollect;
                            if (next.Data.TryGetValue("hasCollectRequest", out hasCollect) && string.Equals(hasCollect, "true", StringComparison.OrdinalIgnoreCase))
                            {
                                string colId = next.Data.ContainsKey("collectRequestId") ? next.Data["collectRequestId"] : "";
                                string colClass = next.Data.ContainsKey("collectClassSection") ? next.Data["collectClassSection"] : "";
                                string colPeriod = next.Data.ContainsKey("collectPeriodLabel") ? next.Data["collectPeriodLabel"] : "";
                                string colInst = next.Data.ContainsKey("collectInstructions") ? next.Data["collectInstructions"] : "";
                                WriteNoticeJsonNoBom("pending-collect-prompt.json", JsonUtil.BuildObject(
                                    "id", colId,
                                    "classSection", colClass,
                                    "periodLabel", colPeriod,
                                    "instructions", colInst));
                                Log("Received teacher Submit Work request for Class " + colClass + ".");
                            }

                            // 2. Check pending teacher -> student shared file/folder
                            string hasFile;
                            if (next.Data.TryGetValue("hasFile", out hasFile) && string.Equals(hasFile, "true", StringComparison.OrdinalIgnoreCase))
                            {
                                string pkgId = next.Data.ContainsKey("packageId") ? next.Data["packageId"] : "";
                                string fileName = next.Data.ContainsKey("fileName") ? Path.GetFileName(next.Data["fileName"]) : "shared-file";
                                string expectedSha = next.Data.ContainsKey("sha256") ? next.Data["sha256"].Trim().ToUpperInvariant() : "";
                                string dlPath = next.Data.ContainsKey("downloadPath") ? next.Data["downloadPath"] : "";
                                bool extractZip = next.Data.ContainsKey("extractZip") && string.Equals(next.Data["extractZip"], "true", StringComparison.OrdinalIgnoreCase);
                                bool autoOpen = next.Data.ContainsKey("autoOpen") && string.Equals(next.Data["autoOpen"], "true", StringComparison.OrdinalIgnoreCase);
                                string targetKind = next.Data.ContainsKey("targetFolder") ? next.Data["targetFolder"] : "desktop";

                                if (!string.IsNullOrEmpty(pkgId) && !string.IsNullOrEmpty(dlPath) && !string.IsNullOrEmpty(expectedSha))
                                {
                                    string cacheDir = Path.Combine(
                                        Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                                        "SMBM Lab Manager", "file-cache");
                                    Directory.CreateDirectory(cacheDir);
                                    string tempPath = Path.Combine(cacheDir, pkgId + "-" + fileName);

                                    ApiClient.ReportSharedFile(cfg, pkgId, "downloading", "Downloading " + fileName + "...");
                                    string dlErr;
                                    if (!ApiClient.DownloadPinnedFile(cfg, dlPath, tempPath, out dlErr))
                                    {
                                        ApiClient.ReportSharedFile(cfg, pkgId, "failed", "Download failed: " + (dlErr ?? "error"));
                                    }
                                    else
                                    {
                                        string actualSha = ComputeFileSha256(tempPath);
                                        if (!string.Equals(actualSha, expectedSha, StringComparison.OrdinalIgnoreCase))
                                        {
                                            try { File.Delete(tempPath); } catch { }
                                            ApiClient.ReportSharedFile(cfg, pkgId, "failed", "SHA-256 verification failed.");
                                        }
                                        else
                                        {
                                            string pubRoot = targetKind == "documents"
                                                ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDocuments), "Lab Files")
                                                : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonDesktopDirectory), "Lab Files");
                                            Directory.CreateDirectory(pubRoot);

                                            string openTarget = Path.Combine(pubRoot, fileName);
                                            if (extractZip && fileName.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                                            {
                                                string folderName = Path.GetFileNameWithoutExtension(fileName);
                                                string extractDir = Path.Combine(pubRoot, folderName);
                                                SafeExtractZip(tempPath, extractDir);
                                                openTarget = extractDir;
                                                ApiClient.ReportSharedFile(cfg, pkgId, "delivered", "Extracted folder to " + extractDir);
                                            }
                                            else
                                            {
                                                File.Copy(tempPath, openTarget, true);
                                                ApiClient.ReportSharedFile(cfg, pkgId, "delivered", "Saved to " + openTarget);
                                            }
                                            try { File.Delete(tempPath); } catch { }

                                            if (autoOpen)
                                            {
                                                WriteNoticeJsonNoBom("pending-file-open.json", JsonUtil.BuildObject(
                                                    "id", pkgId,
                                                    "path", openTarget,
                                                    "title", fileName));
                                            }
                                            Log("Delivered shared file " + fileName + " -> " + openTarget);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("File share loop warning: " + ex.Message);
                }
                SleepInterruptible(15);
            }
        }

        private void RunSubmitPipeServer()
        {
            while (!stopping)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    PipeSecurity pipeSec = new PipeSecurity();
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
                        PipeAccessRights.ReadWrite, AccessControlType.Allow));

                    pipe = new NamedPipeServerStream(
                        SubmitPipeName,
                        PipeDirection.InOut,
                        2,
                        PipeTransmissionMode.Byte,
                        PipeOptions.None,
                        8192,
                        4096,
                        pipeSec);
                    pipe.WaitForConnection();

                    using (StreamReader reader = new StreamReader(pipe, Encoding.UTF8, false, 8192, true))
                    {
                        string line = reader.ReadLine();
                        string reply = "{\"ok\":\"false\",\"message\":\"Invalid submission payload.\"}";
                        if (!string.IsNullOrEmpty(line))
                        {
                            Dictionary<string, string> m = JsonUtil.ParseFlatObject(line);
                            string sName = m.ContainsKey("studentName") ? m["studentName"] : "";
                            string sClass = m.ContainsKey("classSection") ? m["classSection"] : "";
                            string sPeriod = m.ContainsKey("periodLabel") ? m["periodLabel"] : "";
                            string fPath = m.ContainsKey("filePath") ? m["filePath"] : "";
                            string cId = m.ContainsKey("collectRequestId") ? m["collectRequestId"] : "";

                            ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                            if (cfg == null || string.IsNullOrEmpty(cfg.DeviceToken) || revoked || (!isApproved && cfg.Status != "approved"))
                            {
                                reply = "{\"ok\":\"false\",\"message\":\"This computer is not connected to the school server.\"}";
                            }
                            else
                            {
                                ApiResponse up = ApiClient.UploadStudentWork(cfg, fPath, sName, sClass, sPeriod, cId);
                                if (up.Ok)
                                {
                                    reply = "{\"ok\":\"true\",\"message\":\"Work submitted successfully!\"}";
                                    Log("Student work submitted by " + sName + " (" + sClass + "): " + Path.GetFileName(fPath));
                                }
                                else
                                {
                                    reply = "{\"ok\":\"false\",\"message\":" + JsonUtil.Escape(up.Error ?? "Upload failed.") + "}";
                                }
                            }
                        }
                        byte[] outBytes = Encoding.UTF8.GetBytes(reply + "\n");
                        pipe.Write(outBytes, 0, outBytes.Length);
                        pipe.Flush();
                    }
                }
                catch (Exception spEx)
                {
                    Log("Screen pipe warning: " + spEx.Message);
                    Thread.Sleep(250);
                }
                finally
                {
                    if (pipe != null)
                    {
                        try { pipe.Dispose(); } catch { }
                    }
                }
            }
        }

        private void RunClassroomPolicyLoop()
        {
            while (!stopping)
            {
                try
                {
                    ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                    if (cfg != null && !string.IsNullOrEmpty(cfg.DeviceToken) && !revoked && (isApproved || cfg.Status == "approved"))
                    {
                        ApiResponse st = ApiClient.GetClassroomState(cfg);
                        if (st.Ok && st.Data != null)
                        {
                            int version = 0;
                            string verStr;
                            if (st.Data.TryGetValue("policyVersion", out verStr)) int.TryParse(verStr, out version);

                            bool locked = st.Data.ContainsKey("screenLocked") && string.Equals(st.Data["screenLocked"], "true", StringComparison.OrdinalIgnoreCase);
                            string lMsg = st.Data.ContainsKey("lockMessage") ? st.Data["lockMessage"] : "Please pay attention to your teacher.";
                            bool netBlocked = st.Data.ContainsKey("internetBlocked") && string.Equals(st.Data["internetBlocked"], "true", StringComparison.OrdinalIgnoreCase);
                            bool usbBlocked = st.Data.ContainsKey("usbBlocked") && string.Equals(st.Data["usbBlocked"], "true", StringComparison.OrdinalIgnoreCase);
                            bool safeFilter = st.Data.ContainsKey("safeFilterEnabled") && string.Equals(st.Data["safeFilterEnabled"], "true", StringComparison.OrdinalIgnoreCase);
                            bool wpLocked = !st.Data.ContainsKey("wallpaperLocked") || !string.Equals(st.Data["wallpaperLocked"], "false", StringComparison.OrdinalIgnoreCase);
                            string wpSha = st.Data.ContainsKey("wallpaperSha256") ? st.Data["wallpaperSha256"].Trim().ToUpperInvariant() : "";
                            string appsCsv = st.Data.ContainsKey("blockedAppsCsv") ? st.Data["blockedAppsCsv"] : "";
                            string sitesCsv = st.Data.ContainsKey("blockedWebsitesCsv") ? st.Data["blockedWebsitesCsv"] : "";

                            string localWpPath = ClassroomPolicyEnforcer.ResolvePublicWallpaperPath();
                            bool wpDownloaded = false;
                            if (wpLocked && !string.IsNullOrEmpty(wpSha))
                            {
                                string currentSha = ClassroomPolicyEnforcer.ComputeFileSha256(localWpPath);
                                if (!string.Equals(currentSha, wpSha, StringComparison.OrdinalIgnoreCase))
                                {
                                    string tmpWp = localWpPath + ".tmp";
                                    string dlErr;
                                    string dir = Path.GetDirectoryName(localWpPath);
                                    if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                                    if (ApiClient.DownloadPinnedFile(cfg, "/api/client/classroom/wallpaper", tmpWp, out dlErr))
                                    {
                                        try
                                        {
                                            if (string.Equals(ClassroomPolicyEnforcer.ComputeFileSha256(tmpWp), wpSha, StringComparison.OrdinalIgnoreCase))
                                            {
                                                if (File.Exists(localWpPath)) File.Delete(localWpPath);
                                                File.Move(tmpWp, localWpPath);
                                                wpDownloaded = true;
                                                Log("Downloaded official school building wallpaper (" + wpSha.Substring(0, 8) + "...).");
                                            }
                                            else
                                            {
                                                File.Delete(tmpWp);
                                                Log("School wallpaper SHA-256 mismatch; discarded download.");
                                            }
                                        }
                                        catch (Exception mvEx)
                                        {
                                            try { if (File.Exists(tmpWp)) File.Delete(tmpWp); } catch { }
                                            Log("Failed to save school wallpaper: " + mvEx.Message);
                                        }
                                    }
                                    else if (!File.Exists(localWpPath))
                                    {
                                        Log("Could not download school wallpaper: " + dlErr);
                                    }
                                }
                            }

                            lock (classroomLock)
                            {
                                screenLocked = locked;
                                lockMessage = string.IsNullOrEmpty(lMsg) ? "Please pay attention to your teacher." : lMsg;
                                wallpaperLocked = wpLocked;
                                activeWallpaperPath = File.Exists(localWpPath) ? localWpPath : "";
                                activeBlockedAppsCsv = appsCsv;
                            }

                            // Enforce policy changes only when version advances (avoids unnecessary netsh/hosts churn)
                            string lastErr = null;
                            bool policyChanged = version > 0 && version != appliedPolicyVersion;
                            bool periodicWpCheck = wpLocked && (DateTime.UtcNow - lastWallpaperEnforceUtc).TotalSeconds >= 60;
                            bool netOk = true;
                            bool usbOk = true;
                            bool sitesOk = true;
                            bool safeOk = true;
                            bool wpOk = true;

                            if (policyChanged)
                            {
                                string e1, e2, e3, e4, e5;
                                netOk = ClassroomPolicyEnforcer.ApplyInternetPolicy(netBlocked, out e1);
                                usbOk = ClassroomPolicyEnforcer.ApplyUsbPolicy(usbBlocked, out e2);
                                sitesOk = ClassroomPolicyEnforcer.ApplyWebsitePolicy(sitesCsv, safeFilter, out e3);
                                safeOk = ClassroomPolicyEnforcer.ApplySafeContentFilter(safeFilter, !string.IsNullOrEmpty(sitesCsv), out e4);
                                wpOk = ClassroomPolicyEnforcer.ApplyWallpaperPolicy(wpLocked, localWpPath, out e5);
                                lastWallpaperEnforceUtc = DateTime.UtcNow;

                                if (!netOk) lastErr = "Internet: " + e1;
                                if (!usbOk) lastErr = (lastErr == null ? "" : lastErr + "; ") + "USB: " + e2;
                                if (!sitesOk) lastErr = (lastErr == null ? "" : lastErr + "; ") + "Websites: " + e3;
                                if (!safeOk) lastErr = (lastErr == null ? "" : lastErr + "; ") + "SafeFilter: " + e4;
                                if (!wpOk) lastErr = (lastErr == null ? "" : lastErr + "; ") + "Wallpaper: " + e5;

                                if (netOk && usbOk && sitesOk && safeOk && wpOk)
                                {
                                    appliedPolicyVersion = version;
                                    Log("Applied classroom policy v" + version + " (lock=" + locked + ", netBlocked=" + netBlocked + ", usbBlocked=" + usbBlocked + ", safeFilter=" + safeFilter + ", wpLocked=" + wpLocked + ").");
                                }
                            }
                            else if (wpDownloaded || periodicWpCheck)
                            {
                                string wpErr;
                                ClassroomPolicyEnforcer.ApplyWallpaperPolicy(wpLocked, localWpPath, out wpErr);
                                lastWallpaperEnforceUtc = DateTime.UtcNow;
                            }

                            // Always actively monitor blocked apps every cycle
                            int killed = ClassroomPolicyEnforcer.EnforceBlockedApps(activeBlockedAppsCsv);
                            if (killed > 0) Log("Closed " + killed + " blocked application process(es).");

                            // Execute pending one-time power command (restart / shutdown with 30s student warning)
                            string cmdId = st.Data.ContainsKey("pendingCommandId") ? st.Data["pendingCommandId"] : "";
                            string cmdAction = st.Data.ContainsKey("pendingCommandAction") ? st.Data["pendingCommandAction"] : "";
                            string cmdReason = st.Data.ContainsKey("pendingCommandReason") ? st.Data["pendingCommandReason"] : "";
                            bool cmdOk = false;
                            string cmdMsg = "";
                            if (!string.IsNullOrEmpty(cmdId) && !string.IsNullOrEmpty(cmdAction))
                            {
                                cmdOk = ClassroomPolicyEnforcer.ExecutePowerCommand(cmdAction, cmdReason, out cmdMsg);
                                Log("Power command " + cmdId + " (" + cmdAction + "): ok=" + cmdOk + " - " + cmdMsg);
                            }

                            if (policyChanged || !string.IsNullOrEmpty(cmdId))
                            {
                                ApiClient.AckClassroomState(
                                    cfg,
                                    appliedPolicyVersion,
                                    true,
                                    netOk,
                                    usbOk,
                                    true,
                                    sitesOk,
                                    lastErr,
                                    cmdId,
                                    cmdOk,
                                    cmdMsg);
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    Log("Classroom policy loop warning: " + ex.Message);
                }

                SleepInterruptible(5);
            }
        }

        private void RunScreenPipeServer()
        {
            while (!stopping)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    PipeSecurity pipeSec = new PipeSecurity();
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
                        PipeAccessRights.ReadWrite, AccessControlType.Allow));

                    pipe = new NamedPipeServerStream(
                        ScreenPipeName,
                        PipeDirection.InOut,
                        2,
                        PipeTransmissionMode.Byte,
                        PipeOptions.None,
                        64 * 1024,
                        4096,
                        pipeSec);

                    pipe.WaitForConnection();

                    using (StreamReader reader = new StreamReader(pipe, Encoding.UTF8, false, 65536, true))
                    {
                        string line = reader.ReadLine();
                        bool curLocked;
                        string curLockMsg;
                        lock (classroomLock)
                        {
                            curLocked = screenLocked;
                            curLockMsg = lockMessage;
                        }
                        string reply = "{\"mode\":\"idle\",\"intervalMs\":3000,\"maxWidth\":480,\"quality\":55"
                            + ",\"screenLocked\":" + (curLocked ? "\"true\"" : "\"false\"")
                            + ",\"lockMessage\":" + JsonUtil.Escape(curLockMsg) + "}";

                        if (!string.IsNullOrEmpty(line))
                        {
                            ClientConfig cfg = ConfigStore.Load(configPath, dpapiScope);
                            if (cfg != null && !string.IsNullOrEmpty(cfg.DeviceToken) && !revoked && (isApproved || cfg.Status == "approved"))
                            {
                                ApiResponse resp = ApiClient.SendScreenFrame(cfg, line);
                                if (resp.Ok && resp.Data != null)
                                {
                                    string mode = resp.Data.ContainsKey("mode") ? resp.Data["mode"] : "idle";
                                    string intMs = resp.Data.ContainsKey("intervalMs") ? resp.Data["intervalMs"] : "3000";
                                    string maxW = resp.Data.ContainsKey("maxWidth") ? resp.Data["maxWidth"] : "480";
                                    string qual = resp.Data.ContainsKey("quality") ? resp.Data["quality"] : "55";
                                    string rLocked = resp.Data.ContainsKey("screenLocked") ? resp.Data["screenLocked"] : (curLocked ? "true" : "false");
                                    string rMsg = resp.Data.ContainsKey("lockMessage") ? resp.Data["lockMessage"] : curLockMsg;
                                    bool curWpLocked;
                                    string curWpPath;
                                    lock (classroomLock)
                                    {
                                        screenLocked = string.Equals(rLocked, "true", StringComparison.OrdinalIgnoreCase);
                                        if (!string.IsNullOrEmpty(rMsg)) lockMessage = rMsg;
                                        curWpLocked = wallpaperLocked;
                                        curWpPath = activeWallpaperPath;
                                    }
                                    reply = "{\"mode\":" + JsonUtil.Escape(mode)
                                        + ",\"intervalMs\":" + intMs
                                        + ",\"maxWidth\":" + maxW
                                        + ",\"quality\":" + qual
                                        + ",\"screenLocked\":" + JsonUtil.Escape(rLocked)
                                        + ",\"lockMessage\":" + JsonUtil.Escape(rMsg)
                                        + ",\"wallpaperLocked\":" + JsonUtil.Escape(curWpLocked ? "true" : "false")
                                        + ",\"wallpaperPath\":" + JsonUtil.Escape(curWpPath ?? "") + "}";
                                }
                            }
                        }

                        byte[] outBytes = Encoding.UTF8.GetBytes(reply + "\n");
                        pipe.Write(outBytes, 0, outBytes.Length);
                        pipe.Flush();
                    }
                }
                catch (Exception spEx)
                {
                    Log("Screen pipe warning: " + spEx.Message);
                    Thread.Sleep(250);
                }
                finally
                {
                    if (pipe != null)
                    {
                        try { pipe.Dispose(); } catch { }
                    }
                }
            }
        }

        private void RunPipeServer()
        {
            while (!stopping)
            {
                NamedPipeServerStream pipe = null;
                try
                {
                    PipeSecurity pipeSec = new PipeSecurity();
                    // Allow interactive Users read-only IPC status query; SYSTEM & Admins full control
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null),
                        PipeAccessRights.FullControl, AccessControlType.Allow));
                    pipeSec.AddAccessRule(new PipeAccessRule(
                        new SecurityIdentifier(WellKnownSidType.AuthenticatedUserSid, null),
                        PipeAccessRights.ReadWrite, AccessControlType.Allow));

                    pipe = new NamedPipeServerStream(
                        PipeName,
                        PipeDirection.InOut,
                        4,
                        PipeTransmissionMode.Byte,
                        PipeOptions.None,
                        1024,
                        4096,
                        pipeSec);

                    pipe.WaitForConnection();
                    byte[] payload = Encoding.UTF8.GetBytes(GetStatusJson() + "\n");
                    pipe.Write(payload, 0, payload.Length);
                    pipe.Flush();
                }
                catch (Exception spEx)
                {
                    Log("Screen pipe warning: " + spEx.Message);
                    Thread.Sleep(250);
                }
                finally
                {
                    if (pipe != null)
                    {
                        try { pipe.Dispose(); } catch { }
                    }
                }
            }
        }

        private void SleepInterruptible(int seconds)
        {
            int elapsed = 0;
            while (!stopping && elapsed < seconds * 1000)
            {
                Thread.Sleep(250);
                elapsed += 250;
            }
        }

        private void Log(string message)
        {
            try
            {
                if (string.IsNullOrEmpty(logPath)) return;
                string dir = Path.GetDirectoryName(logPath);
                if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir)) Directory.CreateDirectory(dir);
                File.AppendAllText(logPath, DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss") + " " + message + Environment.NewLine, Encoding.UTF8);
            }
            catch
            {
                // Non-fatal
            }
        }
    }
}
