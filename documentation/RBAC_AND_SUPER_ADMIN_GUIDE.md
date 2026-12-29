# SMBM LAB MANAGER — Super Admin, Lab Admin RBAC & Activation Guide

**DNU SMBM National Public School**

This guide explains how to activate the new **Argon2id + RBAC + Audit Log + Encrypted Backup/Migration** layer safely without losing any existing enrolled computers (`VIVEK-PC`), students, preserved profiles, or logs.

---

## 1. Restart the Admin PC Backend

Stop the running backend (`Ctrl+C`) and start it again:

```powershell
cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"
npm start
```

On startup, the backend executes strictly **non-destructive SQLite migrations** (`roles`, `permissions`, `admin_permissions`, `recovery_codes`, `security_audit_logs`, `auth_attempts`, `server_identity`, and extra columns on `admin_users` / `admin_sessions`).

All existing records (`VIVEK-PC`, enrolled devices, students, preserved profiles, provisioning jobs, and history) remain intact.

---

## 2. Activate Your Primary Super Admin Account

### Case A — Existing Installation (Legacy Admin Migration)
Because your live database already has an administrator account, the server detects `migrationRequired: true` and writes a **one-time local server-owner confirmation token** to:

```text
h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend\certs\.owner-migration-token
```

1. On the Admin PC only, view the token:
   ```powershell
   Get-Content "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend\certs\.owner-migration-token"
   ```
2. Open the dashboard in Live Mode and sign in with your existing administrator username and password. (Your existing `scrypt:` hash verifies and upgrades automatically to **Argon2id**.)
3. On the **Upgrade to Primary Super Admin** screen, enter:
   - The local server-owner token (`OWNER-...`)
   - Your current admin password
   - Full Name, Username, optional Email
   - A new strong password (min 10 characters with uppercase, lowercase, and a number) + Confirm Password
4. Click **Confirm & Migrate to Super Admin**.
5. **Save your 10 single-use Recovery Codes offline** (Copy or Download `.txt`). Only salted SHA-256 hashes are stored in SQLite — they are never shown again.
6. The `.owner-migration-token` file is automatically deleted once migration completes.

### Case B — Fresh Installation
On a new empty database, the Login page opens directly to **Set Up Primary Super Admin**. Only one primary Super Admin can be created; public Super Admin registration is permanently disabled afterwards.

---

## 3. Managing Lab Admins & Permissions

Sign in as **Super Admin** to access:
- **Admin Management** (sidebar → *Super Admin* section):
  - Create / Edit / Enable / Disable / Delete **Lab Admin** accounts.
  - Reset Lab Admin passwords (immediately invalidates all active sessions).
  - View Last Login, IP address, and per-admin Login History.
  - **Active Sessions** tab: Force Logout individual sessions or Revoke All other active sessions.
- **Permissions**:
  - Select a Lab Admin account to toggle granular permissions across **Computer Management**, **Student Management**, and **Reports**.
  - **Classroom Management** controls (`Screen Monitoring`, `Screen Lock`, `Power`, `Internet/USB/App/Website`) are explicitly disabled and marked **Not Implemented** in the current build.
  - **System Management** (`Admin Management`, `Server Configuration`, `Database Backup`, `Database Restore`, `Server Migration`) and **Delete Usage History** are locked **Super Admin Only** on both UI and backend APIs.

---

## 4. Security Features Enabled

- **Argon2id password hashing** (native Node.js `v24.13.0` `crypto.argon2Sync`: 64 MiB, `t=3`, `p=1`).
- **HttpOnly + SameSite=Strict + Secure session cookies** (no raw session token stored in `localStorage`/`sessionStorage`).
- **CSRF double-submit protection** (`X-CSRF-Token` header verified on all cookie-authenticated mutations).
- **Backend RBAC enforcement** on every API route across Computers, Enrollment, Bulk Enrollment, Students, History, Settings, Admin Management, and Migration.
- **Login rate limiting & lockout** (15/min per IP, 5 failures/15 min per username).
- **Configurable Session & Idle Timeouts** in **Settings**.
- **Optional offline TOTP 2FA** (RFC 6238, SHA-1, 6 digits, 30s — Base32 secret encrypted with AES-256-GCM using `backend/certs/.master-key`).
- **Single-use recovery codes** (salted SHA-256 hashes only).
- **Reauthentication prompt** (5-minute validity) for sensitive operations.
- **Separate protected `security_audit_logs`** (append-only, never deleted by ordinary usage history cleanup).

---

## 5. Admin PC Transfer & Encrypted Backup Planning

Open **Server Migration** (Super Admin-only):
1. Click **Export Encrypted .smbmbak** (Argon2id + AES-256-GCM; uses SQLite `VACUUM INTO` for a consistent online snapshot). Check *Include private TLS key & master key* if planning a full Admin PC transfer.
2. On the replacement PC, validate the archive first using **Validate (Dry Run)** — runs in RAM with zero disk changes.
3. Put the old Admin PC into **Standby Mode** (or stop its backend) **before** bringing the replacement server online to prevent split-brain heartbeats.
4. Use **Stage Restore Image** to produce `<dbPath>.restore-staged`, verify integrity, stop the backend, back up the existing DB file to `.rollback`, rename `.restore-staged` into place, and restart.
5. Keep the original Admin PC files untouched until all 36 lab workstations report **Online**.

*(No server migration is executed automatically during development or backup export.)*
