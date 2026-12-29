using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace SMBM.LabClient
{
    /// <summary>
    /// Safe, reversible Classroom Policy Enforcer for SMBM Lab Service (Windows 10 & 11).
    /// - Internet block keeps RFC1918 LAN & Admin Server ALWAYS reachable so teacher never loses control.
    /// - USB block toggles USBSTOR only (keyboards, mice, printers stay 100% unaffected).
    /// - Website block edits ONLY a marked block inside Windows hosts file & flushes DNS.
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

        private static readonly HashSet<string> ProtectedExes = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
        {
            "explorer.exe", "csrss.exe", "winlogon.exe", "wininit.exe", "services.exe",
            "lsass.exe", "smss.exe", "svchost.exe", "dwm.exe", "taskmgr.exe",
            "sihost.exe", "conhost.exe", "rundll32.exe",
            "smbm-lab-service.exe", "smbm-lab-tray.exe", "smbm-lab-client.exe",
            "smbm-lab-updater.exe", "smbm-lab-admin-service.exe", "smbm-lab-admin-updater.exe"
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

        public static bool ApplyInternetPolicy(bool blocked, out string error)
        {
            error = null;
            try
            {
                // Always remove any previous managed rule first for idempotency
                RunProcessQuiet("netsh", "advfirewall firewall delete rule name=\"" + FirewallRuleName + "\"", 10000);
                if (!blocked) return true;

                // Block ONLY external public IPv4 ranges; keep loopback & private LANs (10/8, 172.16/12, 192.168/16) ALWAYS open!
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
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\USBSTOR", true))
                {
                    if (key == null)
                    {
                        error = "USBSTOR registry key not found.";
                        return false;
                    }
                    // 4 = Disabled (blocks removable USB storage drives only), 3 = Manual/Enabled
                    key.SetValue("Start", blocked ? 4 : 3, RegistryValueKind.DWord);
                }
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                return false;
            }
        }

        public static bool ApplyWebsitePolicy(string websitesCsv, out string error)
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

                // Trim trailing empty lines before appending fresh managed block
                while (keptLines.Count > 0 && string.IsNullOrEmpty(keptLines[keptLines.Count - 1].Trim()))
                {
                    keptLines.RemoveAt(keptLines.Count - 1);
                }

                List<string> validDomains = new List<string>();
                if (!string.IsNullOrEmpty(websitesCsv))
                {
                    string[] parts = websitesCsv.Split(',');
                    for (int i = 0; i < parts.Length; i++)
                    {
                        string d = parts[i].Trim().ToLowerInvariant();
                        if (d.Length > 0 && DomainRe.IsMatch(d))
                        {
                            validDomains.Add(d);
                        }
                    }
                }

                if (validDomains.Count > 0)
                {
                    keptLines.Add("");
                    keptLines.Add(HostsStartMarker);
                    for (int i = 0; i < validDomains.Count; i++)
                    {
                        string d = validDomains[i];
                        keptLines.Add("0.0.0.0 " + d);
                        keptLines.Add("0.0.0.0 www." + d);
                    }
                    keptLines.Add(HostsEndMarker);
                }

                string newContent = string.Join("\r\n", keptLines.ToArray()) + "\r\n";
                File.WriteAllText(hostsPath, newContent, Encoding.ASCII);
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
                    blockedSet.Add(exe.Substring(0, exe.Length - 4)); // Process.ProcessName omits .exe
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
                catch
                {
                    // Skip exited or protected system process
                }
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

                // Give students a fair 30-second warning to save their work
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
