# SMBM Lab Manager (DevStudio Lab Manager) — Architecture

## 1. High-Level Deployment Topology

During the initial deployment, the single **Admin Computer** hosts the dashboard, backend API, Socket.IO gateway, and MongoDB database on the school LAN. Student computers connect over authenticated, encrypted LAN connections (TLS/HTTPS + WSS) with a configurable server address.

```mermaid
flowchart LR
    subgraph AdminHost["Admin Computer (LAN Server)"]
        UI["Admin Dashboard\n(React + Vite + TS)"]
        API["Backend API & Socket.IO\n(Node.js + Express + TS)"]
        DB[("MongoDB\n(Local LAN Storage)")]
        FS["Classroom File Store\n(SHA-256 Verified)"]
        UI <-->|"HTTPS / WSS"| API
        API <--> DB
        API <--> FS
    end

    subgraph StudentPC["Student PCs (AI-LAB-01 .. AI-LAB-31+)"]
        SVC["Windows Management Service\n(.NET 8, Least Privilege)"]
        TRAY["Student Tray & Portal\n(Standard User, Visible UI)"]
        VEY["Veyon Client\n(Authorized Monitoring/Demo)"]
        POL["Supported OS Policies\n(Browser / USB / App Control)"]
        SVC <-->|"Named Pipe / Local IPC"| TRAY
        SVC --> POL
    end

    SVC <-->|"mTLS / Token + WSS (Configurable Host)"| API
    AdminHost -.->|"Veyon Master Protocol (LAN)"| VEY
```

---

## 2. Layer Separation

### 2.1 `admin-dashboard/` (Frontend)
- **Framework:** React + TypeScript + Vite.
- **Styling & UI:** Tailwind CSS v4, custom shadcn-style accessible components, Lucide React icons, Framer Motion micro-interactions.
- **State & Data:** TanStack Query (server-state abstraction ready for Phase 2 API), Zustand (UI state: theme, sidebar collapse, active demo mode data store, selection sets, classroom seating).
- **Visualization:** Recharts for CPU/RAM telemetry, utilization trends, and analytics.
- **Routing:** React Router v7 with 16 dedicated pages under a persistent desktop-first shell optimized for `1920x1080` and `1366x768`.
- **Mode Abstraction:** A `dataMode` flag (`demo` in Phase 1, `live` in Phase 2+) ensures the UI never misrepresents simulated actions as real device enforcement.

### 2.2 `shared/` (Contracts & Domain Model)
Single source of truth imported by `admin-dashboard/`, `backend/`, and referenced by `windows-client/` DTOs:
- Role definitions (`SUPER_ADMIN`, `TEACHER`, `LAB_ASSISTANT`, `STUDENT`).
- Policy state enum: `requested` | `pending` | `applied` | `failed` | `unsupported` | `expired`.
- Permission state enum: `allowed` | `restricted` | `blocked` | `temporary` | `scheduled` | `inherited`.
- Classroom Mode IDs and templates (`ai-lab`, `coding`, `exam`, `design`, `teaching`, `maintenance`).
- Typed Socket.IO event names and action payload shapes.
- Computer inventory, AccessRequest, FileTransfer, Announcement, Alert, and Report types.

### 2.3 `backend/` (Phase 2)
- Stateless Express REST API with structured error handling and request correlation IDs.
- Strict input validation (schema validation per route).
- Typed Socket.IO namespaces:
  - `/admin` (authenticated admin/teacher/assistant sessions)
  - `/device` (enrolled Windows Service connections authenticated via signed device token / mTLS)
  - `/student` (non-privileged student tray session scoped strictly to own computer)
- **No Replay Guarantee:** Actions with TTL (lock/unlock/restart/shutdown/announcements/temporary permissions) carry `issuedAt` and `expiresAt`. Reconnecting offline devices receive current effective policy state only—never stale disruptive commands.
- **Honest Enforcement Tracking:** Backend tracks `requestedPolicy` separately from device-confirmed `appliedPolicy`. An endpoint never flips state to `applied` unless the target device (or network controller) sends a signed confirmation ACK.

### 2.4 `windows-client/` (Phase 3)
Split cleanly into two separate processes:
1. **`DevStudio.LabAgent.Service`** (.NET 8 Worker / Windows Service):
   - Handles device enrollment handshake, encrypted server connection, heartbeat, hardware inventory, supported policy adapters, and signed update verification.
   - Zero arbitrary command execution; dispatches only predefined typed handlers.
2. **`DevStudio.LabStudent.Tray`** (.NET 8 WinForms/WPF or WebView2, standard user):
   - Visible system tray icon and window showing current classroom mode, allowed apps/websites, countdown timers for temporary access, announcements, and request forms.
   - Communicates with the local service over an ACL-restricted Named Pipe.

### 2.5 `student-interface/` (Phase 3/4)
Lightweight UI design for the student experience (previewable from dashboard docs/future desktop shell), exposing allowed resources, access request submission, timer countdowns, and assistance calls.

### 2.6 `database/` (Phase 2)
MongoDB index definitions, seed scripts, retention policy scripts, and automated `mongodump` / `mongorestore` backup helpers.

---

## 3. Security Architecture

| Concern | Design Decision |
| --- | --- |
| **Authentication** | Established password hashing (`argon2id` or `bcrypt`), secure session/JWT cookies, login rate limiting, automatic idle timeout. |
| **Authorization (RBAC)** | Every REST route and Socket.IO event enforces role-permission checks (`SUPER_ADMIN`, `TEACHER`, `LAB_ASSISTANT`, `STUDENT`). |
| **Device Identity** | Enrollment generates a unique device UUID + cryptographic keypair/token pending explicit admin approval (`DeviceEnrollments`). |
| **Transport Security** | HTTPS/TLS + WSS over LAN using school CA or setup-generated certificate; configurable server host (no hardcoded IPs). |
| **Auditability** | Immutable `ActivityLogs` record actor, role, action, target devices, previous/new values, timestamp, and individual outcomes. |
| **Disruptive Action Safety** | Lock All, Exam Mode, Restart, Shutdown, and uninstall/policy changes require explicit confirmation UI and return per-device results. |
| **Privacy & Ethics** | No keylogging, no covert screen capture, no password/cookie/token collection, no auto-execution of transferred files. |
| **Recovery** | Local emergency recovery tool + uninstall documentation + rollback snapshots before Exam Mode. |

---

## 4. Real-Time Event Contract (Socket.IO)

Typed events (no untyped command strings):
- `device:connected`, `device:disconnected`, `device:heartbeat`, `device:metrics_updated`
- `policy:assigned`, `policy:applied`, `policy:failed`, `policy:unsupported`
- `access:requested`, `access:approved`, `access:rejected`, `access:expired`
- `file:transfer_progress`, `file:transfer_completed`, `file:transfer_failed`
- `announcement:received`
- `session:started`, `session:ended`, `classroom:mode_changed`
- `monitoring:session_started`, `monitoring:session_ended` (triggers visible notice on student device)
