using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;

namespace SMBM.LabClient
{
    internal sealed class ApiResponse
    {
        public bool Ok;
        public int StatusCode;
        public string Error;
        public Dictionary<string, string> Data;
    }

    internal static class ApiClient
    {
        static ApiClient()
        {
            // Enforce TLS 1.2+ (disable legacy SSLv3 / TLS 1.0 / TLS 1.1)
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            ServicePointManager.Expect100Continue = false;
        }

        public static string NormalizeFingerprint(string fp)
        {
            if (string.IsNullOrEmpty(fp)) return "";
            StringBuilder sb = new StringBuilder();
            for (int i = 0; i < fp.Length; i++)
            {
                char c = fp[i];
                if ((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f') || (c >= 'A' && c <= 'F'))
                {
                    sb.Append(char.ToUpperInvariant(c));
                }
            }
            return sb.ToString();
        }

        public static string ComputeCertSha256(X509Certificate certificate)
        {
            using (SHA256 sha = SHA256.Create())
            {
                byte[] hash = sha.ComputeHash(certificate.GetRawCertData());
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < hash.Length; i++)
                {
                    sb.Append(hash[i].ToString("X2"));
                }
                return sb.ToString();
            }
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null || a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++)
            {
                diff |= a[i] ^ b[i];
            }
            return diff == 0;
        }

        public static ApiResponse SendJson(
            string method,
            string url,
            string jsonBody,
            string bearerToken,
            string pinnedCertSha256)
        {
            ApiResponse result = new ApiResponse();
            result.Data = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            Uri parsedUri;
            if (!Uri.TryCreate(url, UriKind.Absolute, out parsedUri))
            {
                result.Error = "Invalid server URL format.";
                return result;
            }
            if (parsedUri.Scheme != "https" && parsedUri.Scheme != "http")
            {
                result.Error = "Server URL must begin with https://";
                return result;
            }

            string normalizedPin = NormalizeFingerprint(pinnedCertSha256);

            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(parsedUri);
                req.Method = method;
                req.Timeout = 10000;
                req.ReadWriteTimeout = 10000;
                req.Accept = "application/json";
                req.KeepAlive = false;

                // Authenticated TLS certificate check:
                // - If OS CA trusts the cert (and no pin or pin matches): ALLOW
                // - If self-signed LAN cert AND explicit SHA-256 fingerprint pin matches: ALLOW
                // - Otherwise: REJECT (never blindly accept untrusted certificates)
                req.ServerCertificateValidationCallback = delegate(
                    object sender,
                    X509Certificate certificate,
                    X509Chain chain,
                    SslPolicyErrors sslPolicyErrors)
                {
                    if (certificate == null) return false;
                    string actualFp = ComputeCertSha256(certificate);

                    if (!string.IsNullOrEmpty(normalizedPin))
                    {
                        return FixedTimeEquals(actualFp, normalizedPin);
                    }
                    return sslPolicyErrors == SslPolicyErrors.None;
                };

                if (!string.IsNullOrEmpty(bearerToken))
                {
                    req.Headers["Authorization"] = "Bearer " + bearerToken;
                }

                if (!string.IsNullOrEmpty(jsonBody))
                {
                    byte[] bytes = Encoding.UTF8.GetBytes(jsonBody);
                    req.ContentType = "application/json; charset=utf-8";
                    req.ContentLength = bytes.Length;
                    using (Stream stream = req.GetRequestStream())
                    {
                        stream.Write(bytes, 0, bytes.Length);
                    }
                }

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    result.StatusCode = (int)resp.StatusCode;
                    result.Ok = result.StatusCode >= 200 && result.StatusCode < 300;
                    using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        string text = reader.ReadToEnd();
                        result.Data = JsonUtil.ParseFlatObject(text);
                    }
                }
            }
            catch (WebException ex)
            {
                if (ex.Response is HttpWebResponse)
                {
                    HttpWebResponse errResp = (HttpWebResponse)ex.Response;
                    result.StatusCode = (int)errResp.StatusCode;
                    using (StreamReader reader = new StreamReader(errResp.GetResponseStream(), Encoding.UTF8))
                    {
                        string errText = reader.ReadToEnd();
                        result.Data = JsonUtil.ParseFlatObject(errText);
                        string msg;
                        if (result.Data.TryGetValue("error", out msg) && !string.IsNullOrEmpty(msg))
                        {
                            result.Error = msg;
                        }
                        else
                        {
                            result.Error = "Server returned HTTP " + result.StatusCode;
                        }
                    }
                }
                else if (ex.Status == WebExceptionStatus.TrustFailure || ex.Status == WebExceptionStatus.SecureChannelFailure)
                {
                    result.Error = "TLS certificate verification failed. Enter the Server Certificate SHA-256 fingerprint from the Admin Dashboard.";
                }
                else
                {
                    result.Error = "Unable to reach server: " + ex.Message;
                }
            }
            catch (Exception ex)
            {
                result.Error = ex.Message;
            }

            return result;
        }

        public static ApiResponse Enroll(string serverUrl, string computerName, string enrollmentCode, string certPin)
        {
            string url = serverUrl.TrimEnd('/') + "/api/client/enroll";
            string body = JsonUtil.BuildObject(
                "hostname", computerName,
                "ipAddress", DeviceIdentity.GetLanIpv4Address(),
                "windowsVersion", DeviceIdentity.GetWindowsVersionLabel(),
                "clientVersion", DeviceIdentity.ClientVersion,
                "enrollmentCode", enrollmentCode,
                "publicKeyFingerprint", DeviceIdentity.ComputeDeviceFingerprint(computerName));
            return SendJson("POST", url, body, null, certPin);
        }

        public static ApiResponse EnrollBulk(string serverUrl, string computerName, string batchId, string batchToken, string certPin)
        {
            string url = serverUrl.TrimEnd('/') + "/api/client/enroll-bulk";
            string body = JsonUtil.BuildObject(
                "hostname", computerName,
                "ipAddress", DeviceIdentity.GetLanIpv4Address(),
                "windowsVersion", DeviceIdentity.GetWindowsVersionLabel(),
                "clientVersion", DeviceIdentity.ClientVersion,
                "batchId", batchId,
                "batchToken", batchToken,
                "publicKeyFingerprint", DeviceIdentity.ComputeDeviceFingerprint(computerName));
            return SendJson("POST", url, body, null, certPin);
        }

        public static ApiResponse CheckStatus(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/status";
            return SendJson("GET", url, null, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse SendHeartbeat(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/heartbeat";
            string body = JsonUtil.BuildObject(
                "hostname", cfg.ComputerName,
                "ipAddress", DeviceIdentity.GetLanIpv4Address(),
                "windowsVersion", DeviceIdentity.GetWindowsVersionLabel(),
                "clientVersion", DeviceIdentity.ClientVersion);
            return SendJson("POST", url, body, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse Disconnect(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/disconnect";
            return SendJson("POST", url, "{}", cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse ClaimNextJob(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/jobs/claim";
            return SendJson("POST", url, "{}", cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse AckJob(
            ClientConfig cfg,
            string jobId,
            bool success,
            bool dryRun,
            string message,
            string errorCode)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/jobs/" + Uri.EscapeDataString(jobId) + "/ack";
            string body = "{"
                + "\"success\":" + (success ? "true" : "false")
                + ",\"dryRun\":" + (dryRun ? "true" : "false")
                + ",\"message\":" + JsonUtil.Escape(message ?? "")
                + ",\"errorCode\":" + (string.IsNullOrEmpty(errorCode) ? "null" : JsonUtil.Escape(errorCode))
                + "}";
            return SendJson("POST", url, body, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse SendScreenFrame(ClientConfig cfg, string rawJsonPayload)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/screen/frame";
            return SendJson("POST", url, rawJsonPayload, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse GetNextDeployment(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/deployments/next";
            return SendJson("GET", url, null, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse GetNextSharedFile(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/files/next";
            return SendJson("GET", url, null, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse ReportSharedFile(ClientConfig cfg, string packageId, string status, string message)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/files/" + Uri.EscapeDataString(packageId) + "/report";
            string body = "{"
                + "\"status\":" + JsonUtil.Escape(status ?? "failed")
                + ",\"message\":" + JsonUtil.Escape(message ?? "")
                + "}";
            return SendJson("POST", url, body, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse UploadStudentWork(
            ClientConfig cfg,
            string filePath,
            string studentName,
            string classSection,
            string periodLabel,
            string collectRequestId)
        {
            ApiResponse result = new ApiResponse();
            result.Data = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);

            if (!File.Exists(filePath))
            {
                result.Error = "Selected file does not exist.";
                return result;
            }

            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/files/submit";
            string normalizedPin = NormalizeFingerprint(cfg.CertFingerprintSha256);
            string fileName = Path.GetFileName(filePath);

            try
            {
                FileInfo fi = new FileInfo(filePath);
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "POST";
                req.Timeout = 300000;
                req.ReadWriteTimeout = 300000;
                req.AllowWriteStreamBuffering = false;
                req.KeepAlive = false;
                req.ContentType = "application/octet-stream";
                req.ContentLength = fi.Length;
                req.Headers["Authorization"] = "Bearer " + cfg.DeviceToken;
                req.Headers["X-Student-Name"] = Uri.EscapeDataString(studentName ?? "");
                req.Headers["X-Class-Section"] = Uri.EscapeDataString(classSection ?? "");
                req.Headers["X-Period-Label"] = Uri.EscapeDataString(periodLabel ?? "");
                req.Headers["X-File-Name"] = Uri.EscapeDataString(fileName);
                if (!string.IsNullOrEmpty(collectRequestId))
                {
                    req.Headers["X-Collect-Request-Id"] = Uri.EscapeDataString(collectRequestId);
                }

                req.ServerCertificateValidationCallback = delegate(
                    object sender,
                    X509Certificate certificate,
                    X509Chain chain,
                    SslPolicyErrors sslPolicyErrors)
                {
                    if (certificate == null) return false;
                    string actualFp = ComputeCertSha256(certificate);
                    if (!string.IsNullOrEmpty(normalizedPin))
                    {
                        return FixedTimeEquals(actualFp, normalizedPin);
                    }
                    return sslPolicyErrors == SslPolicyErrors.None;
                };

                using (FileStream fs = File.OpenRead(filePath))
                using (Stream outStream = req.GetRequestStream())
                {
                    byte[] buf = new byte[65536];
                    int read;
                    while ((read = fs.Read(buf, 0, buf.Length)) > 0)
                    {
                        outStream.Write(buf, 0, read);
                    }
                }

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                {
                    result.StatusCode = (int)resp.StatusCode;
                    result.Ok = result.StatusCode >= 200 && result.StatusCode < 300;
                    using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                    {
                        result.Data = JsonUtil.ParseFlatObject(reader.ReadToEnd());
                    }
                }
            }
            catch (WebException ex)
            {
                if (ex.Response is HttpWebResponse)
                {
                    HttpWebResponse errResp = (HttpWebResponse)ex.Response;
                    result.StatusCode = (int)errResp.StatusCode;
                    using (StreamReader reader = new StreamReader(errResp.GetResponseStream(), Encoding.UTF8))
                    {
                        result.Data = JsonUtil.ParseFlatObject(reader.ReadToEnd());
                        string msg;
                        result.Error = (result.Data.TryGetValue("error", out msg) && !string.IsNullOrEmpty(msg))
                            ? msg
                            : ("Server returned HTTP " + result.StatusCode);
                    }
                }
                else
                {
                    result.Error = ex.Message;
                }
            }
            catch (Exception ex)
            {
                result.Error = ex.Message;
            }
            return result;
        }

        public static ApiResponse GetClassroomState(ClientConfig cfg)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/classroom/state";
            return SendJson("GET", url, null, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse AckClassroomState(
            ClientConfig cfg,
            int appliedVersion,
            bool lockApplied,
            bool internetApplied,
            bool usbApplied,
            bool appsApplied,
            bool websitesApplied,
            string lastError,
            string commandId,
            bool commandSuccess,
            string commandMessage)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/classroom/ack";
            string body = "{"
                + "\"appliedVersion\":" + appliedVersion
                + ",\"lockApplied\":" + (lockApplied ? "true" : "false")
                + ",\"internetApplied\":" + (internetApplied ? "true" : "false")
                + ",\"usbApplied\":" + (usbApplied ? "true" : "false")
                + ",\"appsApplied\":" + (appsApplied ? "true" : "false")
                + ",\"websitesApplied\":" + (websitesApplied ? "true" : "false")
                + ",\"lastError\":" + (string.IsNullOrEmpty(lastError) ? "null" : JsonUtil.Escape(lastError))
                + (string.IsNullOrEmpty(commandId) ? "" :
                    ",\"commandId\":" + JsonUtil.Escape(commandId)
                    + ",\"commandSuccess\":" + (commandSuccess ? "true" : "false")
                    + ",\"commandMessage\":" + JsonUtil.Escape(commandMessage ?? ""))
                + "}";
            return SendJson("POST", url, body, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static ApiResponse ReportDeployment(
            ClientConfig cfg,
            string packageId,
            string status,
            int progressPercent,
            int? exitCode,
            string message)
        {
            string url = cfg.ServerUrl.TrimEnd('/') + "/api/client/deployments/" + Uri.EscapeDataString(packageId) + "/report";
            string body = "{"
                + "\"status\":" + JsonUtil.Escape(status ?? "failed")
                + ",\"progressPercent\":" + progressPercent
                + ",\"exitCode\":" + (exitCode.HasValue ? exitCode.Value.ToString() : "null")
                + ",\"message\":" + JsonUtil.Escape(message ?? "")
                + "}";
            return SendJson("POST", url, body, cfg.DeviceToken, cfg.CertFingerprintSha256);
        }

        public static bool DownloadPinnedFile(ClientConfig cfg, string downloadPath, string destPath, out string error)
        {
            error = null;
            string url = cfg.ServerUrl.TrimEnd('/') + downloadPath;
            string normalizedPin = NormalizeFingerprint(cfg.CertFingerprintSha256);
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                req.Method = "GET";
                req.Timeout = 120000;
                req.ReadWriteTimeout = 120000;
                req.KeepAlive = false;
                req.Headers["Authorization"] = "Bearer " + cfg.DeviceToken;
                req.ServerCertificateValidationCallback = delegate(
                    object sender,
                    X509Certificate certificate,
                    X509Chain chain,
                    SslPolicyErrors sslPolicyErrors)
                {
                    if (certificate == null) return false;
                    string actualFp = ComputeCertSha256(certificate);
                    if (!string.IsNullOrEmpty(normalizedPin))
                    {
                        return FixedTimeEquals(actualFp, normalizedPin);
                    }
                    return sslPolicyErrors == SslPolicyErrors.None;
                };

                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (Stream input = resp.GetResponseStream())
                using (FileStream output = File.Create(destPath))
                {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        output.Write(buffer, 0, read);
                    }
                }
                return true;
            }
            catch (Exception ex)
            {
                error = ex.Message;
                try { if (File.Exists(destPath)) File.Delete(destPath); } catch { }
                return false;
            }
        }
    }
}
