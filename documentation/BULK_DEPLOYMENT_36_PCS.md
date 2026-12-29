# Bulk Deployment Guide — 36 Authorized Windows 11 Pro Computers

This guide covers deploying **SMBM LAB MANAGER** across **36 authorized school-owned Windows 11 Pro computers** using a time-limited preconfigured bulk deployment package.

---

## 1. Prepare the Admin PC (`192.168.0.226`)

1. Restart the backend so the bulk enrollment schema (`enrollment_batches`, nullable `enrollment_code_id`) and endpoints are active (non-destructive; preserves existing live records):
   ```powershell
   cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"
   npm start
   ```
2. Open the Admin Dashboard in **Live Mode → Computers**.
3. Ensure Windows Firewall allows inbound TCP port `8443` from the lab subnet.

---

## 2. Generate the Preconfigured Deployment Package

1. Click **Add Computer → Bulk Enrollment**.
2. Review defaults:
   - **Batch Name:** `School Lab Batch — 36 PCs`
   - **Maximum Computers:** `36`
   - **Expiration:** `2 hours`
   - **Server URL:** Automatically detected (`https://192.168.0.226:8443`)
   - **Certificate SHA-256 Pin:** Automatically detected
3. Click **Generate Deployment Package**, then click **Download Package (.zip)**.
4. The ZIP contains:
   - `SMBM-Lab-Setup.exe`
   - `deployment-config.json` (time-limited batch token + server URL + cert pin)
   - `README-DEPLOY.txt`

> **Security:** No permanent shared credentials are embedded. The batch token is hashed in SQLite, expires automatically after 2 hours, caps at 36 unique devices, and can be cancelled immediately from **Bulk Enrollment → Cancel**.

---

## 3. Install on Each Student Computer (3-Step Wizard)

1. Copy and **extract ALL files** from `SMBM-Lab-Bulk-<batchId>.zip` to a temporary folder (e.g., USB drive or local `C:\Temp\SMBM-Deploy\`).
   - Keep `deployment-config.json` in the **same folder** as `SMBM-Lab-Setup.exe`.
2. Double-click `SMBM-Lab-Setup.exe` and accept the normal Windows UAC administrator prompt.
3. Click through the simplified 3-step wizard:
   - **Welcome → Install → Finish**
   - No manual entry of Server IP, Certificate SHA-256 Pin, or Computer Name is required.
   - Windows automatically detects `%COMPUTERNAME%`, registers `SMBMLabClientService` (`Automatic` startup), verifies TLS 1.2 certificate pin, generates a unique device identity, and launches the visible system tray UI.
   - Live Windows local account provisioning remains **disabled (Dry-Run Safe Mode)** by default.
4. Delete the extracted deployment package folder after installation finishes.

> Existing single-device enrollment remains intact: running `SMBM-Lab-Setup.exe` **without** `deployment-config.json` opens the standard 5-step wizard.

---

## 4. Review & Approve Computers in Bulk

1. Return to **Admin Dashboard → Live Mode → Computers**.
2. Incoming devices appear under **Incoming Enrollment Requests** showing:
   - **Computer Name**
   - **IP Address**
   - **Windows Version**
   - **Device Identity** (`deviceUuid` + unique fingerprint)
   - **Enrollment Status** (`Pending`)
3. Review every device, then either:
   - Click individual **Approve / Reject**, or
   - Click **Select All → Approve Selected** (or **Reject Selected**), review the displayed identities in the confirmation modal, check the **Administrator Review Confirmation** box, and confirm.
4. Approved workstations switch to **Online** automatically within 5–10 seconds.

---

## 5. Post-Deployment Cleanup

- Verify the batch shows **exhausted** or click **Cancel** once all 36 computers are approved.
- Unused batches expire automatically after 2 hours.
- Uninstall anytime via **Windows Settings → Apps → Installed apps → SMBM Lab Manager Client** (preserves all student accounts and files).
