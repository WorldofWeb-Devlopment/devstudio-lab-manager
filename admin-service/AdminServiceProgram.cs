using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.ServiceProcess;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

[assembly: AssemblyTitle("SMBM Lab Manager Admin Server Service")]
[assembly: AssemblyProduct("SMBM Lab Manager Admin Server")]
[assembly: AssemblyCompany("DNU SMBM National Public School")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]
[assembly: AssemblyInformationalVersion("1.4.0")]

namespace SmbmLabAdminService
{
    public class AdminServiceConfig
    {
        public string NodeExePath;
        public string BackendScriptPath;
        public string WorkingDir;
        public string Host;
        public string LanIp;
        public int Port;
        public string PublicServerUrl;
        public string DbPath;
        public string CertDir;
        public string BackupDir;
        public string UpdatesDir;
        public string SoftwareRepoDir;
        public string SharedFilesDir;
        public string CollectedWorkDir;
        public string StaticDistDir;
        public string ClientExePath;
        public string LogDir;
        public string AllowedOrigins;

        public AdminServiceConfig()
        {
            string appDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string dataRoot = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "SMBM Lab Admin");

            NodeExePath = Path.Combine(appDir, "runtime", "node.exe");
            BackendScriptPath = Path.Combine(appDir, "app", "backend", "src", "server.mjs");
            WorkingDir = Path.Combine(appDir, "app", "backend");
            Host = "0.0.0.0";
            LanIp = "";
            Port = 8443;
            PublicServerUrl = "";
            DbPath = Path.Combine(dataRoot, "data", "smbm-lab.sqlite");
            CertDir = Path.Combine(dataRoot, "certs");
            BackupDir = Path.Combine(dataRoot, "backups");
            UpdatesDir = Path.Combine(dataRoot, "updates");
            SoftwareRepoDir = Path.Combine(dataRoot, "software-repo");
            SharedFilesDir = Path.Combine(dataRoot, "shared-files");
            CollectedWorkDir = Path.Combine(dataRoot, "collected-work");
            StaticDistDir = Path.Combine(appDir, "app", "admin-dashboard", "dist");
            ClientExePath = Path.Combine(appDir, "app", "client-installers", "SMBM-Lab-Client.exe");
            LogDir = Path.Combine(dataRoot, "logs");
            AllowedOrigins = "";
        }

        private static string ExtractJsonString(string json, string key)
        {
            string pattern = "\"" + Regex.Escape(key) + "\"\\s*:\\s*\"((?:\\\\.|[^\"\\\\])*)\"";
            Match m = Regex.Match(json, pattern, RegexOptions.IgnoreCase);
            if (!m.Success) return null;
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

        private static int? ExtractJsonInt(string json, string key)
        {
            string pattern = "\"" + Regex.Escape(key) + "\"\\s*:\\s*(\\d+)";
            Match m = Regex.Match(json, pattern, RegexOptions.IgnoreCase);
            if (!m.Success) return null;
            int val;
            if (int.TryParse(m.Groups[1].Value, out val)) return val;
            return null;
        }

        public static AdminServiceConfig Load(string explicitPath)
        {
            AdminServiceConfig cfg = new AdminServiceConfig();
            string defaultCfg = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                "SMBM Lab Admin", "config", "service-config.json");
            string path = string.IsNullOrEmpty(explicitPath) ? defaultCfg : explicitPath;

            if (File.Exists(path))
            {
                string json = File.ReadAllText(path, Encoding.UTF8);
                string s;
                int? n;

                s = ExtractJsonString(json, "nodeExePath"); if (!string.IsNullOrEmpty(s)) cfg.NodeExePath = s;
                s = ExtractJsonString(json, "backendScriptPath"); if (!string.IsNullOrEmpty(s)) cfg.BackendScriptPath = s;
                s = ExtractJsonString(json, "workingDir"); if (!string.IsNullOrEmpty(s)) cfg.WorkingDir = s;
                s = ExtractJsonString(json, "host"); if (!string.IsNullOrEmpty(s)) cfg.Host = s;
                s = ExtractJsonString(json, "lanIp"); if (!string.IsNullOrEmpty(s)) cfg.LanIp = s;
                n = ExtractJsonInt(json, "port"); if (n.HasValue && n.Value >= 1 && n.Value <= 65535) cfg.Port = n.Value;
                s = ExtractJsonString(json, "publicServerUrl"); if (!string.IsNullOrEmpty(s)) cfg.PublicServerUrl = s;
                s = ExtractJsonString(json, "dbPath"); if (!string.IsNullOrEmpty(s)) cfg.DbPath = s;
                s = ExtractJsonString(json, "certDir"); if (!string.IsNullOrEmpty(s)) cfg.CertDir = s;
                s = ExtractJsonString(json, "backupDir"); if (!string.IsNullOrEmpty(s)) cfg.BackupDir = s;
                string cfgUpdates = ExtractJsonString(json, "updatesDir");
                string cfgRepo = ExtractJsonString(json, "softwareRepoDir");
                string cfgShared = ExtractJsonString(json, "sharedFilesDir");
                string cfgCollected = ExtractJsonString(json, "collectedWorkDir");
                string derivedRoot = !string.IsNullOrEmpty(cfg.BackupDir)
                    ? Path.GetDirectoryName(cfg.BackupDir.TrimEnd('\\'))
                    : null;
                if (!string.IsNullOrEmpty(cfgUpdates)) cfg.UpdatesDir = cfgUpdates;
                else if (!string.IsNullOrEmpty(derivedRoot)) cfg.UpdatesDir = Path.Combine(derivedRoot, "updates");
                if (!string.IsNullOrEmpty(cfgRepo)) cfg.SoftwareRepoDir = cfgRepo;
                else if (!string.IsNullOrEmpty(derivedRoot)) cfg.SoftwareRepoDir = Path.Combine(derivedRoot, "software-repo");
                if (!string.IsNullOrEmpty(cfgShared)) cfg.SharedFilesDir = cfgShared;
                else if (!string.IsNullOrEmpty(derivedRoot)) cfg.SharedFilesDir = Path.Combine(derivedRoot, "shared-files");
                if (!string.IsNullOrEmpty(cfgCollected)) cfg.CollectedWorkDir = cfgCollected;
                else if (!string.IsNullOrEmpty(derivedRoot)) cfg.CollectedWorkDir = Path.Combine(derivedRoot, "collected-work");
                s = ExtractJsonString(json, "staticDistDir"); if (!string.IsNullOrEmpty(s)) cfg.StaticDistDir = s;
                s = ExtractJsonString(json, "clientExePath"); if (!string.IsNullOrEmpty(s)) cfg.ClientExePath = s;
                s = ExtractJsonString(json, "logDir"); if (!string.IsNullOrEmpty(s)) cfg.LogDir = s;
                s = ExtractJsonString(json, "allowedOrigins"); if (!string.IsNullOrEmpty(s)) cfg.AllowedOrigins = s;
            }

            if (string.IsNullOrEmpty(cfg.PublicServerUrl) && !string.IsNullOrEmpty(cfg.LanIp))
            {
                cfg.PublicServerUrl = "https://" + cfg.LanIp + ":" + cfg.Port;
            }
            return cfg;
        }
    }

    public class RollingLogger
    {
        private readonly object _lock = new object();
        private readonly string _logPath;
        private const long MaxBytes = 10L * 1024L * 1024L;
        private const int MaxArchives = 5;

        public RollingLogger(string logDir)
        {
            Directory.CreateDirectory(logDir);
            _logPath = Path.Combine(logDir, "admin-service.log");
        }

        public void Write(string level, string message)
        {
            string line = string.Format("[{0}] [{1}] {2}{3}",
                DateTime.Now.ToString("yyyy-MM-dd HH:mm:ss"),
                level,
                message,
                Environment.NewLine);

            lock (_lock)
            {
                try
                {
                    RotateIfNeeded();
                    File.AppendAllText(_logPath, line, Encoding.UTF8);
                }
                catch
                {
                    // Avoid crashing supervisor if logging briefly collides
                }
            }
        }

        private void RotateIfNeeded()
        {
            if (!File.Exists(_logPath)) return;
            FileInfo fi = new FileInfo(_logPath);
            if (fi.Length < MaxBytes) return;

            string oldest = _logPath + "." + MaxArchives;
            if (File.Exists(oldest)) File.Delete(oldest);
            for (int i = MaxArchives - 1; i >= 1; i--)
            {
                string src = _logPath + "." + i;
                string dst = _logPath + "." + (i + 1);
                if (File.Exists(src)) File.Move(src, dst);
            }
            File.Move(_logPath, _logPath + ".1");
        }
    }

    public class NodeSupervisor
    {
        private readonly AdminServiceConfig _cfg;
        private readonly RollingLogger _log;
        private readonly ManualResetEvent _stopEvent = new ManualResetEvent(false);
        private Thread _worker;
        private Process _child;
        private readonly object _procLock = new object();
        private volatile bool _stopping;

        public NodeSupervisor(AdminServiceConfig cfg)
        {
            _cfg = cfg;
            _log = new RollingLogger(cfg.LogDir);
        }

        public void Start()
        {
            _stopping = false;
            _stopEvent.Reset();
            _log.Write("INFO", "SMBM Lab Admin Service supervisor starting (Port=" + _cfg.Port + ", Host=" + _cfg.Host + ").");
            _worker = new Thread(RunLoop);
            _worker.IsBackground = true;
            _worker.Start();
        }

        public void Stop()
        {
            _stopping = true;
            _stopEvent.Set();
            _log.Write("INFO", "Stopping SMBM Lab Admin Service supervisor...");
            KillChild();
            if (_worker != null && _worker.IsAlive)
            {
                _worker.Join(8000);
            }
            _log.Write("INFO", "SMBM Lab Admin Service supervisor stopped cleanly.");
        }

        private void KillChild()
        {
            Process proc = null;
            lock (_procLock)
            {
                proc = _child;
            }
            if (proc == null) return;
            try
            {
                if (!proc.HasExited)
                {
                    proc.Kill();
                    proc.WaitForExit(5000);
                }
            }
            catch (Exception ex)
            {
                _log.Write("WARN", "Error stopping child node.exe: " + ex.Message);
            }
        }

        private void EnsureDirs()
        {
            try
            {
                string dbDir = Path.GetDirectoryName(_cfg.DbPath);
                if (!string.IsNullOrEmpty(dbDir)) Directory.CreateDirectory(dbDir);
                if (!string.IsNullOrEmpty(_cfg.CertDir)) Directory.CreateDirectory(_cfg.CertDir);
                if (!string.IsNullOrEmpty(_cfg.BackupDir)) Directory.CreateDirectory(_cfg.BackupDir);
                if (!string.IsNullOrEmpty(_cfg.UpdatesDir)) Directory.CreateDirectory(_cfg.UpdatesDir);
                if (!string.IsNullOrEmpty(_cfg.SoftwareRepoDir)) Directory.CreateDirectory(_cfg.SoftwareRepoDir);
                if (!string.IsNullOrEmpty(_cfg.SharedFilesDir)) Directory.CreateDirectory(_cfg.SharedFilesDir);
                if (!string.IsNullOrEmpty(_cfg.CollectedWorkDir)) Directory.CreateDirectory(_cfg.CollectedWorkDir);
                if (!string.IsNullOrEmpty(_cfg.LogDir)) Directory.CreateDirectory(_cfg.LogDir);
            }
            catch (Exception ex)
            {
                _log.Write("WARN", "Directory creation warning: " + ex.Message);
            }
        }

        private void RunLoop()
        {
            EnsureDirs();
            int backoffSeconds = 3;

            while (!_stopping)
            {
                if (!File.Exists(_cfg.NodeExePath))
                {
                    _log.Write("ERROR", "Bundled node.exe not found at: " + _cfg.NodeExePath);
                    if (_stopEvent.WaitOne(TimeSpan.FromSeconds(15))) break;
                    continue;
                }
                if (!File.Exists(_cfg.BackendScriptPath))
                {
                    _log.Write("ERROR", "Backend entry script not found at: " + _cfg.BackendScriptPath);
                    if (_stopEvent.WaitOne(TimeSpan.FromSeconds(15))) break;
                    continue;
                }

                DateTime startedAt = DateTime.UtcNow;
                int exitCode = -1;

                try
                {
                    ProcessStartInfo psi = new ProcessStartInfo();
                    psi.FileName = _cfg.NodeExePath;
                    psi.Arguments = "\"" + _cfg.BackendScriptPath + "\"";
                    psi.WorkingDirectory = _cfg.WorkingDir;
                    psi.UseShellExecute = false;
                    psi.CreateNoWindow = true;
                    psi.RedirectStandardOutput = true;
                    psi.RedirectStandardError = true;

                    psi.EnvironmentVariables["HOST"] = _cfg.Host;
                    psi.EnvironmentVariables["PORT"] = _cfg.Port.ToString();
                    if (!string.IsNullOrEmpty(_cfg.LanIp)) psi.EnvironmentVariables["LAN_IP"] = _cfg.LanIp;
                    if (!string.IsNullOrEmpty(_cfg.PublicServerUrl)) psi.EnvironmentVariables["PUBLIC_SERVER_URL"] = _cfg.PublicServerUrl;
                    psi.EnvironmentVariables["DB_PATH"] = _cfg.DbPath;
                    psi.EnvironmentVariables["CERT_DIR"] = _cfg.CertDir;
                    psi.EnvironmentVariables["BACKUP_DIR"] = _cfg.BackupDir;
                    psi.EnvironmentVariables["UPDATES_DIR"] = _cfg.UpdatesDir;
                    psi.EnvironmentVariables["SOFTWARE_REPO_DIR"] = _cfg.SoftwareRepoDir;
                    psi.EnvironmentVariables["SHARED_FILES_DIR"] = _cfg.SharedFilesDir;
                    psi.EnvironmentVariables["COLLECTED_WORK_DIR"] = _cfg.CollectedWorkDir;
                    psi.EnvironmentVariables["STATIC_DIST_DIR"] = _cfg.StaticDistDir;
                    psi.EnvironmentVariables["CLIENT_EXE_PATH"] = _cfg.ClientExePath;
                    psi.EnvironmentVariables["SMBM_ADMIN_SERVICE_MODE"] = "1";
                    if (!string.IsNullOrEmpty(_cfg.AllowedOrigins))
                    {
                        psi.EnvironmentVariables["ALLOWED_ORIGINS"] = _cfg.AllowedOrigins;
                    }
                    else if (!string.IsNullOrEmpty(_cfg.PublicServerUrl))
                    {
                        psi.EnvironmentVariables["ALLOWED_ORIGINS"] =
                            _cfg.PublicServerUrl + ",https://127.0.0.1:" + _cfg.Port + ",https://localhost:" + _cfg.Port;
                    }

                    Process proc = new Process();
                    proc.StartInfo = psi;
                    proc.EnableRaisingEvents = true;
                    proc.OutputDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (!string.IsNullOrEmpty(e.Data)) _log.Write("NODE", e.Data);
                    };
                    proc.ErrorDataReceived += delegate(object s, DataReceivedEventArgs e)
                    {
                        if (!string.IsNullOrEmpty(e.Data)) _log.Write("NODE-ERR", e.Data);
                    };

                    lock (_procLock)
                    {
                        _child = proc;
                    }

                    proc.Start();
                    proc.BeginOutputReadLine();
                    proc.BeginErrorReadLine();
                    _log.Write("INFO", "Launched node.exe PID=" + proc.Id);

                    while (!_stopping && !proc.HasExited)
                    {
                        _stopEvent.WaitOne(500);
                    }

                    if (!proc.HasExited)
                    {
                        KillChild();
                    }
                    exitCode = proc.HasExited ? proc.ExitCode : 0;
                    proc.Dispose();
                }
                catch (Exception ex)
                {
                    _log.Write("ERROR", "Exception running node.exe: " + ex.Message);
                }
                finally
                {
                    lock (_procLock)
                    {
                        _child = null;
                    }
                }

                if (_stopping) break;

                double uptimeSec = (DateTime.UtcNow - startedAt).TotalSeconds;
                if (uptimeSec >= 60.0)
                {
                    backoffSeconds = 3;
                }
                _log.Write("WARN", "Backend node.exe exited unexpectedly (code=" + exitCode + ", uptime=" + Math.Round(uptimeSec, 1) + "s). Auto-recovering in " + backoffSeconds + "s...");

                if (_stopEvent.WaitOne(TimeSpan.FromSeconds(backoffSeconds))) break;
                backoffSeconds = Math.Min(30, backoffSeconds * 2);
            }
        }
    }

    public class AdminWindowsService : ServiceBase
    {
        public const string ServiceId = "SMBMLabAdminService";
        private readonly NodeSupervisor _supervisor;

        public AdminWindowsService(AdminServiceConfig cfg)
        {
            ServiceName = ServiceId;
            CanStop = true;
            CanShutdown = true;
            AutoLog = true;
            _supervisor = new NodeSupervisor(cfg);
        }

        protected override void OnStart(string[] args)
        {
            _supervisor.Start();
        }

        protected override void OnStop()
        {
            _supervisor.Stop();
        }

        protected override void OnShutdown()
        {
            _supervisor.Stop();
            base.OnShutdown();
        }
    }

    static class Program
    {
        static int Main(string[] args)
        {
            bool consoleMode = false;
            string configPath = null;

            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] == "--console") consoleMode = true;
                else if (args[i] == "--config" && i + 1 < args.Length)
                {
                    configPath = args[i + 1];
                    i++;
                }
            }

            AdminServiceConfig cfg = AdminServiceConfig.Load(configPath);

            if (consoleMode)
            {
                NodeSupervisor sup = new NodeSupervisor(cfg);
                Console.CancelKeyPress += delegate(object s, ConsoleCancelEventArgs e)
                {
                    e.Cancel = true;
                    sup.Stop();
                };
                sup.Start();
                Console.WriteLine("SMBM Lab Admin Service running in console mode (Port " + cfg.Port + "). Press ENTER to stop...");
                Console.ReadLine();
                sup.Stop();
                return 0;
            }

            ServiceBase.Run(new AdminWindowsService(cfg));
            return 0;
        }
    }
}
