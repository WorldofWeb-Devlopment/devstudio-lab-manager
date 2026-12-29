using System;
using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32;

namespace SMBM.LabClient
{
    internal static class DeviceIdentity
    {
        public const string ClientVersion = "1.3.0";

        public static string GetComputerName()
        {
            return Environment.MachineName;
        }

        public static string GetLanIpv4Address()
        {
            try
            {
                NetworkInterface[] interfaces = NetworkInterface.GetAllNetworkInterfaces();
                for (int i = 0; i < interfaces.Length; i++)
                {
                    NetworkInterface ni = interfaces[i];
                    if (ni.OperationalStatus != OperationalStatus.Up) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                    if (ni.NetworkInterfaceType == NetworkInterfaceType.Tunnel) continue;

                    IPInterfaceProperties props = ni.GetIPProperties();
                    for (int j = 0; j < props.UnicastAddresses.Count; j++)
                    {
                        UnicastIPAddressInformation uni = props.UnicastAddresses[j];
                        if (uni.Address.AddressFamily == AddressFamily.InterNetwork && !IPAddress.IsLoopback(uni.Address))
                        {
                            string ip = uni.Address.ToString();
                            if (!ip.StartsWith("169.254."))
                            {
                                return ip;
                            }
                        }
                    }
                }
            }
            catch
            {
                // Fallback below
            }
            return "127.0.0.1";
        }

        public static string GetWindowsVersionLabel()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion"))
                {
                    if (key != null)
                    {
                        string product = Convert.ToString(key.GetValue("ProductName", "Windows"));
                        string display = Convert.ToString(key.GetValue("DisplayVersion", ""));
                        string build = Convert.ToString(key.GetValue("CurrentBuildNumber", ""));
                        int buildNum = 0;
                        int.TryParse(build, out buildNum);
                        if (buildNum >= 22000 && product.Contains("Windows 10"))
                        {
                            product = product.Replace("Windows 10", "Windows 11");
                        }
                        if (!string.IsNullOrEmpty(display) && !string.IsNullOrEmpty(build))
                        {
                            return product + " " + display + " (Build " + build + ")";
                        }
                        if (!string.IsNullOrEmpty(build))
                        {
                            return product + " (Build " + build + ")";
                        }
                        return product;
                    }
                }
            }
            catch
            {
                // Ignore registry read error and fall back to OSVersion
            }
            return Environment.OSVersion.VersionString;
        }

        public static string GetMachineGuid()
        {
            try
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Cryptography"))
                {
                    if (key != null)
                    {
                        string guid = Convert.ToString(key.GetValue("MachineGuid", ""));
                        if (!string.IsNullOrEmpty(guid)) return guid;
                    }
                }
            }
            catch
            {
                // Fallback below
            }
            return Guid.NewGuid().ToString();
        }

        public static string ComputeDeviceFingerprint(string computerName)
        {
            // Combines MachineGuid + computer name + random per-enrollment nonce so even cloned lab images get unique identities.
            string seed = computerName + "|" + GetMachineGuid() + "|" + Guid.NewGuid().ToString("N");
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(Encoding.UTF8.GetBytes(seed));
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < 8; i++)
                {
                    if (i > 0 && i % 2 == 0) sb.Append(':');
                    sb.Append(hash[i].ToString("X2"));
                }
                return sb.ToString();
            }
        }
    }
}
