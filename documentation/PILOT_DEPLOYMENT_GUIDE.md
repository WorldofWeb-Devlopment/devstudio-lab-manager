# Pilot Deployment Guide — Single Authorized Student Computer

This guide walks through testing **real Windows client enrollment and LAN connectivity** on **one authorized student computer** before rolling out to the rest of the lab.

> **Important:** This pilot performs **NO remote control** and **NO Windows local account or policy modifications**.

---

## 1. Prerequisites

- **Admin Computer** and **1 Pilot Student Computer** connected to the same school LAN subnet.
- Node.js v22+ (v24.13.0 verified) and OpenSSL (included with Git for Windows) on the Admin Computer.
- Windows 10 or Windows 11 on the Pilot Student Computer.
- Windows Defender Firewall rule on the Admin Computer allowing inbound TCP port `8443` on the **Private** network profile only.

> **Database Note:** MongoDB is not installed on the current host; the live enrollment server currently persists data to a local SQLite database (`database/smbm-lab.sqlite`) using Node's built-in `node:sqlite` module.

---

## 2. Start the Admin Server (HTTPS / TLS)

On the **Admin Computer**:

```powershell
cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\backend"
npm start
```

The server will:
1. Auto-detect the Admin Computer's LAN IPv4 address (never hardcoded).
2. Auto-generate a self-signed SAN TLS certificate (`backend/certs/server-cert.pem` + `server-key.pem`) covering `localhost`, `127.0.0.1`, hostname, and LAN IPv4.
3. Print the **LAN Server URL** (e.g., `https://192.168.0.226:8443`) and **Cert SHA-256** fingerprint.
4. Initialize an empty SQLite database (`0` computers, `0` requests, `0` fake stats).

If you want student PCs on the LAN to reach port `8443`, run (as Administrator on the Admin PC):

```powershell
New-NetFirewallRule -DisplayName "SMBM Lab Manager Enrollment (8443)" -Direction Inbound -Protocol TCP -LocalPort 8443 -Action Allow -Profile Private
```

---

## 3. Open the Admin Dashboard in Live Mode

On the **Admin Computer**:

```powershell
cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager\admin-dashboard"
npm run dev
```

1. Open `http://127.0.0.1:5173`.
2. Ensure the topbar toggle is set to **Live Mode**.
3. Complete **Initialize Live Mode Admin** (creates the first `SUPER_ADMIN` user hashed with `scrypt`).
4. Confirm **Computers** displays **0 computers** and shows the actual **Admin Server Address (LAN)** card with **Copy URL** and **Copy Cert SHA-256** buttons.

---

## 4. Prepare Enrollment on the Admin Dashboard

1. Click **Add Computer** → select **Windows Client Enrollment**.
2. Copy:
   - **Server Address** (e.g., `https://192.168.0.226:8443`)
   - **Server Certificate SHA-256 Pin**
3. Under **Single-Use Enrollment Code**, enter label `Pilot PC-01`, choose TTL (`15 min` or `1 hour`), and click **Generate Code**.
4. Copy the generated one-time code (shown once only).
5. Download `SMBM-Lab-Client.exe` (enabled only because the verified binary exists on disk) and transfer it to the pilot student PC.

---

## 5. Run `SMBM-Lab-Client.exe` on the Pilot Student Computer

1. Launch `SMBM-Lab-Client.exe`.
2. Fill in:
   - **Server Address:** Paste the LAN HTTPS URL (e.g., `https://192.168.0.226:8443`).
   - **Computer Name:** Verify or edit (defaults to `%COMPUTERNAME%`).
   - **One-time Enrollment Code:** Paste the code generated in Step 4.
   - **Server Certificate SHA-256 Pin:** Paste the certificate fingerprint from Step 4.
3. Click **Connect**.
4. Verify client status changes to **`Waiting for Admin Approval`** and the code input is cleared automatically.
5. *(Security check)* Confirm attempting to reuse that exact same code on a second request is rejected (`409 Conflict — single-use`).

---

## 6. Approve and Verify Live Heartbeat

1. On the Admin Dashboard (**Live Mode → Computers**), locate the incoming request under **Incoming Approval Queue**.
2. Click **Approve**.
3. Within 5–10 seconds, verify:
   - Client status changes to **`Connected · Approved`**.
   - Admin Dashboard lists the pilot computer with real **Computer Name**, **IP Address**, **Windows Version**, **`Online`** status, and **Last Connected Time**.
   - **History** records `ENROLLMENT_CODE_CREATED`, `ENROLLMENT_REQUESTED`, `ENROLLMENT_APPROVED`, and `CLIENT_ONLINE`.

---

## 7. Test Disconnection, Timeout & Revocation

1. **Graceful disconnect:** Click **Disconnect** (or close `SMBM-Lab-Client.exe`). Confirm the Admin Dashboard updates the PC to **`Offline`**.
2. **Reconnect:** Re-open `SMBM-Lab-Client.exe` (uses DPAPI-stored device token; no enrollment code needed). Confirm status returns to **`Online`**.
3. **Timeout disconnect:** Kill `SMBM-Lab-Client.exe` or unplug LAN. Wait longer than the configured **Offline Timeout** (default `30s`). Confirm the server marks the PC **`Offline`** and logs `CLIENT_OFFLINE_TIMEOUT`.
4. **Revocation:** Click **Revoke** on the Admin Dashboard. Confirm the client shows **`Device Revoked`** and subsequent heartbeats are rejected with HTTP `403`.

---

## 8. Pilot Sign-Off Checklist

- [ ] TLS HTTPS connection succeeds with explicit SHA-256 certificate pin
- [ ] Single-use enrollment code expires and cannot be reused
- [ ] Unapproved pending client cannot send heartbeats
- [ ] Real Computer Name, IP Address, Windows Version, Online/Offline, and Last Connected Time update accurately
- [ ] Graceful disconnect and timeout offline detection work reliably
- [ ] Revocation blocks further heartbeats immediately
- [ ] Live Mode contains zero fake/simulated computers or logs
