# Development Progress — SMBM LAB MANAGER

**Last Updated:** 2026-12-28

---

## Completed — Phase 1: Fixed Computer Assignment (Demo Mode)
- [x] Apple-inspired 5-menu UI: `Computers`, `Students`, `Permissions`, `History`, `Settings`
- [x] Fixed Computer Assignment validators (no `"All Computers"` option for student accounts)
- [x] Shared multi-class PC example (`PC-01`: Arun 6A, Ravi 7A, Priya 8A)
- [x] Add Student form, Reset Password, Enable/Disable, Change Assigned Computer (preserves old profiles), Filter by Class & Section, Bulk Excel (`.xlsx`) Import
- [x] Never stores Windows passwords in database or logs

## Completed — Phase 2: Real Windows Client Enrollment & LAN Connectivity (Live Mode)
- [x] Replaced `Client Enrollment` button label with `Add Computer` modal offering:
  - **Manual Computer Registration** (Computer Name, IP Address, Assigned Group)
  - **Windows Client Enrollment** (LAN server URL + Copy, Cert SHA-256 pin + Copy, Server status, real executable download, single-use code generator, approval queue)
- [x] Real HTTPS/TLS Node.js backend (`backend/src/server.mjs`) with dynamic LAN IPv4 detection (zero hardcoded IPs) and pure Node.js X.509 v3 SAN certificate generator (`backend/src/tls.mjs`)
- [x] Persistent SQLite database (`node:sqlite`, `database/smbm-lab.sqlite`) starting completely empty in Live Mode
- [x] Authenticated admin setup/login (`scrypt` hashed passwords, Bearer sessions, rate limiting)
- [x] Unique, expiring, **single-use** enrollment codes (atomic SQLite transaction consumption)
- [x] Admin approval workflow (Approve, Reject, Revoke registered devices)
- [x] Complete separation of **Live Mode** and **Demo Mode** (Live Mode starts with 0 computers and zero simulated data/stats)
- [x] Visible C# WinForms Windows client (`windows-client/`) compiled to `installers/output/SMBM-Lab-Client.exe` (30.2 KB, built with Windows built-in `csc.exe` `.NET Framework 4.x`, also ships `SMBM.LabClient.csproj` for `.NET 8 SDK`)
- [x] TLS 1.2 + explicit SHA-256 certificate fingerprint pinning + Windows DPAPI encrypted device token storage
- [x] Live download button gated by `GET /api/client-installer/status` (only enabled when real executable exists)
- [x] Live heartbeat reporting Computer Name, IP Address, Windows Version, Online/Offline Status, Last Connected Time, graceful disconnect, and automatic timeout offline detection
- [x] Build/install docs ([CLIENT_BUILD_AND_INSTALL.md](./documentation/CLIENT_BUILD_AND_INSTALL.md)) and pilot guide ([PILOT_DEPLOYMENT_GUIDE.md](./documentation/PILOT_DEPLOYMENT_GUIDE.md))
- [x] Automated tests: `7/7 passed` including real end-to-end test using the compiled `SMBM-Lab-Client.exe`

## Missing Dependencies / Deferred Work (Honest Status)
- **`.NET 8 SDK` not installed** on this machine (only `.NET 8.0.34` Desktop Runtime is present). Used Windows built-in `csc.exe` (`net4x`) to produce the working `SMBM-Lab-Client.exe` binary.
- **MongoDB (`mongod`) not installed** on this machine. Live Mode currently persists to built-in SQLite (`node:sqlite`), which is marked Experimental in Node.js v24.13.0.
- **Git for Windows OpenSSL** hits an MSYS2 sandbox restriction (`0xC0000022`) inside the agent sandbox; `tls.mjs` cleanly falls back to pure Node.js X.509 v3 certificate generation.
- **Real Windows LAN pilot** on a separate physical student computer has not yet been executed (documentation ready in `PILOT_DEPLOYMENT_GUIDE.md`; firewall port `8443` rule must be opened by an admin on the host PC).
- **Deferred by scope:** Real remote control, screen capture/Veyon integration, live Windows local account provisioning, and Windows policy enforcement are intentionally NOT implemented in this phase.
