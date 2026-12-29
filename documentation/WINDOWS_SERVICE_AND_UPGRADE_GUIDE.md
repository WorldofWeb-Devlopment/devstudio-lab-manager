# SMBM LAB MANAGER — Windows Service Installer & Pilot Upgrade Guide

**Components built in `installers/output/`:**
- `SMBM-Lab-Client.exe` — Standalone enrollment UI (backward-compatible with pilot setup)
- `SMBM-Lab-Service.exe` — Automatic Windows Service (`SMBMLabClientService`) with exponential-backoff reconnect, TLS 1.2 cert pinning, `LocalMachine` DPAPI credential storage, revocation enforcement, Named Pipe IPC, and safe `System.DirectoryServices.AccountManagement` provisioning
- `SMBM-Lab-Tray.exe` — Visible system tray UI reading live status from `SMBMLabClientService` over `\\.\pipe\SMBMLabClientPipe` (closing the window or exiting the tray never stops the service!)

---

## 1. Activating Phase 2 APIs on the Admin PC (`192.168.0.226`)

All SQLite migrations are strictly non-destructive (`CREATE TABLE IF NOT EXISTS`). Existing enrolled computers (including **`VIVEK-PC` / `192.168.0.231`**), admin accounts, and audit logs in `database/smbm-lab.sqlite` are preserved automatically.

1. Stop the currently running backend Node process cleanly (`Ctrl+C`).
2. Start the updated backend:
   ```powershell
   cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"
   npm start
   ```
3. Refresh the Admin Dashboard (`http://127.0.0.1:5174/` or `http://127.0.0.1:5173/`). **Live Mode → Students** is now active.

---

## 2. Upgrading the Existing Enrolled Pilot Computer (`VIVEK-PC`)

Do **not** delete or revoke `VIVEK-PC` on the Admin Dashboard. Its existing enrollment in `%LOCALAPPDATA%\SMBM Lab Manager\device-config.json` migrates cleanly into the protected Windows Service store (`C:\ProgramData\SMBM Lab Manager\device-config.json`):

1. Copy these files from `installers\output\` to a folder on `VIVEK-PC`:
   - `SMBM-Lab-Service.exe`
   - `SMBM-Lab-Tray.exe`
   - `SMBM-Lab-Client.exe`
   - Plus `windows-client\install-service.ps1` and `windows-client\upgrade-pilot-client.ps1` and `windows-client\uninstall-service.ps1`.
2. Verify SHA-256 checksums against `windows-client\build-client.ps1` output (or `GET https://192.168.0.226:8443/api/client-installer/bundle`).
3. Open **PowerShell as Administrator** on `VIVEK-PC` and run:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .\upgrade-pilot-client.ps1
   ```
   *(If the pilot was originally run under a different Windows user account, pass `-PilotUserConfigPath "C:\Users\<user>\AppData\Local\SMBM Lab Manager\device-config.json"`.)*
4. What `upgrade-pilot-client.ps1` does:
   - Stops the standalone `SMBM-Lab-Client.exe`.
   - Migrates the approved device token from `CurrentUser` DPAPI to `LocalMachine` DPAPI.
   - Restricts `C:\ProgramData\SMBM Lab Manager\` NTFS ACL to **`SYSTEM` and `Administrators` only**.
   - Installs `SMBMLabClientService` (`Automatic` start, SCM crash recovery: restart at 5s / 15s / 60s).
   - Starts the service and visible system tray icon (`SMBM-Lab-Tray.exe`).
   - Leaves `enableLiveAccountProvisioning: false` (**Dry-Run Safe Mode**) by default!
5. Confirm on `VIVEK-PC`:
   - Shield icon appears in the system tray showing **`Connected`** and **`Provisioning: Dry-Run (Safe Mode)`**.
   - Closing the status window hides it to the tray; clicking **Exit Tray (Service Keeps Running)** leaves `SMBMLabClientService` running (`Get-Service SMBMLabClientService`).
   - Reboot `VIVEK-PC` and verify it reconnects automatically to `https://192.168.0.226:8443` before any user opens the UI.

---

## 3. Verifying Safe Account Provisioning (Dry-Run First)

1. In **Live Mode → Students**, click **Add Student** and assign a test student to `VIVEK-PC`.
2. Watch **Actual Account Provisioning Results**:
   - The service claims the job over TLS 1.2 (server wipes the temporary password from RAM immediately).
   - In Dry-Run Safe Mode, the service validates the username/password rules and reports **`Dry-Run OK`** without creating or modifying any real Windows account.
   - Verify zero student passwords exist anywhere in `database/smbm-lab.sqlite` or `C:\ProgramData\SMBM Lab Manager\service.log`.

> **Enabling real local account creation (Pilot Sign-Off Only):** Only after Dry-Run verification passes and school IT approves creating test standard local accounts, an Administrator may explicitly set `"enableLiveAccountProvisioning": "true"` in `C:\ProgramData\SMBM Lab Manager\device-config.json` and restart `SMBMLabClientService`. Even in Live Mode:
> - Only `System.DirectoryServices.AccountManagement` (`PrincipalContext(ContextType.Machine)`) is used.
> - Created accounts are placed strictly in `Users` (`S-1-5-32-545`) and never `Administrators` (`S-1-5-32-544`).
> - Existing unmanaged Windows accounts are always refused (`UNMANAGED_ACCOUNT_REFUSED`).
> - Existing user profiles and files are never automatically deleted.

---

## 4. Recovery & Authorized Uninstall

- **Revocation:** Clicking **Revoke** on the Admin Dashboard immediately cancels pending jobs, scrubs RAM secrets, halts heartbeats on the PC, and shows **`Revoked`** in the system tray UI.
- **Safe Recovery Mode:** Set `"enableLiveAccountProvisioning": "false"` in `C:\ProgramData\SMBM Lab Manager\device-config.json` and run `Restart-Service SMBMLabClientService`.
- **Authorized Uninstall (Preserves all student accounts & files):**
  ```powershell
  powershell -NoProfile -ExecutionPolicy Bypass -File .\uninstall-service.ps1
  ```
  Pass `-RemoveEnrollmentConfig` only if you also want to clear the DPAPI device configuration file. Student Windows profiles (`C:\Users\*`) are **never** deleted.
