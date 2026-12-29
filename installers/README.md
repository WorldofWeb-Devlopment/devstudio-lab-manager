# Installers & Built Output

Unified Windows installer and bundled client components in `installers/output/`:

- **`SMBM-Lab-Setup.exe`** — Single Inno Setup 6 installation wizard bundling:
  - `SMBM-Lab-Client.exe`
  - `SMBM-Lab-Service.exe`
  - `SMBM-Lab-Tray.exe`
  - Lifecycle scripts (`scripts/setup-service.ps1`, `scripts/uninstall-service.ps1`)
  - Upgrade documentation

## Build

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File .\installers\build-setup.ps1
```

## Wizard Steps
1. Welcome
2. Installation Location
3. Server Address and Enrollment (preserves existing approved enrollment automatically on upgrade)
4. Install (UAC admin approval, NTFS ACL lock, SCM auto-start service, crash recovery, logs & rollback)
5. Finish (option to launch visible system tray monitor)

Live Windows local account provisioning remains **disabled (Dry-Run Safe Mode)** by default. Uninstall via **Windows Settings → Apps → Installed apps → SMBM Lab Manager Client** preserves all student accounts, profiles, and files.
