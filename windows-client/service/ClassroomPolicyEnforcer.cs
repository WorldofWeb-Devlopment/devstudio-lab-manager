using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Net.NetworkInformation;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace SMBM.LabClient
{
    /// <summary>
    /// Hardened, reversible Classroom Policy Enforcer for SMBM Lab Service (Windows 10 & 11).
    /// - Internet block keeps RFC1918 LAN & Admin Server ALWAYS reachable.
    /// - USB block combines USBSTOR Start=4 + RemovableStorageDevices Deny_All=1 (blocks immediately; keyboards/mice unaffected).
    /// - Website block adds IPv4 (0.0.0.0) + IPv6 (::) + companion domains (YouTube/Instagram/etc.) + disables browser DoH bypass.
    /// - 18+ Safe Content Filter sets Cloudflare for Families DNS (1.1.1.3 / 1.0.0.3) + forces Google/Bing/YouTube SafeSearch.
    /// - App block terminates matching non-critical user executables (defense-in-depth protected list).
    /// - Power commands give students a 30-second warning to save their work.
    /// </summary>
    internal static class ClassroomPolicyEnforcer
    {
        private const string FirewallRuleName = "SMBM Lab Internet Block";
        private const string HostsStartMarker = "# >>> SMBM-LAB-MANAGER-START >>>";
        private const string HostsEndMarker = "# <<< SMBM-LAB-MANAGER-END <<<";
        private static readonly Regex ExeNameRe = new Regex(@"^[a-z0-9][a-z0-9._-]{0,60}\.exe$", RegexOptions.IgnoreCase);
        private static readonly Regex DomainRe = new Regex(@"^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$", RegexOptions.IgnoreCase);

        private const string ChromePolicyPath = @"SOFTWARE\Policies\Google\Chrome";
        private const string EdgePolicyPath = @"SOFTWARE\Policies\Microsoft\Edge";
        private const string RemovableRootPath = @"SOFTWARE\Policies\Microsoft\Windows\RemovableStorageDevices";
        private const string RemovableDisksGuid = @"{53f5630d-b6bf-11d0-94f2-00a0c91efb8b}";

        private static readonly HashSet<string> ProtectedExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "explorer.exe", "csrss.exe", "winlogon.exe", "wininit.exe", "services.exe",
            "lsass.exe", "smss.exe", "svchost.exe", "dwm.exe", "taskmgr.exe",
            "sihost.exe", "conhost.exe", "rundll32.exe",
            "smbm-lab-service.exe", "smbm-lab-tray.exe", "smbm-lab-client.exe",
            "smbm-lab-updater.exe", "smbm-lab-admin-service.exe", "smbm-lab-admin-updater.exe"
        };

        private static readonly Dictionary<string, string[]> CompanionDomains = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase)
        {
            { "youtube.com", new string[] { "m.youtube.com", "youtu.be", "googlevideo.com", "youtube-nocookie.com", "music.youtube.com", "ytimg.com", "i.ytimg.com" } },
            { "instagram.com", new string[] { "i.instagram.com", "graph.instagram.com", "cdninstagram.com", "static.cdninstagram.com", "threads.net" } },
            { "facebook.com", new string[] { "m.facebook.com", "fb.com", "fb.watch", "messenger.com", "fbcdn.net", "static.xx.fbcdn.net" } },
            { "tiktok.com", new string[] { "m.tiktok.com", "vt.tiktok.com", "vm.tiktok.com", "tiktokcdn.com", "musical.ly" } },
            { "snapchat.com", new string[] { "web.snapchat.com", "app.snapchat.com", "accounts.snapchat.com" } },
            { "x.com", new string[] { "twitter.com", "mobile.twitter.com", "t.co", "twimg.com", "abs.twimg.com" } },
            { "twitter.com", new string[] { "x.com", "mobile.twitter.com", "t.co", "twimg.com", "abs.twimg.com" } },
            { "reddit.com", new string[] { "old.reddit.com", "new.reddit.com", "redd.it", "i.redd.it", "v.redd.it" } },
            { "whatsapp.com", new string[] { "web.whatsapp.com" } },
            { "telegram.org", new string[] { "web.telegram.org", "t.me" } },
            { "pinterest.com", new string[] { "in.pinterest.com", "pin.it", "i.pinimg.com" } }
        };

        private static int RunProcessQuiet(string fileName, string args, int timeoutMs)
        {
            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = fileName;
            psi.Arguments = args;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            using (Process p = Process.Start(psi))
            {
                if (!p.WaitForExit(timeoutMs))
                {
                    try { p.Kill(); } catch { }
                    return -1;
                }
                return p.ExitCode;
            }
        }

        private static void SetBrowserPolicyValue(string keyPath, string valueName, object value, RegistryValueKind kind, bool remove)
        {
            if (remove)
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(keyPath, true))
                {
                    if (key != null) key.DeleteValue(valueName, false);
                }
            }
            else
            {
                using (RegistryKey key = Registry.LocalMachine.CreateSubKey(keyPath))
                {
                    if (key != null) key.SetValue(valueName, value, kind);
                }
            }
        }

        private static void UpdateBrowserDnsBypassPolicy(bool disableDoh)
        {
            SetBrowserPolicyValue(ChromePolicyPath, "DnsOverHttpsMode", "off", RegistryValueKind.String, !disableDoh);
            SetBrowserPolicyValue(EdgePolicyPath, "DnsOverHttpsMode", "off", RegistryValueKind.String, !disableDoh);
        }

        public static bool ApplyInternetPolicy(bool blocked, out string error)
        {
            error = null;
            try
            {
                RunProcessQuiet("netsh", "advfirewall firewall delete rule name=\"" + FirewallRuleName + "\"", 10000);
                if (!blocked) return true;

                // Block external public IPv4 ranges; keep loopback & private LANs (10/8, 172.16/12, 192.168/16) open!
                string publicRanges = "0.0.0.0-9.255.255.255,11.0.0.0-126.255.255.255,128.0.0.0-169.253.255.255,169.255.0.0-172.15.255.255,172.32.0.0-192.167.255.255,192.169.0.0-223.255.255.255";
                string args = "advfirewall firewall add rule name=\"" + FirewallRuleName + "\" dir=out action=block protocol=any remoteip=" + publicRanges + " enable=yes";
                int code = RunProcessQuiet("netsh", args, 10000);
                if (code != 0)
                {
                    error = "Firewall rule exit code " + code;
                    return false;
                }
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static bool ApplyUsbPolicy(bool blocked, out string error)
        {
            error = null;
            try
            {
                // 1. Toggle USBSTOR driver Start value (blocks future USB storage mounts; never touches HID keyboards/mice)
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\USBSTOR", true))
                {
                    if (key != null) key.SetValue("Start", blocked ? 4 : 3, RegistryValueKind.DWord);
                }

                // 2. Apply official Windows Removable Storage policy (blocks EVEN already-connected drives immediately!)
                string diskPolicyPath = RemovableRootPath + "\\" + RemovableDisksGuid;
                if (blocked)
                {
                    using (RegistryKey root = Registry.LocalMachine.CreateSubKey(RemovableRootPath))
                    {
                        if (root != null) root.SetValue("Deny_All", 1, RegistryValueKind.DWord);
                    }
                    using (RegistryKey disk = Registry.LocalMachine.CreateSubKey(diskPolicyPath))
                    {
                        if (disk != null)
                        {
                            disk.SetValue("Deny_All", 1, RegistryValueKind.DWord);
                            disk.SetValue("Deny_Read", 1, RegistryValueKind.DWord);
                            disk.SetValue("Deny_Write", 1, RegistryValueKind.DWord);
                        }
                    }
                    RunProcessQuiet("net", "stop USBSTOR", 8000);
                }
                else
                {
                    using (RegistryKey disk = Registry.LocalMachine.OpenSubKey(diskPolicyPath, true))
                    {
                        if (disk != null)
                        {
                            disk.DeleteValue("Deny_All", false);
                            disk.DeleteValue("Deny_Read", false);
                            disk.DeleteValue("Deny_Write", false);
                        }
                    }
                    using (RegistryKey root = Registry.LocalMachine.OpenSubKey(RemovableRootPath, true))
                    {
                        if (root != null) root.DeleteValue("Deny_All", false);
                    }
                }

                // Refresh local Group Policy immediately so RemovableStorageDevices takes effect right away
                RunProcessQuiet("gpupdate", "/target:computer /force", 15000);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static bool ApplyWebsitePolicy(string websitesCsv, bool safeFilterEnabled, out string error)
        {
            error = null;
            try
            {
                string hostsPath = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.System),
                    @"drivers\etc\hosts");

                string existing = File.Exists(hostsPath) ? File.ReadAllText(hostsPath, Encoding.ASCII) : "";
                List<string> keptLines = new List<string>();
                bool insideBlock = false;
                string[] lines = existing.Split(new string[] { "\r\n", "\n" }, StringSplitOptions.None);
                for (int i = 0; i < lines.Length; i++)
                {
                    string trimmed = lines[i].Trim();
                    if (trimmed == HostsStartMarker) { insideBlock = true; continue; }
                    if (trimmed == HostsEndMarker) { insideBlock = false; continue; }
                    if (!insideBlock) keptLines.Add(lines[i]);
                }

                while (keptLines.Count > 0 && string.IsNullOrEmpty(keptLines[keptLines.Count - 1].Trim()))
                {
                    keptLines.RemoveAt(keptLines.Count - 1);
                }

                HashSet<string> expanded = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                List<string> orderedDomains = new List<string>();
                if (!string.IsNullOrEmpty(websitesCsv))
                {
                    string[] parts = websitesCsv.Split(',');
                    for (int i = 0; i < parts.Length; i++)
                    {
                        string d = parts[i].Trim().ToLowerInvariant();
                        if (d.Length > 0 && DomainRe.IsMatch(d))
                        {
                            if (expanded.Add(d)) orderedDomains.Add(d);
                            string[] comps;
                            if (CompanionDomains.TryGetValue(d, out comps))
                            {
                                for (int j = 0; j < comps.Length; j++)
                                {
                                    if (expanded.Add(comps[j])) orderedDomains.Add(comps[j]);
                                }
                            }
                        }
                    }
                }

                if (orderedDomains.Count > 0)
                {
                    keptLines.Add("");
                    keptLines.Add(HostsStartMarker);
                    for (int i = 0; i < orderedDomains.Count; i++)
                    {
                        string d = orderedDomains[i];
                        keptLines.Add("0.0.0.0 " + d);
                        keptLines.Add(":: " + d);
                        if (!d.StartsWith("www.") && d.IndexOf('.') == d.LastIndexOf('.'))
                        {
                            keptLines.Add("0.0.0.0 www." + d);
                            keptLines.Add(":: www." + d);
                        }
                    }
                    keptLines.Add(HostsEndMarker);
                }

                string newContent = string.Join("\r\n", keptLines.ToArray()) + "\r\n";
                File.WriteAllText(hostsPath, newContent, Encoding.ASCII);

                // Disable Chrome & Edge DNS-over-HTTPS bypass whenever ANY website is blocked or Safe Filter is active!
                UpdateBrowserDnsBypassPolicy(orderedDomains.Count > 0 || safeFilterEnabled);

                RunProcessQuiet("ipconfig", "/flushdns", 8000);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        private const string ActiveDesktopPolicyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\ActiveDesktop";
        private const string SystemPolicyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System";
        private const string ExplorerPolicyPath = @"SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\Explorer";

        public static string ResolvePublicWallpaperPath()
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            if (!string.IsNullOrEmpty(baseDir))
            {
                return Path.Combine(baseDir, "school-wallpaper.jpg");
            }
            return @"C:\Users\Public\Pictures\SMBM-Lab\school-wallpaper.jpg";
        }

        public static string ComputeFileSha256(string filePath)
        {
            try
            {
                if (string.IsNullOrEmpty(filePath) || !File.Exists(filePath)) return "";
                using (FileStream fs = File.OpenRead(filePath))
                using (SHA256 sha = SHA256.Create())
                {
                    byte[] hash = sha.ComputeHash(fs);
                    StringBuilder sb = new StringBuilder(hash.Length * 2);
                    for (int i = 0; i < hash.Length; i++) sb.Append(hash[i].ToString("X2"));
                    return sb.ToString();
                }
            }
            catch
            {
                return "";
            }
        }

        private static void SetPolicyDword(RegistryKey root, string subKeyPath, string name, int value, bool remove)
        {
            try
            {
                if (remove)
                {
                    using (RegistryKey key = root.OpenSubKey(subKeyPath, true))
                    {
                        if (key != null) key.DeleteValue(name, false);
                    }
                    return;
                }
                using (RegistryKey key = root.CreateSubKey(subKeyPath))
                {
                    if (key != null) key.SetValue(name, value, RegistryValueKind.DWord);
                }
            }
            catch { }
        }

        private static void SetPolicyString(RegistryKey root, string subKeyPath, string name, string value, bool remove)
        {
            try
            {
                if (remove)
                {
                    using (RegistryKey key = root.OpenSubKey(subKeyPath, true))
                    {
                        if (key != null) key.DeleteValue(name, false);
                    }
                    return;
                }
                using (RegistryKey key = root.CreateSubKey(subKeyPath))
                {
                    if (key != null) key.SetValue(name, value, RegistryValueKind.String);
                }
            }
            catch { }
        }

        public static bool ApplyWallpaperPolicy(bool locked, string wallpaperPath, out string error)
        {
            error = null;
            try
            {
                bool hasImage = locked && !string.IsNullOrEmpty(wallpaperPath) && File.Exists(wallpaperPath);

                // 1. Machine-wide Group Policy (applies to ALL students including newly created accounts)
                SetPolicyDword(Registry.LocalMachine, ActiveDesktopPolicyPath, "NoChangingWallPaper", 1, !locked);
                SetPolicyDword(Registry.LocalMachine, SystemPolicyPath, "NoDispBackgroundPage", 1, !locked);
                SetPolicyDword(Registry.LocalMachine, ExplorerPolicyPath, "NoThemesTab", 1, !locked);
                if (hasImage)
                {
                    SetPolicyString(Registry.LocalMachine, SystemPolicyPath, "Wallpaper", wallpaperPath, false);
                    SetPolicyString(Registry.LocalMachine, SystemPolicyPath, "WallpaperStyle", "10", false);
                }
                else if (!locked)
                {
                    SetPolicyString(Registry.LocalMachine, SystemPolicyPath, "Wallpaper", "", true);
                    SetPolicyString(Registry.LocalMachine, SystemPolicyPath, "WallpaperStyle", "", true);
                }

                // 2. Also apply directly to every loaded student user hive (HKU\S-1-5-21-*) for immediate enforcement
                try
                {
                    string[] subKeys = Registry.Users.GetSubKeyNames();
                    for (int i = 0; i < subKeys.Length; i++)
                    {
                        string sid = subKeys[i];
                        if (!sid.StartsWith("S-1-5-21-", StringComparison.OrdinalIgnoreCase)) continue;
                        if (sid.EndsWith("_Classes", StringComparison.OrdinalIgnoreCase)) continue;
                        using (RegistryKey userHive = Registry.Users.OpenSubKey(sid, true))
                        {
                            if (userHive == null) continue;
                            SetPolicyDword(userHive, ActiveDesktopPolicyPath, "NoChangingWallPaper", 1, !locked);
                            SetPolicyDword(userHive, SystemPolicyPath, "NoDispBackgroundPage", 1, !locked);
                            SetPolicyDword(userHive, ExplorerPolicyPath, "NoThemesTab", 1, !locked);
                            if (hasImage)
                            {
                                SetPolicyString(userHive, SystemPolicyPath, "Wallpaper", wallpaperPath, false);
                                SetPolicyString(userHive, SystemPolicyPath, "WallpaperStyle", "10", false);
                                SetPolicyString(userHive, @"Control Panel\Desktop", "Wallpaper", wallpaperPath, false);
                                SetPolicyString(userHive, @"Control Panel\Desktop", "WallpaperStyle", "10", false);
                                SetPolicyString(userHive, @"Control Panel\Desktop", "TileWallpaper", "0", false);
                            }
                            else if (!locked)
                            {
                                SetPolicyString(userHive, SystemPolicyPath, "Wallpaper", "", true);
                                SetPolicyString(userHive, SystemPolicyPath, "WallpaperStyle", "", true);
                            }
                        }
                    }
                }
                catch { }

                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static bool ApplySafeContentFilter(bool enabled, bool hasBlockedWebsites, out string error)
        {
            error = null;
            try
            {
                // 1. Official Chrome & Edge SafeSearch + YouTube Restricted Mode policies (prevents nudity search results!)
                SetBrowserPolicyValue(ChromePolicyPath, "ForceGoogleSafeSearch", 1, RegistryValueKind.DWord, !enabled);
                SetBrowserPolicyValue(ChromePolicyPath, "ForceBingSafeSearch", 2, RegistryValueKind.DWord, !enabled);
                SetBrowserPolicyValue(ChromePolicyPath, "ForceYouTubeRestrict", 2, RegistryValueKind.DWord, !enabled);
                SetBrowserPolicyValue(EdgePolicyPath, "ForceGoogleSafeSearch", 1, RegistryValueKind.DWord, !enabled);
                SetBrowserPolicyValue(EdgePolicyPath, "ForceBingSafeSearch", 2, RegistryValueKind.DWord, !enabled);
                SetBrowserPolicyValue(EdgePolicyPath, "ForceYouTubeRestrict", 2, RegistryValueKind.DWord, !enabled);
                UpdateBrowserDnsBypassPolicy(enabled || hasBlockedWebsites);

                // 2. Apply Cloudflare for Families DNS (1.1.1.3 / 1.0.0.3) on active LAN/Wi-Fi adapters (blocks millions of 18+ sites!)
                NetworkInterface[] interfaces = NetworkInterface.GetAllNetworkInterfaces();
                for (int i = 0; i < interfaces.Length; i++)
                {
                    NetworkInterface ni = interfaces[i];
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback || ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;
                    string safeName = ni.Name.Replace("\"", "");

                    if (enabled)
                    {
                        RunProcessQuiet("netsh", "interface ipv4 set dnsservers name=\"" + safeName + "\" static 1.1.1.3 primary validate=no", 8000);
                        RunProcessQuiet("netsh", "interface ipv4 add dnsservers name=\"" + safeName + "\" 1.0.0.3 index=2 validate=no", 8000);
                        RunProcessQuiet("netsh", "interface ipv6 set dnsservers name=\"" + safeName + "\" static 2606:4700:4700::1113 primary validate=no", 8000);
                        RunProcessQuiet("netsh", "interface ipv6 add dnsservers name=\"" + safeName + "\" 2606:4700:4700::1003 index=2 validate=no", 8000);
                    }
                    else
                    {
                        RunProcessQuiet("netsh", "interface ipv4 set dnsservers name=\"" + safeName + "\" source=dhcp", 8000);
                        RunProcessQuiet("netsh", "interface ipv6 set dnsservers name=\"" + safeName + "\" source=dhcp", 8000);
                    }
                }

                RunProcessQuiet("ipconfig", "/flushdns", 8000);
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static int EnforceBlockedApps(string appsCsv)
        {
            if (string.IsNullOrEmpty(appsCsv)) return 0;
            HashSet<string> blockedSet = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            string[] parts = appsCsv.Split(',');
            for (int i = 0; i < parts.Length; i++)
            {
                string exe = parts[i].Trim().ToLowerInvariant();
                if (exe.Length > 0 && ExeNameRe.IsMatch(exe) && !ProtectedExes.Contains(exe))
                {
                    blockedSet.Add(exe.Substring(0, exe.Length - 4));
                }
            }
            if (blockedSet.Count == 0) return 0;

            int killed = 0;
            Process[] procs = Process.GetProcesses();
            for (int i = 0; i < procs.Length; i++)
            {
                try
                {
                    if (blockedSet.Contains(procs[i].ProcessName))
                    {
                        procs[i].Kill();
                        killed++;
                    }
                }
                catch { }
                finally
                {
                    try { procs[i].Dispose(); } catch { }
                }
            }
            return killed;
        }

        public static bool ExecutePowerCommand(string action, string reason, out string message)
        {
            try
            {
                string flag = action == "shutdown" ? "/s" : action == "restart" ? "/r" : null;
                if (flag == null)
                {
                    message = "Unknown power action.";
                    return false;
                }
                string cleanReason = string.IsNullOrEmpty(reason) ? "Classroom action by SMBM Lab Manager." : reason;
                cleanReason = cleanReason.Replace("\"", "'");
                if (cleanReason.Length > 120) cleanReason = cleanReason.Substring(0, 120);

                int code = RunProcessQuiet("shutdown.exe", flag + " /t 30 /c \"SMBM Lab Manager: " + cleanReason + "\"", 8000);
                if (code == 0 || code == 1190)
                {
                    message = action + " scheduled (30s warning shown to student).";
                    return true;
                }
                message = "shutdown.exe exited with code " + code;
                return false;
            }
            catch (Exception ex)
            {
                message = ex.Message;
                return false;
            }
        }
    }
}
