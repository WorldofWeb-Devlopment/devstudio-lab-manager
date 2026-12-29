using System;
using System.Collections.Generic;
using System.IO;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;

namespace SMBM.LabClient
{
    internal sealed class ClientConfig
    {
        public string ServerUrl;
        public string ComputerName;
        public string CertFingerprintSha256;
        public string DeviceUuid;
        public string DeviceToken;
        public string RequestId;
        public string Status;
        public bool EnableLiveAccountProvisioning;
    }

    /// <summary>
    /// Stores enrolled device credentials encrypted with Windows DPAPI.
    /// - Pilot standalone client uses CurrentUser scope in %LOCALAPPDATA%\SMBM Lab Manager\device-config.json.
    /// - Windows Service uses LocalMachine scope in %PROGRAMDATA%\SMBM Lab Manager\device-config.json
    ///   protected by restrictive NTFS ACLs (SYSTEM + Administrators only).
    /// Never stores enrollment codes or student passwords.
    /// </summary>
    internal static class ConfigStore
    {
        public static string DefaultConfigPath
        {
            get
            {
                string dir = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "SMBM Lab Manager");
                return Path.Combine(dir, "device-config.json");
            }
        }

        public static string MachineDataDir
        {
            get
            {
                return Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "SMBM Lab Manager");
            }
        }

        public static string MachineConfigPath
        {
            get { return Path.Combine(MachineDataDir, "device-config.json"); }
        }

        public static void EnsureSecureMachineDirectory()
        {
            string dir = MachineDataDir;
            if (!Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }
            try
            {
                DirectoryInfo info = new DirectoryInfo(dir);
                DirectorySecurity sec = new DirectorySecurity();
                sec.SetAccessRuleProtection(true, false);
                SecurityIdentifier systemSid = new SecurityIdentifier(WellKnownSidType.LocalSystemSid, null);
                SecurityIdentifier adminsSid = new SecurityIdentifier(WellKnownSidType.BuiltinAdministratorsSid, null);
                sec.AddAccessRule(new FileSystemAccessRule(
                    systemSid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
                sec.AddAccessRule(new FileSystemAccessRule(
                    adminsSid, FileSystemRights.FullControl,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
                info.SetAccessControl(sec);
            }
            catch
            {
                // Non-admin isolated dev environments cannot always change ACLs; ignore gracefully.
            }
        }

        public static ClientConfig Load(string path)
        {
            return Load(path, DataProtectionScope.CurrentUser);
        }

        public static ClientConfig Load(string path, DataProtectionScope scope)
        {
            if (string.IsNullOrEmpty(path)) path = DefaultConfigPath;
            if (!File.Exists(path)) return null;

            string raw = File.ReadAllText(path, Encoding.UTF8);
            Dictionary<string, string> map = JsonUtil.ParseFlatObject(raw);
            ClientConfig cfg = new ClientConfig();
            cfg.ServerUrl = GetOrEmpty(map, "serverUrl");
            cfg.ComputerName = GetOrEmpty(map, "computerName");
            cfg.CertFingerprintSha256 = GetOrEmpty(map, "certFingerprintSha256");
            cfg.DeviceUuid = GetOrEmpty(map, "deviceUuid");
            cfg.RequestId = GetOrEmpty(map, "requestId");
            cfg.Status = GetOrEmpty(map, "status");
            cfg.EnableLiveAccountProvisioning = string.Equals(
                GetOrEmpty(map, "enableLiveAccountProvisioning"), "true", StringComparison.OrdinalIgnoreCase);

            string encToken = GetOrEmpty(map, "protectedDeviceToken");
            if (!string.IsNullOrEmpty(encToken))
            {
                try
                {
                    byte[] encBytes = Convert.FromBase64String(encToken);
                    byte[] decBytes = ProtectedData.Unprotect(encBytes, null, scope);
                    cfg.DeviceToken = Encoding.UTF8.GetString(decBytes);
                }
                catch
                {
                    // Fallback attempt for migration edge cases
                    try
                    {
                        DataProtectionScope alt = (scope == DataProtectionScope.CurrentUser)
                            ? DataProtectionScope.LocalMachine
                            : DataProtectionScope.CurrentUser;
                        byte[] encBytes = Convert.FromBase64String(encToken);
                        byte[] decBytes = ProtectedData.Unprotect(encBytes, null, alt);
                        cfg.DeviceToken = Encoding.UTF8.GetString(decBytes);
                    }
                    catch
                    {
                        cfg.DeviceToken = "";
                    }
                }
            }
            return cfg;
        }

        public static void Save(ClientConfig cfg, string path)
        {
            Save(cfg, path, DataProtectionScope.CurrentUser);
        }

        public static void Save(ClientConfig cfg, string path, DataProtectionScope scope)
        {
            if (string.IsNullOrEmpty(path)) path = DefaultConfigPath;
            string dir = Path.GetDirectoryName(path);
            if (!string.IsNullOrEmpty(dir) && !Directory.Exists(dir))
            {
                Directory.CreateDirectory(dir);
            }

            string encToken = "";
            if (!string.IsNullOrEmpty(cfg.DeviceToken))
            {
                byte[] plainBytes = Encoding.UTF8.GetBytes(cfg.DeviceToken);
                byte[] encBytes = ProtectedData.Protect(plainBytes, null, scope);
                encToken = Convert.ToBase64String(encBytes);
            }

            string json = JsonUtil.BuildObject(
                "serverUrl", cfg.ServerUrl ?? "",
                "computerName", cfg.ComputerName ?? "",
                "certFingerprintSha256", cfg.CertFingerprintSha256 ?? "",
                "deviceUuid", cfg.DeviceUuid ?? "",
                "protectedDeviceToken", encToken,
                "requestId", cfg.RequestId ?? "",
                "status", cfg.Status ?? "pending",
                "enableLiveAccountProvisioning", cfg.EnableLiveAccountProvisioning ? "true" : "false");

            File.WriteAllText(path, json, Encoding.UTF8);
        }

        public static bool MigrateUserConfigToMachine(string userConfigPath, string machineConfigPath)
        {
            ClientConfig existing = Load(userConfigPath, DataProtectionScope.CurrentUser);
            if (existing == null || string.IsNullOrEmpty(existing.DeviceToken)) return false;
            // Always default upgraded pilot devices to safe Dry-Run mode until admin explicitly opts in!
            existing.EnableLiveAccountProvisioning = false;
            EnsureSecureMachineDirectory();
            Save(existing, machineConfigPath, DataProtectionScope.LocalMachine);
            return true;
        }

        public static void Delete(string path)
        {
            if (string.IsNullOrEmpty(path)) path = DefaultConfigPath;
            if (File.Exists(path))
            {
                File.Delete(path);
            }
        }

        private static string GetOrEmpty(Dictionary<string, string> map, string key)
        {
            string val;
            if (map.TryGetValue(key, out val) && val != null) return val;
            return "";
        }
    }
}
