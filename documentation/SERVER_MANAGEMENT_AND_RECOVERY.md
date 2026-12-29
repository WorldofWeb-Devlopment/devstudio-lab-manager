# SMBM LAB MANAGER — Server Management, Migration & Disaster Recovery Guide

**Current Environment:** `https://192.168.0.226:8443` (Windows 11 Pro · Local LAN · SQLite · 36+ Student Computers)

---

## 1. Using Server Management (Super Admin Only)

Open **Server Management** in the sidebar. Four actions are available:

1. **Change Server IP** — validates a new IPv4 address on this Admin PC, checks TLS certificate SAN coverage, tests reachability, creates a safety encrypted backup, and updates `backend/.env` after password confirmation. *(Never alters Windows network adapter settings silently.)*
2. **Transfer Admin PC** — guided 7-step wizard moving SMBM LAB MANAGER to a replacement Windows 11 Pro PC.
3. **Backup & Restore** — creates encrypted `.smbmbak` archives (**Database-Only** vs **Complete Disaster Recovery**), verifies integrity, configures Daily/Weekly/Monthly/Custom schedules & external backup destinations, and previews restores safely.
4. **Rollback & Recovery** — restores previous IP/port settings, stages recovery databases with automatic timestamped rollback copies, cancels pending migrations, or reactivates your previous server.

Technical details (Server UUID, certificate SHA-256 fingerprint, encryption cipher, and client update compatibility) are tucked inside the collapsible **Advanced Details** section.

---

## 2. Student Client Compatibility (Honest Status)

> **Important:** Currently installed Windows client software (`SMBM-Lab-Client` / `SMBM-Lab-Service` **v1.0.0**) does **not** yet implement automatic server-address migration commands over heartbeat.

To move to a new Admin PC **without reinstalling any of the 36 student computers**:
1. Export a **Complete Disaster Recovery** backup (includes `backend/certs/server-cert.pem`, `server-key.pem`, and `.master-key`).
2. Assign the **new replacement Admin PC** the **same static LAN IPv4** (`192.168.0.226`) in Windows Network Settings **after** shutting down or disconnecting the old Admin PC.
3. Restore the database & `backend/certs/` files on the new Admin PC and start the backend.
4. All 36 student PCs will continue trusting the exact same TLS certificate and connecting with their preserved device tokens.

If you **change the IP address** to a different IP (e.g., `192.168.0.230`):
- Update clients manually or re-enroll once a migration-capable client (`v1.1.0+`) is installed.

---

## 3. Physical Admin PC Transfer Procedure

1. On the **New Admin PC**:
   - Install Node.js 24+ and copy the `devstudio-lab-manager` folder.
   - Start the server (`cd backend; npm start`), sign in as Super Admin.
   - Open **Server Management → Enable Receive Mode**. Note the **one-time pairing code** (`MIG-XXXX-XXXX`, valid 15 min) and the destination **Cert SHA-256 fingerprint**.
2. On the **Old Admin PC (`192.168.0.226`)**:
   - Open **Server Management → Transfer Admin PC**.
   - Complete Steps 1–5 (verify destination, choose transfer categories, create encrypted backup, confirm transfer with password/2FA).
   - Step 6 transfers the encrypted archive, validates record counts on the destination, switches the old server to **Standby Mode**, and activates the new server.
   - Step 7 displays the real summary and downloadable migration report. All old browser sessions are invalidated automatically.
3. Swap the staged file on the New Admin PC during the maintenance window:
   - Stop the backend (`Ctrl+C`).
   - Rename `database\smbm-lab.sqlite` to `database\smbm-lab.sqlite.pre-migration`.
   - Rename `database\smbm-lab.sqlite.migration-staged` to `database\smbm-lab.sqlite`.
   - Keep `backend\certs\` copied from the **Full DR** backup if keeping the same IP/TLS pin.
   - Start the backend (`npm start`).

---

## 4. Rollback & Disaster Recovery

If either server encounters issues:
1. **Prevent conflicting active servers:** ensure only ONE Admin PC is powered on/connected as Active Primary.
2. On the original Admin PC, open **Server Management → Rollback & Recovery**.
3. Check *Confirm the other Admin PC is offline or in Standby Mode*.
4. Click **Reactivate Previous Server** (or **Recover / Rollback Migration**).
5. To recover a database backup, select the `.smbmbak` archive, enter its passphrase, and click **Stage Database Recovery**. A timestamped copy of the current database is always preserved automatically before any manual swap.
6. Keep the original Admin PC untouched until all 36 student computers report **Online** on the new server.

*(Never delete old `.smbmbak` files or `backend/certs/` until post-migration verification passes.)*
