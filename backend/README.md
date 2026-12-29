# SMBM LAB MANAGER — Live Enrollment Backend

Real Node.js HTTPS/TLS enrollment & LAN connectivity server using built-in Node.js modules (`node:https`, `node:crypto`, `node:sqlite`) — zero external npm dependencies.

## Start Server

```powershell
cd backend
npm start
```

- Auto-detects host LAN IPv4 (no hardcoded school IPs).
- Auto-generates local SAN TLS certificate in `backend/certs/` using OpenSSL.
- Persists to `database/smbm-lab.sqlite` (starts completely empty: `0` computers, `0` requests, `0` fake logs).
- Exposes real `SMBM-Lab-Client.exe` availability/download endpoints (`/api/client-installer/status` & `/download`).
- Enforces unique, expiring, **single-use** enrollment codes, admin approval, heartbeat timeout detection, and device revocation.

> Note: MongoDB (`mongod`) is not installed on this host, so SQLite (`node:sqlite`) is used for real persistence during this phase.
