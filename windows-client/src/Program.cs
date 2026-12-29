using System;
using System.IO;
using System.Windows.Forms;

namespace SMBM.LabClient
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            // Automated verification mode for testing the compiled SMBM-Lab-Client.exe
            // against a real HTTPS enrollment server without altering live machines.
            if (args != null && args.Length > 0 && args[0].StartsWith("--"))
            {
                return RunCliMode(args);
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
            return 0;
        }

        private static int RunCliMode(string[] args)
        {
            string cmd = args[0].ToLowerInvariant();
            try
            {
                if (cmd == "--version")
                {
                    Console.WriteLine("SMBM-Lab-Client " + DeviceIdentity.ClientVersion);
                    return 0;
                }
                if (cmd == "--self-test-enroll" && args.Length >= 6)
                {
                    // --self-test-enroll <serverUrl> <certPin> <enrollmentCode> <computerName> <configOutPath>
                    string serverUrl = args[1];
                    string certPin = args[2];
                    string code = args[3];
                    string hostname = args[4];
                    string cfgPath = args[5];

                    ApiResponse resp = ApiClient.Enroll(serverUrl, hostname, code, certPin);
                    if (!resp.Ok)
                    {
                        Console.Error.WriteLine("ENROLL_FAILED:" + resp.StatusCode + ":" + (resp.Error ?? "unknown"));
                        return 2;
                    }

                    ClientConfig cfg = new ClientConfig();
                    cfg.ServerUrl = serverUrl;
                    cfg.ComputerName = hostname;
                    cfg.CertFingerprintSha256 = certPin;
                    cfg.DeviceUuid = resp.Data.ContainsKey("deviceUuid") ? resp.Data["deviceUuid"] : "";
                    cfg.DeviceToken = resp.Data.ContainsKey("deviceToken") ? resp.Data["deviceToken"] : "";
                    cfg.RequestId = resp.Data.ContainsKey("requestId") ? resp.Data["requestId"] : "";
                    cfg.Status = resp.Data.ContainsKey("status") ? resp.Data["status"] : "pending";
                    ConfigStore.Save(cfg, cfgPath);
                    Console.WriteLine("ENROLLED:" + cfg.Status + ":" + cfg.RequestId + ":" + cfg.DeviceUuid);
                    return 0;
                }
                if (cmd == "--enroll-machine-stdin" && args.Length >= 5)
                {
                    // --enroll-machine-stdin <serverUrl> <certPin> <computerName> <configOutPath>
                    // Reads the one-time enrollment code from stdin so it never appears in process command-line logs.
                    string serverUrl = args[1];
                    string certPin = args[2];
                    string hostname = args[3];
                    string cfgPath = args[4];
                    string code = (Console.ReadLine() ?? "").Trim().ToUpperInvariant();
                    if (string.IsNullOrEmpty(code))
                    {
                        Console.Error.WriteLine("MISSING_CODE");
                        return 2;
                    }

                    ApiResponse resp = ApiClient.Enroll(serverUrl, hostname, code, certPin);
                    code = "";
                    if (!resp.Ok)
                    {
                        Console.Error.WriteLine("ENROLL_FAILED:" + resp.StatusCode + ":" + (resp.Error ?? "unknown"));
                        return 2;
                    }

                    ClientConfig cfg = new ClientConfig();
                    cfg.ServerUrl = serverUrl;
                    cfg.ComputerName = hostname;
                    cfg.CertFingerprintSha256 = certPin;
                    cfg.DeviceUuid = resp.Data.ContainsKey("deviceUuid") ? resp.Data["deviceUuid"] : "";
                    cfg.DeviceToken = resp.Data.ContainsKey("deviceToken") ? resp.Data["deviceToken"] : "";
                    cfg.RequestId = resp.Data.ContainsKey("requestId") ? resp.Data["requestId"] : "";
                    cfg.Status = resp.Data.ContainsKey("status") ? resp.Data["status"] : "pending";
                    // ALWAYS keep live Windows local account provisioning disabled by default!
                    cfg.EnableLiveAccountProvisioning = false;
                    ConfigStore.Save(cfg, cfgPath, System.Security.Cryptography.DataProtectionScope.LocalMachine);
                    Console.WriteLine("ENROLLED_MACHINE:" + cfg.Status + ":" + cfg.RequestId);
                    return 0;
                }
                if (cmd == "--enroll-bulk-stdin" && args.Length >= 6)
                {
                    // --enroll-bulk-stdin <serverUrl> <certPin> <batchId> <computerName> <configOutPath>
                    // Reads the time-limited bulk batch token from stdin so it never appears in command-line logs.
                    string serverUrl = args[1];
                    string certPin = args[2];
                    string batchId = args[3];
                    string hostname = args[4];
                    string cfgPath = args[5];
                    string batchToken = (Console.ReadLine() ?? "").Trim();
                    if (string.IsNullOrEmpty(batchToken))
                    {
                        Console.Error.WriteLine("MISSING_BATCH_TOKEN");
                        return 2;
                    }

                    ApiResponse resp = ApiClient.EnrollBulk(serverUrl, hostname, batchId, batchToken, certPin);
                    batchToken = "";
                    if (!resp.Ok)
                    {
                        Console.Error.WriteLine("BULK_ENROLL_FAILED:" + resp.StatusCode + ":" + (resp.Error ?? "unknown"));
                        return 2;
                    }

                    ClientConfig cfg = new ClientConfig();
                    cfg.ServerUrl = serverUrl;
                    cfg.ComputerName = hostname;
                    cfg.CertFingerprintSha256 = certPin;
                    cfg.DeviceUuid = resp.Data.ContainsKey("deviceUuid") ? resp.Data["deviceUuid"] : "";
                    cfg.DeviceToken = resp.Data.ContainsKey("deviceToken") ? resp.Data["deviceToken"] : "";
                    cfg.RequestId = resp.Data.ContainsKey("requestId") ? resp.Data["requestId"] : "";
                    cfg.Status = resp.Data.ContainsKey("status") ? resp.Data["status"] : "pending";
                    // Live Windows local account provisioning ALWAYS remains disabled by default!
                    cfg.EnableLiveAccountProvisioning = false;
                    ConfigStore.Save(cfg, cfgPath, System.Security.Cryptography.DataProtectionScope.LocalMachine);
                    Console.WriteLine("BULK_ENROLLED:" + cfg.Status + ":" + cfg.RequestId + ":" + cfg.DeviceUuid);
                    return 0;
                }
                if (cmd == "--self-test-heartbeat" && args.Length >= 2)
                {
                    ClientConfig cfg = ConfigStore.Load(args[1]);
                    if (cfg == null)
                    {
                        Console.Error.WriteLine("CONFIG_MISSING");
                        return 3;
                    }
                    ApiResponse hb = ApiClient.SendHeartbeat(cfg);
                    if (!hb.Ok)
                    {
                        Console.Error.WriteLine("HEARTBEAT_FAILED:" + hb.StatusCode + ":" + (hb.Error ?? "unknown"));
                        return 4;
                    }
                    Console.WriteLine("HEARTBEAT_OK:" + (hb.Data.ContainsKey("onlineStatus") ? hb.Data["onlineStatus"] : "online"));
                    return 0;
                }
                if (cmd == "--self-test-disconnect" && args.Length >= 2)
                {
                    ClientConfig cfg = ConfigStore.Load(args[1]);
                    if (cfg == null) return 3;
                    ApiResponse dc = ApiClient.Disconnect(cfg);
                    if (!dc.Ok)
                    {
                        Console.Error.WriteLine("DISCONNECT_FAILED:" + dc.StatusCode + ":" + (dc.Error ?? "unknown"));
                        return 5;
                    }
                    Console.WriteLine("DISCONNECT_OK:offline");
                    return 0;
                }
                Console.Error.WriteLine("UNKNOWN_ARGS");
                return 1;
            }
            catch (Exception ex)
            {
                Console.Error.WriteLine("EXCEPTION:" + ex.Message);
                return 9;
            }
        }
    }
}
