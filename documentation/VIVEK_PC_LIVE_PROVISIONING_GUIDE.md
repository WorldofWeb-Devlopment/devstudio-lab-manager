# VIVEK-PC Live Local Account Provisioning — Pilot Activation & Rollback Guide

**Pilot Target (Single Computer Only):**
- **Admin PC:** `192.168.0.226:8443` (HTTPS/TLS)
- **Student PC:** `VIVEK-PC` (`192.168.0.231`)
- **Default State:** `enableLiveAccountProvisioning: false` (**Dry-Run Safe Mode**)

> **Safety Guarantees:**
> - Live provisioning is enabled **locally on `VIVEK-PC` only** — no other workstation is affected.
> - Existing enrollment, DPAPI-encrypted device token, and TLS certificate SHA-256 pin are **preserved untouched**.
> - Student accounts are placed strictly in the built-in **`Users`** group (`S-1-5-32-545`) and **never** in `Administrators` (`S-1-5-32-544`).
> - Existing accounts are never overwritten (`ACCOUNT_EXISTS`). Modifying existing unmanaged accounts (`UNMANAGED_ACCOUNT_REFUSED`) or Administrator accounts (`ADMIN_ACCOUNT_REFUSED`) is blocked directly against Windows SAM.
> - Passwords are **never** stored in SQLite or logs (held in backend RAM strictly until claimed over TLS once, then scrubbed immediately).
> - User profiles (`C:\Users\*`) and student files are **never** deleted automatically.

---

## Step 1 — Restart Admin PC Backend (Preserves `VIVEK-PC`)

On the **Admin PC (`192.168.0.226`)**, stop the running Node backend cleanly (`Ctrl+C`) and restart so the new `POST /api/students/:id/provision-now` route and updated `SMBM-Lab-Setup.exe` bundle are active:

```powershell
cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"
npm start
```

Verify `VIVEK-PC` reconnects as **Online** in **Live Mode → Computers** (zero database changes or re-enrollment required).

---

## Step 2 — Upgrade `VIVEK-PC` Binaries (Preserves Enrollment)

Copy the newly built `SMBM-Lab-Setup.exe` (or `SMBM-Lab-Service.exe` + `windows-client\set-live-provisioning.ps1`) to `VIVEK-PC` and run **upgrade** (leave **One-time Enrollment Code** blank on Wizard Step 3 so the existing approved enrollment is preserved!).

Verify the service is still in **Dry-Run Safe Mode** first (run as Administrator on `VIVEK-PC`):

```powershell
& "C:\Program Files\SMBM Lab Client\scripts\set-live-provisioning.ps1" -Mode status
```

Expected output:
```json
{"computerName":"VIVEK-PC","serverUrl":"https://192.168.0.226:8443","status":"approved","enableLiveAccountProvisioning":"false",...}
```

---

## Step 3 — Enable Live Provisioning on `VIVEK-PC` Only

Run **PowerShell as Administrator** on **`VIVEK-PC`**:

```powershell
& "C:\Program Files\SMBM Lab Client\scripts\set-live-provisioning.ps1" -Mode enable -ConfirmHost VIVEK-PC
```

What this enforces:
1. Refuses unless `-ConfirmHost` matches **both** `device-config.json` (`VIVEK-PC`) **and** Windows `%COMPUTERNAME%`.
2. Refuses unless the device enrollment status is `approved`.
3. Updates **only** `enableLiveAccountProvisioning` in `C:\ProgramData\SMBM Lab Manager\device-config.json` (preserving token, URL, and TLS cert pin).
4. Restarts `SMBMLabClientService`.

Verify in the visible system tray window (`SMBM-Lab-Tray.exe`):
- Status: **`Connected`**
- Provisioning: **`Live Windows Accounts`**

---

## Step 4 — Test One Standard Local Student Account

### Option A: Provision an existing Dry-Run validated student
1. Open the Admin Dashboard → **Live Mode → Students**.
2. Locate the Dry-Run validated record (`Dry-Run OK` badge) assigned to `VIVEK-PC`.
3. Click **Provision Now**.
4. Enter a **fresh Temporary Password** and **Confirm Password**.
5. Check the **Admin Confirmation** checkbox and click **Provision Now**.
6. Wait ~10–15 seconds for `SMBMLabClientService` to claim the job over pinned TLS 1.2.
7. Confirm the status updates to **`Provisioned`** with message:
   > `Created standard local user '<username>' (Users group only; C:\Users\<username> initialized on first Windows native login).`

### Option B: Add a brand-new test student
1. Click **Add Student**, fill all fields, select **`VIVEK-PC`**, submit.
2. Confirm status transitions **`Pending` → `Provisioned`**.

### Verify Directly on `VIVEK-PC`
```powershell
Get-LocalUser -Name "<username>" | Select-Object Name, Enabled, Description
Get-LocalGroupMember -Group "Users" | Where-Object { $_.Name -like "*\<username>" }
Get-LocalGroupMember -Group "Administrators" | Where-Object { $_.Name -like "*\<username>" }
```
- `Description` starts with `SMBM-MANAGED:<admissionNumber>`.
- Member of **`Users`**; **NOT** a member of **`Administrators`**.
- Sign out of Windows and sign in via **Windows Native Login** as `<username>` to confirm Windows creates a separate profile `C:\Users\<username>`.

### Verify Zero Passwords Stored
- Check `C:\ProgramData\SMBM Lab Manager\service.log` and `database/smbm-lab.sqlite`: confirm the temporary password does not appear anywhere.

---

## Step 5 — Disable Live Provisioning & Return to Dry-Run Mode

Anytime you want to halt live local account changes on `VIVEK-PC` immediately (while keeping enrollment, heartbeat, and already-created student accounts/files intact):

```powershell
& "C:\Program Files\SMBM Lab Client\scripts\set-live-provisioning.ps1" -Mode disable -ConfirmHost VIVEK-PC
```

Confirm:
1. `SMBM-Lab-Tray.exe` shows **`Provisioning: Dry-Run (Safe Mode)`**.
2. Existing student accounts, profiles (`C:\Users\*`), and files remain untouched.
3. Subsequent test jobs validate safely without touching Windows accounts.
