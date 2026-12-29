using System;
using System.IO;
using System.Security.Cryptography;
using System.ServiceProcess;

namespace SMBM.LabClient
{
    internal sealed class LabClientService : ServiceBase
    {
        public const string SvcName = "SMBMLabClientService";
        private ServiceWorker worker;

        public LabClientService()
        {
            ServiceName = SvcName;
            CanStop = true;
            CanShutdown = true;
            AutoLog = true;
        }

        protected override void OnStart(string[] args)
        {
            ConfigStore.EnsureSecureMachineDirectory();
            string logPath = Path.Combine(ConfigStore.MachineDataDir, "service.log");
            string ledgerPath = Path.Combine(ConfigStore.MachineDataDir, "managed-accounts.json");
            worker = new ServiceWorker(ConfigStore.MachineConfigPath, DataProtectionScope.LocalMachine, logPath, ledgerPath);
            worker.Start();
        }

        protected override void OnStop()
        {
            if (worker != null) worker.Stop();
        }

        protected override void OnShutdown()
        {
            if (worker != null) worker.Stop();
        }

        private static int Main(string[] args)
        {
            if (args != null && args.Length > 0)
            {
                string cmd = args[0].ToLowerInvariant();
                if (cmd == "--version")
                {
                    Console.WriteLine("SMBM-Lab-Service " + DeviceIdentity.ClientVersion);
                    return 0;
                }
                if (cmd == "--console")
                {
                    Console.WriteLine("Running SMBM Lab Client Service in console mode (Press Ctrl+C to stop)...");
                    ServiceWorker w = new ServiceWorker(
                        ConfigStore.MachineConfigPath,
                        DataProtectionScope.LocalMachine,
                        Path.Combine(ConfigStore.MachineDataDir, "service.log"),
                        Path.Combine(ConfigStore.MachineDataDir, "managed-accounts.json"));
                    w.Start();
                    System.Threading.Thread.Sleep(System.Threading.Timeout.Infinite);
                    return 0;
                }
                if (cmd == "--migrate-from" && args.Length >= 2)
                {
                    bool ok = ConfigStore.MigrateUserConfigToMachine(args[1], ConfigStore.MachineConfigPath);
                    Console.WriteLine(ok ? "MIGRATED_OK" : "MIGRATE_NOT_FOUND");
                    return ok ? 0 : 2;
                }
                if (cmd == "--provisioning-status")
                {
                    string cfgPath = args.Length >= 2 ? args[1] : ConfigStore.MachineConfigPath;
                    DataProtectionScope scope = args.Length >= 2 ? DataProtectionScope.CurrentUser : DataProtectionScope.LocalMachine;
                    ClientConfig cfg = ConfigStore.Load(cfgPath, scope);
                    if (cfg == null)
                    {
                        Console.Error.WriteLine("CONFIG_NOT_FOUND:" + cfgPath);
                        return 2;
                    }
                    Console.WriteLine(JsonUtil.BuildObject(
                        "computerName", cfg.ComputerName,
                        "serverUrl", cfg.ServerUrl,
                        "status", cfg.Status,
                        "enableLiveAccountProvisioning", cfg.EnableLiveAccountProvisioning ? "true" : "false",
                        "configPath", cfgPath));
                    return 0;
                }
                if (cmd == "--set-live-provisioning" && args.Length >= 4)
                {
                    // Host-locked local administrator toggle:
                    // --set-live-provisioning <true|false> --confirm-host <COMPUTERNAME> [optionalConfigPathForIsolatedTest]
                    string flagRaw = args[1].ToLowerInvariant();
                    if (flagRaw != "true" && flagRaw != "false")
                    {
                        Console.Error.WriteLine("INVALID_VALUE: Use true or false.");
                        return 2;
                    }
                    if (!string.Equals(args[2], "--confirm-host", StringComparison.OrdinalIgnoreCase))
                    {
                        Console.Error.WriteLine("MISSING_CONFIRM_HOST");
                        return 2;
                    }
                    string confirmHost = args[3].Trim();
                    bool enable = flagRaw == "true";
                    bool isIsolatedPath = args.Length >= 5;
                    string cfgPath = isIsolatedPath ? args[4] : ConfigStore.MachineConfigPath;
                    DataProtectionScope scope = isIsolatedPath ? DataProtectionScope.CurrentUser : DataProtectionScope.LocalMachine;

                    ClientConfig cfg = ConfigStore.Load(cfgPath, scope);
                    if (cfg == null || string.IsNullOrEmpty(cfg.DeviceToken))
                    {
                        Console.Error.WriteLine("ENROLLMENT_NOT_FOUND");
                        return 3;
                    }
                    if (!string.Equals(cfg.ComputerName, confirmHost, StringComparison.OrdinalIgnoreCase))
                    {
                        Console.Error.WriteLine("HOST_MISMATCH: Enrolled config is for '" + cfg.ComputerName + "', not '" + confirmHost + "'.");
                        return 4;
                    }
                    if (!isIsolatedPath && !string.Equals(Environment.MachineName, confirmHost, StringComparison.OrdinalIgnoreCase))
                    {
                        Console.Error.WriteLine("MACHINE_MISMATCH: This PC is '" + Environment.MachineName + "', not '" + confirmHost + "'.");
                        return 5;
                    }
                    if (enable && !string.Equals(cfg.Status, "approved", StringComparison.OrdinalIgnoreCase))
                    {
                        Console.Error.WriteLine("DEVICE_NOT_APPROVED: Cannot enable live provisioning while status is '" + cfg.Status + "'.");
                        return 6;
                    }

                    // Preserve existing approved enrollment, DPAPI token, ServerUrl, and TLS cert pin untouched!
                    cfg.EnableLiveAccountProvisioning = enable;
                    ConfigStore.Save(cfg, cfgPath, scope);
                    Console.WriteLine("PROVISIONING_MODE:" + (enable ? "LIVE" : "DRY_RUN") + ":" + cfg.ComputerName);
                    return 0;
                }
                if (cmd == "--dry-run-process-once" && args.Length >= 3)
                {
                    ClientConfig cfg = ConfigStore.Load(args[1], DataProtectionScope.CurrentUser);
                    if (cfg == null) return 3;
                    cfg.EnableLiveAccountProvisioning = false; // ALWAYS dry-run in test command!
                    ServiceWorker w = new ServiceWorker(args[1], DataProtectionScope.CurrentUser, null, args[2]);
                    string note = w.ProcessNextJob(cfg);
                    Console.WriteLine("JOB_RESULT:" + (note ?? "NONE"));
                    return 0;
                }
            }

            ServiceBase.Run(new LabClientService());
            return 0;
        }
    }
}
