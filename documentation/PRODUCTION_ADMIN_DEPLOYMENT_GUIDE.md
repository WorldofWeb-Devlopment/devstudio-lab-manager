# SMBM LAB MANAGER — Production Admin Server Deployment Guide

This guide covers installing, upgrading, repairing, and maintaining the standalone **SMBM Lab Manager Admin Server** using `SMBM-Lab-Admin-Setup.exe`.

## What Is Bundled
- **Node.js Runtime (`runtime\node.exe`)** — no manual `npm` commands required.
- **Production React Frontend (`app\admin-dashboard\dist`)** — served directly over HTTPS on port `8443` (no Vite or Antigravity needed).
- **HTTPS Enrollment & RBAC Backend (`app\backend`)** — pure Node.js with `node:sqlite`, Argon2id, CSRF, TOTP 2FA, audit logs, and Server Management.
- **Windows Service Supervisor (`SMBM-Lab-Admin-Service.exe`)** — runs automatically before Windows user login with automatic crash recovery and rotating logs.
- **Student Client Installers (`app\client-installers`)** — bundles `SMBM-Lab-Setup.exe`, `SMBM-Lab-Client.exe`, `SMBM-Lab-Service.exe`, and `SMBM-Lab-Tray.exe`.

## Persistent Data Location (Preserved Across Upgrades & Uninstall)
All mutable data lives outside the application folder in `C:\ProgramData\SMBM Lab Admin\`:
- `data\smbm-lab.sqlite` — SQLite database (computers, students, admins, permissions, history, audit logs)
- `certs\` — TLS certificate/key, `.master-key`, and `.backup-key` (protected to `SYSTEM` and `Administrators`)
- `backups\` — encrypted `.smbmbak` database backups
- `config\service-config.json` — configured LAN IP, port, and paths
- `logs\admin-service.log` — rotating service and backend logs

## Fresh Installation
1. Right-click `SMBM-Lab-Admin-Setup.exe` and choose **Run as administrator**.
2. Confirm the install folder (`C:\Program Files\SMBM Lab Admin`).
3. Verify the auto-detected **LAN IP Address** and **Port** (default `8443`).
4. Optionally check **Add Windows Firewall rule (Private/Domain)** and **Trust server certificate on this PC**.
5. Leave **Existing Installation Folder** blank for a fresh install.
6. Click **Install**. Once complete, the `SMBMLabAdminService` service starts automatically and a Desktop shortcut **SMBM Lab Manager** opens `https://<LAN_IP>:<PORT>/`.

## Migrating Existing Data
During Step 4 (**Existing Data Migration**), select your previous project folder (e.g., `H:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager`). Setup performs a **read-only copy** of:
- `database\smbm-lab.sqlite` (plus `-wal` / `-shm` if present)
- `backend\certs\` (existing TLS certificates and keys, preserving enrolled student PCs!)

Your original folder is never modified or deleted. **Stop the old manual Node server before starting the new service on the same port.**

## Accessing From Other Authorized Computers on the School LAN
1. Ensure Windows Firewall allows inbound TCP on port `8443` for the `Private` or `Domain` profile (note: if the adapter is set to `Public`, switch the school LAN profile to `Private` in Windows Network Settings before enabling LAN access).
2. Download the public certificate from: `https://<LAN_IP>:8443/api/client-installer/trust-cert` (never share `server-key.pem`).
3. On each authorized Lab Admin PC, run `scripts\trust-certificate.ps1 -CertPath .\SMBM-Lab-Server-CA.crt` as Administrator to eliminate browser TLS warnings securely.
4. Open `https://<LAN_IP>:8443/` in Chrome/Edge and sign in. (Lab Admins restricted to an assigned workstation IP must connect directly to `https://<LAN_IP>:8443/` rather than through a proxy.)

## Scheduled Encrypted Backups
Configure frequency (`Daily`, `Weekly`, `Monthly`, or `Custom`), retention count, and destination inside **Server Management → Backup & Restore**. Automated backups are encrypted with AES-256-GCM using the local key file `C:\ProgramData\SMBM Lab Admin\certs\.backup-key` (never stored in SQLite). Store a copy of `.backup-key` offline if you need unattended restore on a replacement PC.

## Repair, Upgrade, and Uninstall
- **Upgrade / Repair:** Re-run the newer `SMBM-Lab-Admin-Setup.exe`. It stops `SMBMLabAdminService`, updates binaries, **preserves** `C:\ProgramData\SMBM Lab Admin`, and restarts the service automatically.
- **Uninstall:** Use **Windows Settings → Apps → SMBM Lab Manager Admin Server**. Uninstall removes the service, binaries, shortcuts, and firewall rule while **preserving** your SQLite database, certificates, accounts, enrollment records, and backups.

## Service Security (Least-Privileged Identity)
`SMBMLabAdminService` runs as the Windows **virtual service account** `NT SERVICE\SMBMLabAdminService` (not `LocalSystem`) with `sidtype unrestricted`:
- No OS administrator rights and no password to rotate.
- **Read-only (`RX`)** access to `C:\Program Files\SMBM Lab Admin` and `C:\ProgramData\SMBM Lab Admin\config`.
- **Modify (`M`)** access strictly inside `data`, `certs`, `backups`, and `logs` under `C:\ProgramData\SMBM Lab Admin`.
- Firewall rules and certificate trust run only during elevated Setup/Repair — never inside the runtime service.

## Windows Firewall Configuration (Without Disabling Firewall)
Keep Windows Defender Firewall **enabled** on all profiles:
1. Check your network adapter profile in PowerShell: `Get-NetConnectionProfile`.
2. If your trusted school LAN adapter is set to `Public`, switch it to `Private`:
   `Set-NetConnectionProfile -InterfaceAlias "Ethernet 5" -NetworkCategory Private`
3. Verify or add the single scoped inbound rule for port `8443` (TCP, `Private,Domain` only):
   `New-NetFirewallRule -DisplayName "SMBM Lab Manager HTTPS (8443)" -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8443 -Profile Private,Domain`
4. Verify no broad `Allow Any` rule was added and keep `Public` profile blocked.

## Crash Recovery & Service Control
The service automatically restarts:
1. If `node.exe` crashes, `SMBM-Lab-Admin-Service.exe` restarts it with backoff (`3s → 6s → 12s → 30s`).
2. If the supervisor itself crashes, Windows SCM restarts it (`5s → 10s → 30s`).
3. Inspect logs at `C:\ProgramData\SMBM Lab Admin\logs\admin-service.log`.
