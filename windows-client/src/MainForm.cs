using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;

namespace SMBM.LabClient
{
    internal sealed class MainForm : Form
    {
        private TextBox txtServer;
        private TextBox txtComputerName;
        private TextBox txtEnrollmentCode;
        private TextBox txtCertPin;
        private Button btnConnect;
        private Button btnDisconnect;
        private Button btnReset;
        private Label lblStatusBadge;
        private Label lblStatusDetail;
        private Label lblTelemetryIp;
        private Label lblTelemetryWin;
        private Label lblTelemetryOnline;
        private Label lblTelemetryLast;
        private Panel pnlTelemetry;
        private System.Windows.Forms.Timer pollTimer;

        private ClientConfig currentConfig;
        private bool isBusy;
        private bool allowCloseDisconnect = true;

        public MainForm()
        {
            BuildUi();
            LoadExistingConfig();
        }

        private void BuildUi()
        {
            Text = "SMBM LAB MANAGER — Lab Client";
            ClientSize = new Size(520, 620);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(245, 245, 247);
            Font = new Font("Segoe UI", 9.5f, FontStyle.Regular);

            // Header
            Panel header = new Panel();
            header.BackColor = Color.White;
            header.Location = new Point(0, 0);
            header.Size = new Size(520, 74);
            Controls.Add(header);

            Label badgeLogo = new Label();
            badgeLogo.Text = "SL";
            badgeLogo.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            badgeLogo.ForeColor = Color.White;
            badgeLogo.BackColor = Color.FromArgb(0, 113, 227);
            badgeLogo.TextAlign = ContentAlignment.MiddleCenter;
            badgeLogo.Location = new Point(24, 18);
            badgeLogo.Size = new Size(38, 38);
            header.Controls.Add(badgeLogo);

            Label title = new Label();
            title.Text = "SMBM LAB MANAGER";
            title.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(29, 29, 31);
            title.Location = new Point(74, 16);
            title.AutoSize = true;
            header.Controls.Add(title);

            Label subtitle = new Label();
            subtitle.Text = "Authorized Windows Client Enrollment (No remote control)";
            subtitle.Font = new Font("Segoe UI", 8.5f, FontStyle.Regular);
            subtitle.ForeColor = Color.FromArgb(110, 110, 115);
            subtitle.Location = new Point(74, 39);
            subtitle.AutoSize = true;
            header.Controls.Add(subtitle);

            Panel divider = new Panel();
            divider.BackColor = Color.FromArgb(228, 228, 232);
            divider.Location = new Point(0, 73);
            divider.Size = new Size(520, 1);
            header.Controls.Add(divider);

            // Main Card
            Panel card = new Panel();
            card.BackColor = Color.White;
            card.Location = new Point(24, 92);
            card.Size = new Size(472, 326);
            card.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(card);

            int y = 18;
            AddFieldLabel(card, "Server Address (HTTPS)", 20, y);
            y += 20;
            txtServer = AddTextBox(card, 20, y, 430, "https://192.168.0.10:8443");
            y += 38;

            AddFieldLabel(card, "Computer Name", 20, y);
            y += 20;
            txtComputerName = AddTextBox(card, 20, y, 430, DeviceIdentity.GetComputerName());
            y += 38;

            AddFieldLabel(card, "One-time Enrollment Code", 20, y);
            y += 20;
            txtEnrollmentCode = AddTextBox(card, 20, y, 430, "");
            txtEnrollmentCode.CharacterCasing = CharacterCasing.Upper;
            y += 38;

            AddFieldLabel(card, "Server Certificate SHA-256 Pin (for LAN HTTPS cert)", 20, y);
            y += 20;
            txtCertPin = AddTextBox(card, 20, y, 430, "");
            txtCertPin.Font = new Font("Consolas", 8.5f);
            y += 42;

            btnConnect = new Button();
            btnConnect.Text = "Connect";
            btnConnect.BackColor = Color.FromArgb(0, 113, 227);
            btnConnect.ForeColor = Color.White;
            btnConnect.FlatStyle = FlatStyle.Flat;
            btnConnect.FlatAppearance.BorderSize = 0;
            btnConnect.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            btnConnect.Location = new Point(20, y);
            btnConnect.Size = new Size(160, 38);
            btnConnect.Cursor = Cursors.Hand;
            btnConnect.Click += OnConnectClick;
            card.Controls.Add(btnConnect);

            btnDisconnect = new Button();
            btnDisconnect.Text = "Disconnect";
            btnDisconnect.BackColor = Color.FromArgb(242, 242, 247);
            btnDisconnect.ForeColor = Color.FromArgb(29, 29, 31);
            btnDisconnect.FlatStyle = FlatStyle.Flat;
            btnDisconnect.FlatAppearance.BorderColor = Color.FromArgb(210, 210, 215);
            btnDisconnect.Location = new Point(190, y);
            btnDisconnect.Size = new Size(125, 38);
            btnDisconnect.Enabled = false;
            btnDisconnect.Cursor = Cursors.Hand;
            btnDisconnect.Click += OnDisconnectClick;
            card.Controls.Add(btnDisconnect);

            btnReset = new Button();
            btnReset.Text = "Clear Enrollment";
            btnReset.BackColor = Color.White;
            btnReset.ForeColor = Color.FromArgb(220, 38, 38);
            btnReset.FlatStyle = FlatStyle.Flat;
            btnReset.FlatAppearance.BorderColor = Color.FromArgb(239, 68, 68);
            btnReset.Location = new Point(325, y);
            btnReset.Size = new Size(125, 38);
            btnReset.Cursor = Cursors.Hand;
            btnReset.Click += OnResetClick;
            card.Controls.Add(btnReset);

            // Status & Telemetry Card
            pnlTelemetry = new Panel();
            pnlTelemetry.BackColor = Color.White;
            pnlTelemetry.Location = new Point(24, 434);
            pnlTelemetry.Size = new Size(472, 162);
            pnlTelemetry.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(pnlTelemetry);

            Label lblStatusTitle = new Label();
            lblStatusTitle.Text = "Connection Status";
            lblStatusTitle.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
            lblStatusTitle.ForeColor = Color.FromArgb(110, 110, 115);
            lblStatusTitle.Location = new Point(20, 14);
            lblStatusTitle.AutoSize = true;
            pnlTelemetry.Controls.Add(lblStatusTitle);

            lblStatusBadge = new Label();
            lblStatusBadge.Text = "Disconnected";
            lblStatusBadge.Font = new Font("Segoe UI", 9.5f, FontStyle.Bold);
            lblStatusBadge.ForeColor = Color.FromArgb(110, 110, 115);
            lblStatusBadge.Location = new Point(20, 34);
            lblStatusBadge.Size = new Size(430, 22);
            pnlTelemetry.Controls.Add(lblStatusBadge);

            lblStatusDetail = new Label();
            lblStatusDetail.Text = "Enter the LAN server address and a unique single-use enrollment code.";
            lblStatusDetail.Font = new Font("Segoe UI", 8.5f);
            lblStatusDetail.ForeColor = Color.FromArgb(110, 110, 115);
            lblStatusDetail.Location = new Point(20, 56);
            lblStatusDetail.Size = new Size(430, 30);
            pnlTelemetry.Controls.Add(lblStatusDetail);

            Panel line2 = new Panel();
            line2.BackColor = Color.FromArgb(236, 236, 240);
            line2.Location = new Point(20, 90);
            line2.Size = new Size(430, 1);
            pnlTelemetry.Controls.Add(line2);

            lblTelemetryIp = AddTelemetryLabel(pnlTelemetry, "IP Address: " + DeviceIdentity.GetLanIpv4Address(), 20, 100);
            lblTelemetryOnline = AddTelemetryLabel(pnlTelemetry, "Status: Offline", 250, 100);
            lblTelemetryWin = AddTelemetryLabel(pnlTelemetry, "OS: " + DeviceIdentity.GetWindowsVersionLabel(), 20, 126);
            lblTelemetryLast = AddTelemetryLabel(pnlTelemetry, "Last Connected: —", 250, 126);

            pollTimer = new System.Windows.Forms.Timer();
            pollTimer.Interval = 5000;
            pollTimer.Tick += OnPollTimerTick;

            FormClosing += OnMainFormClosing;
        }

        private void AddFieldLabel(Control parent, string text, int x, int y)
        {
            Label lbl = new Label();
            lbl.Text = text;
            lbl.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold);
            lbl.ForeColor = Color.FromArgb(72, 72, 76);
            lbl.Location = new Point(x, y);
            lbl.AutoSize = true;
            parent.Controls.Add(lbl);
        }

        private TextBox AddTextBox(Control parent, int x, int y, int width, string defaultValue)
        {
            TextBox tb = new TextBox();
            tb.Location = new Point(x, y);
            tb.Size = new Size(width, 26);
            tb.Text = defaultValue;
            tb.BorderStyle = BorderStyle.FixedSingle;
            parent.Controls.Add(tb);
            return tb;
        }

        private Label AddTelemetryLabel(Control parent, string text, int x, int y)
        {
            Label lbl = new Label();
            lbl.Text = text;
            lbl.Font = new Font("Segoe UI", 8.25f);
            lbl.ForeColor = Color.FromArgb(60, 60, 67);
            lbl.Location = new Point(x, y);
            lbl.Size = new Size(218, 20);
            parent.Controls.Add(lbl);
            return lbl;
        }

        private void LoadExistingConfig()
        {
            try
            {
                ClientConfig cfg = ConfigStore.Load(null);
                if (cfg != null && !string.IsNullOrEmpty(cfg.DeviceToken))
                {
                    currentConfig = cfg;
                    txtServer.Text = cfg.ServerUrl;
                    txtComputerName.Text = cfg.ComputerName;
                    txtCertPin.Text = cfg.CertFingerprintSha256;
                    txtEnrollmentCode.Enabled = false;
                    btnConnect.Enabled = false;
                    btnDisconnect.Enabled = true;
                    SetStatus("Checking enrollment status...", "Reconnecting securely to " + cfg.ServerUrl, Color.FromArgb(217, 119, 6));
                    pollTimer.Start();
                    TriggerPollAsync();
                }
            }
            catch
            {
                // Ignore corrupt local config and let user re-enroll cleanly
            }
        }

        private void SetStatus(string badge, string detail, Color color)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { SetStatus(badge, detail, color); }));
                return;
            }
            lblStatusBadge.Text = badge;
            lblStatusBadge.ForeColor = color;
            lblStatusDetail.Text = detail;
        }

        private void UpdateTelemetry(string ip, string win, bool online, string lastConnected)
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(delegate { UpdateTelemetry(ip, win, online, lastConnected); }));
                return;
            }
            lblTelemetryIp.Text = "IP Address: " + ip;
            lblTelemetryWin.Text = "OS: " + win;
            lblTelemetryOnline.Text = "Status: " + (online ? "Online" : "Offline");
            lblTelemetryOnline.ForeColor = online ? Color.FromArgb(22, 163, 74) : Color.FromArgb(110, 110, 115);
            lblTelemetryLast.Text = "Last Connected: " + lastConnected;
        }

        private void OnConnectClick(object sender, EventArgs e)
        {
            if (isBusy) return;
            string serverUrl = txtServer.Text.Trim();
            string computerName = txtComputerName.Text.Trim();
            string code = txtEnrollmentCode.Text.Trim().ToUpper();
            string certPin = txtCertPin.Text.Trim();

            if (string.IsNullOrEmpty(serverUrl) || !serverUrl.StartsWith("http"))
            {
                SetStatus("Invalid Server Address", "Enter the HTTPS server address shown in Admin Dashboard.", Color.FromArgb(220, 38, 38));
                return;
            }
            if (string.IsNullOrEmpty(computerName))
            {
                SetStatus("Missing Computer Name", "Enter a valid workstation name.", Color.FromArgb(220, 38, 38));
                return;
            }
            if (string.IsNullOrEmpty(code))
            {
                SetStatus("Missing Enrollment Code", "Enter the unique single-use code generated by the administrator.", Color.FromArgb(220, 38, 38));
                return;
            }

            isBusy = true;
            btnConnect.Enabled = false;
            SetStatus("Connecting...", "Authenticating with " + serverUrl + "...", Color.FromArgb(0, 113, 227));

            ThreadPool.QueueUserWorkItem(delegate
            {
                ApiResponse resp = ApiClient.Enroll(serverUrl, computerName, code, certPin);
                BeginInvoke(new Action(delegate
                {
                    isBusy = false;
                    // Clear enrollment code from UI immediately regardless of outcome
                    txtEnrollmentCode.Text = "";

                    if (!resp.Ok)
                    {
                        btnConnect.Enabled = true;
                        SetStatus("Connection Failed", resp.Error ?? "Enrollment was rejected.", Color.FromArgb(220, 38, 38));
                        return;
                    }

                    ClientConfig cfg = new ClientConfig();
                    cfg.ServerUrl = serverUrl;
                    cfg.ComputerName = computerName;
                    cfg.CertFingerprintSha256 = certPin;
                    cfg.DeviceUuid = resp.Data.ContainsKey("deviceUuid") ? resp.Data["deviceUuid"] : "";
                    cfg.DeviceToken = resp.Data.ContainsKey("deviceToken") ? resp.Data["deviceToken"] : "";
                    cfg.RequestId = resp.Data.ContainsKey("requestId") ? resp.Data["requestId"] : "";
                    cfg.Status = "pending";
                    ConfigStore.Save(cfg, null);

                    currentConfig = cfg;
                    txtEnrollmentCode.Enabled = false;
                    btnDisconnect.Enabled = true;
                    SetStatus(
                        "Waiting for Admin Approval",
                        "Request submitted securely. Ask the lab administrator to approve " + computerName + ".",
                        Color.FromArgb(217, 119, 6));
                    pollTimer.Interval = 5000;
                    pollTimer.Start();
                }));
            });
        }

        private void OnPollTimerTick(object sender, EventArgs e)
        {
            if (currentConfig == null || isBusy) return;
            TriggerPollAsync();
        }

        private void TriggerPollAsync()
        {
            ClientConfig cfg = currentConfig;
            if (cfg == null) return;
            isBusy = true;

            ThreadPool.QueueUserWorkItem(delegate
            {
                ApiResponse statusResp = ApiClient.CheckStatus(cfg);
                if (!statusResp.Ok)
                {
                    isBusy = false;
                    BeginInvoke(new Action(delegate
                    {
                        SetStatus(
                            "Server Unreachable",
                            statusResp.Error ?? "Will retry automatically.",
                            Color.FromArgb(220, 38, 38));
                        UpdateTelemetry(DeviceIdentity.GetLanIpv4Address(), DeviceIdentity.GetWindowsVersionLabel(), false, "Retrying...");
                    }));
                    return;
                }

                string status = statusResp.Data.ContainsKey("status") ? statusResp.Data["status"] : "unknown";
                if (status == "pending")
                {
                    isBusy = false;
                    BeginInvoke(new Action(delegate
                    {
                        SetStatus(
                            "Waiting for Admin Approval",
                            "Connected to server. Pending approval for " + cfg.ComputerName + ".",
                            Color.FromArgb(217, 119, 6));
                        pollTimer.Interval = 5000;
                    }));
                    return;
                }

                if (status == "rejected" || status == "revoked")
                {
                    isBusy = false;
                    BeginInvoke(new Action(delegate
                    {
                        pollTimer.Stop();
                        cfg.Status = status;
                        ConfigStore.Save(cfg, null);
                        SetStatus(
                            status == "revoked" ? "Device Revoked" : "Enrollment Rejected",
                            "Administrator " + status + " this computer. Click Clear Enrollment to re-enroll with a new code.",
                            Color.FromArgb(220, 38, 38));
                        UpdateTelemetry(DeviceIdentity.GetLanIpv4Address(), DeviceIdentity.GetWindowsVersionLabel(), false, "Blocked");
                    }));
                    return;
                }

                // Approved: send authenticated heartbeat reporting only Computer Name, IP, Windows Version
                ApiResponse hb = ApiClient.SendHeartbeat(cfg);
                isBusy = false;
                BeginInvoke(new Action(delegate
                {
                    if (!hb.Ok)
                    {
                        SetStatus("Heartbeat Failed", hb.Error ?? "Retrying...", Color.FromArgb(220, 38, 38));
                        UpdateTelemetry(DeviceIdentity.GetLanIpv4Address(), DeviceIdentity.GetWindowsVersionLabel(), false, "Failed");
                        return;
                    }
                    cfg.Status = "approved";
                    ConfigStore.Save(cfg, null);
                    int intervalSec = 10;
                    string intStr;
                    if (hb.Data.TryGetValue("heartbeatIntervalSeconds", out intStr))
                    {
                        int parsed;
                        if (int.TryParse(intStr, out parsed) && parsed >= 5) intervalSec = parsed;
                    }
                    pollTimer.Interval = intervalSec * 1000;
                    SetStatus(
                        "Connected · Approved",
                        "Reporting live status to " + cfg.ServerUrl + " every " + intervalSec + "s.",
                        Color.FromArgb(22, 163, 74));
                    UpdateTelemetry(
                        DeviceIdentity.GetLanIpv4Address(),
                        DeviceIdentity.GetWindowsVersionLabel(),
                        true,
                        DateTime.Now.ToString("HH:mm:ss"));
                }));
            });
        }

        private void OnDisconnectClick(object sender, EventArgs e)
        {
            pollTimer.Stop();
            if (currentConfig != null)
            {
                ClientConfig cfg = currentConfig;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    ApiClient.Disconnect(cfg);
                });
            }
            btnDisconnect.Enabled = false;
            btnConnect.Enabled = true;
            SetStatus("Disconnected", "Marked offline on the Admin Server.", Color.FromArgb(110, 110, 115));
            UpdateTelemetry(DeviceIdentity.GetLanIpv4Address(), DeviceIdentity.GetWindowsVersionLabel(), false, DateTime.Now.ToString("HH:mm:ss"));
        }

        private void OnResetClick(object sender, EventArgs e)
        {
            pollTimer.Stop();
            if (currentConfig != null)
            {
                ClientConfig cfg = currentConfig;
                ThreadPool.QueueUserWorkItem(delegate
                {
                    ApiClient.Disconnect(cfg);
                });
            }
            ConfigStore.Delete(null);
            currentConfig = null;
            txtEnrollmentCode.Enabled = true;
            btnConnect.Enabled = true;
            btnDisconnect.Enabled = false;
            SetStatus("Enrollment Cleared", "Enter a new single-use enrollment code to enroll this computer.", Color.FromArgb(110, 110, 115));
            UpdateTelemetry(DeviceIdentity.GetLanIpv4Address(), DeviceIdentity.GetWindowsVersionLabel(), false, "—");
        }

        private void OnMainFormClosing(object sender, FormClosingEventArgs e)
        {
            pollTimer.Stop();
            if (allowCloseDisconnect && currentConfig != null && currentConfig.Status == "approved")
            {
                try
                {
                    ApiClient.Disconnect(currentConfig);
                }
                catch
                {
                    // Best-effort graceful disconnect
                }
            }
        }
    }
}
