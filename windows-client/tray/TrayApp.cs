using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Forms;

namespace SMBM.LabClient
{
    /// <summary>
    /// Visible System Tray Application for SMBM LAB MANAGER.
    /// Reads live status from SMBMLabClientService over Named Pipe IPC (no tokens exposed).
    /// Closing this window or exiting the tray icon does NOT stop the Windows Service.
    /// </summary>
    internal sealed class ScreenLockOverlayForm : Form
    {
        private readonly Label lblMessage;
        public bool AllowClose;

        public ScreenLockOverlayForm()
        {
            Text = "SMBM Lab Manager — Attention";
            FormBorderStyle = FormBorderStyle.None;
            WindowState = FormWindowState.Maximized;
            TopMost = true;
            ShowInTaskbar = false;
            BackColor = Color.FromArgb(15, 23, 42);
            KeyPreview = true;

            Label lblIcon = new Label();
            lblIcon.Text = "LOCKED";
            lblIcon.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            lblIcon.ForeColor = Color.FromArgb(96, 165, 250);
            lblIcon.TextAlign = ContentAlignment.MiddleCenter;
            lblIcon.Dock = DockStyle.Top;
            lblIcon.Height = 140;
            lblIcon.Padding = new Padding(0, 90, 0, 0);

            Label lblTitle = new Label();
            lblTitle.Text = "Screen Locked by Teacher";
            lblTitle.Font = new Font("Segoe UI", 32f, FontStyle.Bold);
            lblTitle.ForeColor = Color.White;
            lblTitle.TextAlign = ContentAlignment.MiddleCenter;
            lblTitle.Dock = DockStyle.Top;
            lblTitle.Height = 80;

            lblMessage = new Label();
            lblMessage.Text = "Please pay attention to your teacher.";
            lblMessage.Font = new Font("Segoe UI", 16f, FontStyle.Regular);
            lblMessage.ForeColor = Color.FromArgb(203, 213, 225);
            lblMessage.TextAlign = ContentAlignment.TopCenter;
            lblMessage.Dock = DockStyle.Fill;
            lblMessage.Padding = new Padding(60, 20, 60, 20);

            Label lblFooter = new Label();
            lblFooter.Text = "DNU SMBM National Public School · SMBM LAB MANAGER";
            lblFooter.Font = new Font("Segoe UI", 10f);
            lblFooter.ForeColor = Color.FromArgb(100, 116, 139);
            lblFooter.TextAlign = ContentAlignment.MiddleCenter;
            lblFooter.Dock = DockStyle.Bottom;
            lblFooter.Height = 60;

            Controls.Add(lblMessage);
            Controls.Add(lblTitle);
            Controls.Add(lblIcon);
            Controls.Add(lblFooter);

            FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (!AllowClose && e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                }
            };
        }

        public void SetMessage(string message)
        {
            if (!string.IsNullOrEmpty(message)) lblMessage.Text = message;
        }
    }

    internal sealed class SubmitWorkForm : Form
    {
        private readonly TextBox txtName;
        private readonly ComboBox cmbClass;
        private readonly TextBox txtFile;
        private readonly Label lblStatus;
        private readonly Button btnSend;
        private string selectedPath = "";
        private bool isTempZip;
        private readonly string collectRequestId;
        private readonly string periodLabel;

        public SubmitWorkForm(string prefillClass, string prefillPeriod, string instructions, string reqId)
        {
            collectRequestId = reqId ?? "";
            periodLabel = prefillPeriod ?? "";

            Text = "Submit Work to Teacher — SMBM Lab";
            ClientSize = new Size(440, 320);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(245, 245, 247);
            Font = new Font("Segoe UI", 9f);
            TopMost = true;

            Label hdr = new Label();
            hdr.Text = "Submit My Lab Work";
            hdr.Font = new Font("Segoe UI", 12f, FontStyle.Bold);
            hdr.ForeColor = Color.FromArgb(29, 29, 31);
            hdr.Location = new Point(20, 14);
            hdr.AutoSize = true;
            Controls.Add(hdr);

            Label sub = new Label();
            sub.Text = string.IsNullOrEmpty(instructions)
                ? "Enter your Name and Class so your teacher knows this file is yours."
                : instructions;
            sub.Font = new Font("Segoe UI", 8.25f);
            sub.ForeColor = Color.FromArgb(99, 99, 102);
            sub.Location = new Point(20, 38);
            sub.Size = new Size(400, 30);
            Controls.Add(sub);

            Label l1 = new Label(); l1.Text = "Student Name *"; l1.Location = new Point(20, 76); l1.AutoSize = true; l1.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold); Controls.Add(l1);
            txtName = new TextBox(); txtName.Location = new Point(20, 96); txtName.Size = new Size(255, 25); Controls.Add(txtName);

            Label l2 = new Label(); l2.Text = "Class & Section *"; l2.Location = new Point(290, 76); l2.AutoSize = true; l2.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold); Controls.Add(l2);
            cmbClass = new ComboBox();
            cmbClass.Location = new Point(290, 96);
            cmbClass.Size = new Size(130, 25);
            string[] classes = new string[] { "6A","6B","6C","7A","7B","7C","8A","8B","8C","9A","9B","9C","10A","10B","10C","11A","11B","12A","12B" };
            for (int i = 0; i < classes.Length; i++) cmbClass.Items.Add(classes[i]);
            if (!string.IsNullOrEmpty(prefillClass)) cmbClass.Text = prefillClass;
            Controls.Add(cmbClass);

            Label l3 = new Label(); l3.Text = "File or Folder *"; l3.Location = new Point(20, 134); l3.AutoSize = true; l3.Font = new Font("Segoe UI", 8.5f, FontStyle.Bold); Controls.Add(l3);
            txtFile = new TextBox(); txtFile.Location = new Point(20, 154); txtFile.Size = new Size(400, 25); txtFile.ReadOnly = true; Controls.Add(txtFile);

            Button btnPickFile = new Button();
            btnPickFile.Text = "Choose File...";
            btnPickFile.Location = new Point(20, 186);
            btnPickFile.Size = new Size(125, 30);
            btnPickFile.Click += delegate
            {
                using (OpenFileDialog ofd = new OpenFileDialog())
                {
                    ofd.Title = "Choose your completed work file";
                    if (ofd.ShowDialog() == DialogResult.OK)
                    {
                        CleanupTempZip();
                        selectedPath = ofd.FileName;
                        txtFile.Text = selectedPath;
                    }
                }
            };
            Controls.Add(btnPickFile);

            Button btnPickFolder = new Button();
            btnPickFolder.Text = "Choose Folder (ZIP)...";
            btnPickFolder.Location = new Point(155, 186);
            btnPickFolder.Size = new Size(155, 30);
            btnPickFolder.Click += delegate
            {
                using (FolderBrowserDialog fbd = new FolderBrowserDialog())
                {
                    fbd.Description = "Select your project folder (it will be zipped automatically).";
                    if (fbd.ShowDialog() == DialogResult.OK && !string.IsNullOrEmpty(fbd.SelectedPath))
                    {
                        try
                        {
                            CleanupTempZip();
                            string folderName = new DirectoryInfo(fbd.SelectedPath).Name;
                            string zipPath = Path.Combine(Path.GetTempPath(), "SMBM-" + folderName + "-" + DateTime.Now.ToString("HHmmss") + ".zip");
                            ZipFile.CreateFromDirectory(fbd.SelectedPath, zipPath);
                            selectedPath = zipPath;
                            isTempZip = true;
                            txtFile.Text = fbd.SelectedPath + " (zipped)";
                        }
                        catch (Exception ex)
                        {
                            lblStatus.ForeColor = Color.FromArgb(220, 38, 38);
                            lblStatus.Text = "Folder zip error: " + ex.Message;
                        }
                    }
                }
            };
            Controls.Add(btnPickFolder);

            lblStatus = new Label();
            lblStatus.Text = "No password needed · Sent securely over school LAN.";
            lblStatus.Font = new Font("Segoe UI", 8.25f);
            lblStatus.ForeColor = Color.FromArgb(99, 99, 102);
            lblStatus.Location = new Point(20, 228);
            lblStatus.Size = new Size(400, 32);
            Controls.Add(lblStatus);

            btnSend = new Button();
            btnSend.Text = "Send to Teacher";
            btnSend.BackColor = Color.FromArgb(0, 113, 227);
            btnSend.ForeColor = Color.White;
            btnSend.FlatStyle = FlatStyle.Flat;
            btnSend.Location = new Point(285, 270);
            btnSend.Size = new Size(135, 34);
            btnSend.Click += OnSendClick;
            Controls.Add(btnSend);

            Button btnCancel = new Button();
            btnCancel.Text = "Cancel";
            btnCancel.Location = new Point(195, 270);
            btnCancel.Size = new Size(82, 34);
            btnCancel.Click += delegate { Close(); };
            Controls.Add(btnCancel);

            FormClosed += delegate { CleanupTempZip(); };
        }

        private void CleanupTempZip()
        {
            if (isTempZip && !string.IsNullOrEmpty(selectedPath))
            {
                try { if (File.Exists(selectedPath)) File.Delete(selectedPath); } catch { }
            }
            isTempZip = false;
        }

        private void OnSendClick(object sender, EventArgs e)
        {
            string sName = txtName.Text.Trim();
            string sClass = cmbClass.Text.Trim().ToUpperInvariant();
            if (string.IsNullOrEmpty(sName)) { lblStatus.ForeColor = Color.FromArgb(220, 38, 38); lblStatus.Text = "Please enter your name."; return; }
            if (string.IsNullOrEmpty(sClass)) { lblStatus.ForeColor = Color.FromArgb(220, 38, 38); lblStatus.Text = "Please choose or type your class & section."; return; }
            if (string.IsNullOrEmpty(selectedPath) || !File.Exists(selectedPath)) { lblStatus.ForeColor = Color.FromArgb(220, 38, 38); lblStatus.Text = "Please choose a file or folder."; return; }

            btnSend.Enabled = false;
            lblStatus.ForeColor = Color.FromArgb(0, 113, 227);
            lblStatus.Text = "Uploading to teacher securely...";
            string pathCopy = selectedPath;
            ThreadPool.QueueUserWorkItem(delegate
            {
                bool ok = false;
                string msg = "Unable to connect to SMBMLabClientService.";
                try
                {
                    string reqJson = JsonUtil.BuildObject(
                        "studentName", sName,
                        "classSection", sClass,
                        "periodLabel", periodLabel,
                        "filePath", pathCopy,
                        "collectRequestId", collectRequestId);

                    using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", "SMBMLabSubmitPipe", PipeDirection.InOut))
                    {
                        pipe.Connect(5000);
                        byte[] outBytes = Encoding.UTF8.GetBytes(reqJson + "\n");
                        pipe.Write(outBytes, 0, outBytes.Length);
                        pipe.Flush();
                        using (StreamReader reader = new StreamReader(pipe, Encoding.UTF8))
                        {
                            string reply = reader.ReadLine();
                            if (!string.IsNullOrEmpty(reply))
                            {
                                Dictionary<string, string> res = JsonUtil.ParseFlatObject(reply);
                                string okVal;
                                ok = res.TryGetValue("ok", out okVal) && string.Equals(okVal, "true", StringComparison.OrdinalIgnoreCase);
                                string mVal;
                                if (res.TryGetValue("message", out mVal) && !string.IsNullOrEmpty(mVal)) msg = mVal;
                            }
                        }
                    }
                }
                catch (Exception ex)
                {
                    msg = ex.Message;
                }

                BeginInvoke(new Action(delegate
                {
                    btnSend.Enabled = true;
                    if (ok)
                    {
                        MessageBox.Show("Your work has been submitted to your teacher!", "Submitted", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        Close();
                    }
                    else
                    {
                        lblStatus.ForeColor = Color.FromArgb(220, 38, 38);
                        lblStatus.Text = msg;
                    }
                }));
            });
        }
    }

    internal sealed class TrayStatusForm : Form
    {
        private readonly NotifyIcon trayIcon;
        private readonly ContextMenuStrip trayMenu;
        private readonly Label lblState;
        private readonly Label lblDetail;
        private readonly Label lblServer;
        private readonly Label lblHost;
        private readonly Label lblIp;
        private readonly Label lblOs;
        private readonly Label lblLast;
        private readonly Label lblProvMode;
        private readonly Label lblLastJob;
        private readonly System.Windows.Forms.Timer refreshTimer;
        private bool forceExit;
        private string lastNoticeId = "";
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int SystemParametersInfo(int uAction, int uParam, string lpvParam, int fuWinIni);
        private const int SPI_SETDESKWALLPAPER = 0x0014;
        private const int SPIF_UPDATEINIFILE = 0x01;
        private const int SPIF_SENDCHANGE = 0x02;

        private string lastAppliedWallpaperPath = "";
        private DateTime lastWallpaperApplyUtc = DateTime.MinValue;

        private void ApplyDesktopWallpaperUi(bool locked, string wallpaperPath)
        {
            if (!locked || string.IsNullOrEmpty(wallpaperPath) || !File.Exists(wallpaperPath)) return;
            bool changed = !string.Equals(lastAppliedWallpaperPath, wallpaperPath, StringComparison.OrdinalIgnoreCase);
            bool stale = (DateTime.UtcNow - lastWallpaperApplyUtc).TotalSeconds >= 60;
            if (!changed && !stale) return;
            try
            {
                SystemParametersInfo(SPI_SETDESKWALLPAPER, 0, wallpaperPath, SPIF_UPDATEINIFILE | SPIF_SENDCHANGE);
                lastAppliedWallpaperPath = wallpaperPath;
                lastWallpaperApplyUtc = DateTime.UtcNow;
            }
            catch { }
        }

        private string lastOpenFileId = "";
        private string lastCollectId = "";
        private volatile bool trayStopping;
        private Thread screenThread;
        private ScreenLockOverlayForm lockOverlay;

        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);

        public TrayStatusForm()
        {
            Text = "SMBM LAB MANAGER — Status";
            ClientSize = new Size(440, 360);
            FormBorderStyle = FormBorderStyle.FixedSingle;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(245, 245, 247);
            Font = new Font("Segoe UI", 9f);

            Panel header = new Panel();
            header.BackColor = Color.White;
            header.Location = new Point(0, 0);
            header.Size = new Size(440, 62);
            Controls.Add(header);

            Label logo = new Label();
            logo.Text = "SL";
            logo.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
            logo.ForeColor = Color.White;
            logo.BackColor = Color.FromArgb(0, 113, 227);
            logo.TextAlign = ContentAlignment.MiddleCenter;
            logo.Location = new Point(18, 13);
            logo.Size = new Size(36, 36);
            header.Controls.Add(logo);

            Label title = new Label();
            title.Text = "SMBM Lab Client Service";
            title.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
            title.ForeColor = Color.FromArgb(29, 29, 31);
            title.Location = new Point(64, 12);
            title.AutoSize = true;
            header.Controls.Add(title);

            Label sub = new Label();
            sub.Text = "Closing this window leaves the background service running.";
            sub.Font = new Font("Segoe UI", 8f);
            sub.ForeColor = Color.FromArgb(110, 110, 115);
            sub.Location = new Point(64, 34);
            sub.AutoSize = true;
            header.Controls.Add(sub);

            Panel card = new Panel();
            card.BackColor = Color.White;
            card.Location = new Point(18, 76);
            card.Size = new Size(404, 232);
            card.BorderStyle = BorderStyle.FixedSingle;
            Controls.Add(card);

            lblState = new Label();
            lblState.Text = "Checking Service...";
            lblState.Font = new Font("Segoe UI", 11f, FontStyle.Bold);
            lblState.ForeColor = Color.FromArgb(110, 110, 115);
            lblState.Location = new Point(16, 14);
            lblState.Size = new Size(372, 24);
            card.Controls.Add(lblState);

            lblDetail = new Label();
            lblDetail.Text = "Connecting to SMBMLabClientService...";
            lblDetail.Font = new Font("Segoe UI", 8.25f);
            lblDetail.ForeColor = Color.FromArgb(110, 110, 115);
            lblDetail.Location = new Point(16, 38);
            lblDetail.Size = new Size(372, 24);
            card.Controls.Add(lblDetail);

            Panel sep = new Panel();
            sep.BackColor = Color.FromArgb(232, 232, 236);
            sep.Location = new Point(16, 68);
            sep.Size = new Size(372, 1);
            card.Controls.Add(sep);

            lblServer = AddRow(card, "Server:", 78);
            lblHost = AddRow(card, "Computer:", 100);
            lblIp = AddRow(card, "IP Address:", 122);
            lblOs = AddRow(card, "Windows:", 144);
            lblLast = AddRow(card, "Last Connected:", 166);
            lblProvMode = AddRow(card, "Provisioning:", 188);
            lblLastJob = AddRow(card, "Last Job:", 208);

            Label note = new Label();
            note.Text = "Lab Monitoring Active";
            note.Font = new Font("Segoe UI", 8f);
            note.ForeColor = Color.FromArgb(134, 134, 139);
            note.Location = new Point(18, 322);
            note.Size = new Size(188, 18);
            Controls.Add(note);

            Button btnSubmit = new Button();
            btnSubmit.Text = "Submit Work";
            btnSubmit.FlatStyle = FlatStyle.Flat;
            btnSubmit.BackColor = Color.FromArgb(0, 113, 227);
            btnSubmit.ForeColor = Color.White;
            btnSubmit.Location = new Point(214, 316);
            btnSubmit.Size = new Size(98, 30);
            btnSubmit.Click += delegate { new SubmitWorkForm("", "", "", "").Show(); };
            Controls.Add(btnSubmit);

            Button btnHide = new Button();
            btnHide.Text = "Hide to Tray";
            btnHide.FlatStyle = FlatStyle.Flat;
            btnHide.BackColor = Color.White;
            btnHide.Location = new Point(318, 316);
            btnHide.Size = new Size(104, 30);
            btnHide.Click += delegate { Hide(); };
            Controls.Add(btnHide);

            trayMenu = new ContextMenuStrip();
            trayMenu.Items.Add("Submit Work to Teacher...", null, delegate { new SubmitWorkForm("", "", "", "").Show(); });
            trayMenu.Items.Add("Open Status Window", null, delegate { ShowAndFocus(); });
            trayMenu.Items.Add("Refresh Now", null, delegate { RefreshFromServiceAsync(); });
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add("Exit Tray (Service Keeps Running)", null, delegate
            {
                forceExit = true;
                trayStopping = true;
                trayIcon.Visible = false;
                Application.Exit();
            });

            trayIcon = new NotifyIcon();
            trayIcon.Icon = SystemIcons.Shield;
            trayIcon.Text = "SMBM Lab Client Service";
            trayIcon.ContextMenuStrip = trayMenu;
            trayIcon.Visible = true;
            trayIcon.DoubleClick += delegate { ShowAndFocus(); };

            FormClosing += OnClosing;

            refreshTimer = new System.Windows.Forms.Timer();
            refreshTimer.Interval = 4000;
            refreshTimer.Tick += delegate { RefreshFromServiceAsync(); };
            refreshTimer.Start();

            RefreshFromServiceAsync();

            screenThread = new Thread(RunScreenMonitorLoop);
            screenThread.IsBackground = true;
            screenThread.Name = "SMBM-ScreenCapture";
            screenThread.Start();
        }

        private static string GetActiveWindowTitle()
        {
            try
            {
                IntPtr hWnd = GetForegroundWindow();
                if (hWnd == IntPtr.Zero) return "";
                StringBuilder sb = new StringBuilder(256);
                int len = GetWindowText(hWnd, sb, sb.Capacity);
                if (len <= 0) return "";
                return sb.ToString();
            }
            catch
            {
                return "";
            }
        }

        private static ImageCodecInfo GetJpegCodec()
        {
            ImageCodecInfo[] codecs = ImageCodecInfo.GetImageEncoders();
            for (int i = 0; i < codecs.Length; i++)
            {
                if (codecs[i].FormatID == ImageFormat.Jpeg.Guid) return codecs[i];
            }
            return null;
        }

        private static byte[] CaptureScreenJpeg(int maxWidth, int quality, out int outW, out int outH)
        {
            outW = 0;
            outH = 0;
            try
            {
                Rectangle bounds = Screen.PrimaryScreen.Bounds;
                if (bounds.Width <= 0 || bounds.Height <= 0) return null;

                int targetW = bounds.Width;
                int targetH = bounds.Height;
                if (maxWidth > 0 && targetW > maxWidth)
                {
                    targetH = Math.Max(1, (int)Math.Round((double)bounds.Height * maxWidth / bounds.Width));
                    targetW = maxWidth;
                }

                using (Bitmap fullBmp = new Bitmap(bounds.Width, bounds.Height, PixelFormat.Format24bppRgb))
                {
                    using (Graphics g = Graphics.FromImage(fullBmp))
                    {
                        g.CopyFromScreen(bounds.Left, bounds.Top, 0, 0, bounds.Size, CopyPixelOperation.SourceCopy);
                    }

                    using (Bitmap resized = new Bitmap(targetW, targetH, PixelFormat.Format24bppRgb))
                    {
                        using (Graphics rg = Graphics.FromImage(resized))
                        {
                            rg.InterpolationMode = InterpolationMode.Bilinear;
                            rg.DrawImage(fullBmp, 0, 0, targetW, targetH);
                        }

                        ImageCodecInfo jpg = GetJpegCodec();
                        using (MemoryStream ms = new MemoryStream())
                        {
                            if (jpg != null)
                            {
                                EncoderParameters ep = new EncoderParameters(1);
                                ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, (long)quality);
                                resized.Save(ms, jpg, ep);
                                ep.Dispose();
                            }
                            else
                            {
                                resized.Save(ms, ImageFormat.Jpeg);
                            }
                            outW = targetW;
                            outH = targetH;
                            return ms.ToArray();
                        }
                    }
                }
            }
            catch
            {
                return null;
            }
        }

        private void RunScreenMonitorLoop()
        {
            string currentMode = "idle";
            int intervalMs = 3000;
            int maxWidth = 480;
            int quality = 55;

            while (!trayStopping)
            {
                try
                {
                    string windowTitle = GetActiveWindowTitle();
                    string payload;

                    if (currentMode == "grid" || currentMode == "zoom")
                    {
                        int w, h;
                        byte[] jpg = CaptureScreenJpeg(maxWidth, quality, out w, out h);
                        if (jpg != null && jpg.Length > 0)
                        {
                            payload = "{"
                                + "\"windowTitle\":" + JsonUtil.Escape(windowTitle)
                                + ",\"mode\":" + JsonUtil.Escape(currentMode)
                                + ",\"width\":" + w
                                + ",\"height\":" + h
                                + ",\"jpegBase64\":" + JsonUtil.Escape(Convert.ToBase64String(jpg))
                                + "}";
                        }
                        else
                        {
                            payload = "{\"windowTitle\":" + JsonUtil.Escape(windowTitle) + "}";
                        }
                    }
                    else
                    {
                        // Idle mode: poll server without capturing screen pixels!
                        payload = "{\"windowTitle\":\"\"}";
                    }

                    using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", "SMBMLabScreenPipe", PipeDirection.InOut))
                    {
                        pipe.Connect(1500);
                        byte[] outBytes = Encoding.UTF8.GetBytes(payload + "\n");
                        pipe.Write(outBytes, 0, outBytes.Length);
                        pipe.Flush();

                        using (StreamReader reader = new StreamReader(pipe, Encoding.UTF8, false, 4096, true))
                        {
                            string reply = reader.ReadLine();
                            if (!string.IsNullOrEmpty(reply))
                            {
                                Dictionary<string, string> m = JsonUtil.ParseFlatObject(reply);
                                string rm;
                                if (m.TryGetValue("mode", out rm) && !string.IsNullOrEmpty(rm)) currentMode = rm;
                                int parsed;
                                string rs;
                                if (m.TryGetValue("intervalMs", out rs) && int.TryParse(rs, out parsed) && parsed >= 350 && parsed <= 10000) intervalMs = parsed;
                                if (m.TryGetValue("maxWidth", out rs) && int.TryParse(rs, out parsed) && parsed >= 240 && parsed <= 1920) maxWidth = parsed;
                                if (m.TryGetValue("quality", out rs) && int.TryParse(rs, out parsed) && parsed >= 30 && parsed <= 95) quality = parsed;

                                string lockedVal;
                                bool shouldLock = m.TryGetValue("screenLocked", out lockedVal) && string.Equals(lockedVal, "true", StringComparison.OrdinalIgnoreCase);
                                string lMsg = m.ContainsKey("lockMessage") ? m["lockMessage"] : "Please pay attention to your teacher.";
                                string wpLockVal;
                                bool wpLocked = m.TryGetValue("wallpaperLocked", out wpLockVal) && string.Equals(wpLockVal, "true", StringComparison.OrdinalIgnoreCase);
                                string wpPath = m.ContainsKey("wallpaperPath") ? m["wallpaperPath"] : "";
                                if (IsHandleCreated && !IsDisposed)
                                {
                                    BeginInvoke(new Action(delegate
                                    {
                                        ApplyScreenLockUi(shouldLock, lMsg);
                                        ApplyDesktopWallpaperUi(wpLocked, wpPath);
                                    }));
                                }
                            }
                        }
                    }
                }
                catch
                {
                    currentMode = "idle";
                    intervalMs = 3000;
                }

                int slept = 0;
                while (!trayStopping && slept < intervalMs)
                {
                    Thread.Sleep(200);
                    slept += 200;
                }
            }
        }

        private void ApplyScreenLockUi(bool shouldLock, string message)
        {
            if (shouldLock)
            {
                if (lockOverlay == null || lockOverlay.IsDisposed)
                {
                    lockOverlay = new ScreenLockOverlayForm();
                }
                lockOverlay.SetMessage(message);
                if (!lockOverlay.Visible)
                {
                    lockOverlay.Show();
                    lockOverlay.BringToFront();
                }
            }
            else if (lockOverlay != null && !lockOverlay.IsDisposed)
            {
                lockOverlay.AllowClose = true;
                lockOverlay.Hide();
                lockOverlay.Dispose();
                lockOverlay = null;
            }
        }

        private Label AddRow(Control parent, string label, int y)
        {
            Label k = new Label();
            k.Text = label;
            k.Font = new Font("Segoe UI", 8.25f, FontStyle.Bold);
            k.ForeColor = Color.FromArgb(99, 99, 102);
            k.Location = new Point(16, y);
            k.Size = new Size(102, 18);
            parent.Controls.Add(k);

            Label v = new Label();
            v.Text = "—";
            v.Font = new Font("Segoe UI", 8.25f);
            v.ForeColor = Color.FromArgb(29, 29, 31);
            v.Location = new Point(120, y);
            v.Size = new Size(270, 18);
            parent.Controls.Add(v);
            return v;
        }

        private void ShowAndFocus()
        {
            Show();
            WindowState = FormWindowState.Normal;
            Activate();
        }

        private void OnClosing(object sender, FormClosingEventArgs e)
        {
            if (!forceExit && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                trayIcon.ShowBalloonTip(
                    2000,
                    "SMBM Lab Client",
                    "Status window hidden. Background Windows Service remains running.",
                    ToolTipIcon.Info);
            }
        }

        private void RefreshFromServiceAsync()
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                string json = null;
                try
                {
                    using (NamedPipeClientStream pipe = new NamedPipeClientStream(".", "SMBMLabClientPipe", PipeDirection.In))
                    {
                        pipe.Connect(1200);
                        using (StreamReader reader = new StreamReader(pipe, Encoding.UTF8))
                        {
                            json = reader.ReadLine();
                        }
                    }
                }
                catch
                {
                    json = null;
                }

                BeginInvoke(new Action(delegate
                {
                    CheckPendingUpdateNotice();
                    CheckPendingFileOpenNotice();
                    CheckPendingCollectPromptNotice();
                    if (string.IsNullOrEmpty(json))
                    {
                        lblState.Text = "Service Not Running";
                        lblState.ForeColor = Color.FromArgb(220, 38, 38);
                        lblDetail.Text = "SMBMLabClientService is stopped or not installed.";
                        trayIcon.Text = "SMBM Lab Client (Service Stopped)";
                        return;
                    }

                    Dictionary<string, string> map = JsonUtil.ParseFlatObject(json);
                    string state = Get(map, "serviceState");
                    lblState.Text = state;
                    if (state == "Connected") lblState.ForeColor = Color.FromArgb(22, 163, 74);
                    else if (state == "Revoked" || state == "Rejected" || state == "Error") lblState.ForeColor = Color.FromArgb(220, 38, 38);
                    else lblState.ForeColor = Color.FromArgb(217, 119, 6);

                    lblDetail.Text = Get(map, "detail");
                    lblServer.Text = Get(map, "serverUrl");
                    lblHost.Text = Get(map, "computerName");
                    lblIp.Text = Get(map, "ipAddress");
                    lblOs.Text = Get(map, "windowsVersion");
                    lblLast.Text = Get(map, "lastConnected");
                    lblProvMode.Text = Get(map, "provisioningMode");
                    lblLastJob.Text = Get(map, "lastJobResult");
                    trayIcon.Text = "SMBM Lab Client — " + state;
                }));
            });
        }

        private void CheckPendingFileOpenNotice()
        {
            try
            {
                string p = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "SMBM Lab Manager", "pending-file-open.json");
                if (!File.Exists(p)) return;
                Dictionary<string, string> n = JsonUtil.ParseFlatObject(File.ReadAllText(p, Encoding.UTF8));
                string id = Get(n, "id");
                string targetPath = Get(n, "path");
                if (id == "—" || id == lastOpenFileId || targetPath == "—") return;
                lastOpenFileId = id;
                if (File.Exists(targetPath) || Directory.Exists(targetPath))
                {
                    ProcessStartInfo psi = new ProcessStartInfo(targetPath);
                    psi.UseShellExecute = true;
                    Process.Start(psi);
                    trayIcon.ShowBalloonTip(4000, "New Lab File from Teacher", Get(n, "title") + " saved to Lab Files.", ToolTipIcon.Info);
                }
            }
            catch { }
        }

        private void CheckPendingCollectPromptNotice()
        {
            try
            {
                string p = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "SMBM Lab Manager", "pending-collect-prompt.json");
                if (!File.Exists(p)) return;
                Dictionary<string, string> n = JsonUtil.ParseFlatObject(File.ReadAllText(p, Encoding.UTF8));
                string id = Get(n, "id");
                if (id == "—" || id == lastCollectId) return;
                lastCollectId = id;
                string cls = Get(n, "classSection"); if (cls == "—") cls = "";
                string per = Get(n, "periodLabel"); if (per == "—") per = "";
                string inst = Get(n, "instructions"); if (inst == "—") inst = "";
                trayIcon.ShowBalloonTip(5000, "Teacher Requested Your Work", "Please submit your completed file.", ToolTipIcon.Info);
                new SubmitWorkForm(cls, per, inst, id).Show();
            }
            catch { }
        }

        private void CheckPendingUpdateNotice()
        {
            try
            {
                string noticePath = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    "SMBM Lab Manager",
                    "pending-update-notice.txt");
                if (!File.Exists(noticePath)) return;
                string raw = File.ReadAllText(noticePath, Encoding.UTF8);
                if (string.IsNullOrEmpty(raw)) return;

                Dictionary<string, string> n = JsonUtil.ParseFlatObject(raw);
                string id = Get(n, "id");
                if (id == "—" || id == lastNoticeId) return;
                lastNoticeId = id;

                string level = Get(n, "level").ToLowerInvariant();
                string title = Get(n, "title");
                string msg = Get(n, "message");
                if (title == "—") title = "SMBM Lab Client Update";
                if (msg == "—") msg = raw;

                ToolTipIcon icon = ToolTipIcon.Info;
                if (level == "error") icon = ToolTipIcon.Error;
                else if (level == "warning") icon = ToolTipIcon.Warning;

                trayIcon.ShowBalloonTip(5000, title, msg, icon);
            }
            catch
            {
                // Non-fatal UI notification check
            }
        }

        private static string Get(Dictionary<string, string> map, string key)
        {
            string val;
            if (map != null && map.TryGetValue(key, out val) && !string.IsNullOrEmpty(val)) return val;
            return "—";
        }

        [STAThread]
        private static void Main()
        {
            bool createdNew;
            using (Mutex m = new Mutex(true, "SMBM-Lab-Tray-SingleInstance", out createdNew))
            {
                if (!createdNew) return;
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayStatusForm());
            }
        }
    }
}
