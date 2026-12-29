# SMBM Lab Manager (DevStudio Lab Manager) — Project Plan

**Institution:** DNU SMBM NATIONAL PUBLIC SCHOOL  
**Department:** AI & Computer Science Laboratory  
**Application Name:** DevStudio Lab Manager (`SMBM LAB MANAGER`)  
**Target Environment:** Windows 11 Pro · Local Area Network (LAN) · Internet-Independent Core  

---

## 1. Executive Summary

DevStudio Lab Manager is a centralized, production-oriented computer laboratory management platform designed for school-owned, authorized Windows 11 Pro computers in the AI & Computer Science Laboratory at DNU SMBM National Public School.

Core goals:
- **Single-pane administration** of all enrolled student computers from the instructor/admin console.
- **Transparent, ethical management** — no covert surveillance, keylogging, arbitrary remote shell execution, or credential capture.
- **Internet-independent LAN core** — backend, MongoDB, real-time Socket.IO, and the admin dashboard operate fully offline on the local server.
- **Established Windows mechanisms** — relies on Group Policy, Microsoft AppLocker (with documented edition caveats), managed browser policies, and Veyon rather than fragile custom hacks.
- **Clear separation of DEMO MODE vs live management** — Phase 1 uses clearly labeled simulated data (`DEMO MODE`) until the backend and Windows client are connected and verified.

---

## 2. Requirements Analysis & Discrepancy Log

| Item | Requirement Source | Resolution |
| --- | --- | --- |
| **Student computer count** | Project Information states **36 total (1 admin + 35 student)**. Sections 6 & 20 state **31 student computers (`AI-LAB-01`..`AI-LAB-31`)**. | Seed **31 student computers (`AI-LAB-01`..`AI-LAB-31`)** for Phase 1 mock data as explicitly instructed in Sections 6 & 20. Fleet capacity is configurable in Settings (`targetStudentCount`) so expanding to 35 (`AI-LAB-32`..`AI-LAB-35`) requires zero code changes. |
| **Branding** | Project Name: `SMBM LAB MANAGER`; Application Name: `DevStudio Lab Manager`. | Display `DevStudio Lab Manager` as the product name with `SMBM LAB MANAGER` / `DNU SMBM National Public School` as the institution/lab profile. |
| **OS Edition & AppLocker** | Target OS is **Windows 11 Pro**. Microsoft AppLocker *enforcement* via GPO officially requires Enterprise/Education SKUs in many builds (Pro supports auditing/SRP/WDAC alternatives depending on build). | Document exact SKU limits in `documentation/FEASIBILITY_AND_DEPENDENCIES.md` and expose `Unsupported policy` status honestly when a target device lacks a required SKU/service. |
| **No Hardcoded Credentials / IPs** | Do not hardcode IP addresses, passwords, or credentials. | All server URLs, ports, DB URIs, secrets, and TLS cert paths come from environment variables / Setup Wizard config. Mock dashboard clearly marks itself `DEMO MODE` with non-routable placeholder labels (e.g., `LAN Address (Demo)`). |
| **.NET SDK on Dev Machine** | Current development workstation has Node.js `v24.13.0` and npm `11.12.1`; `.NET 8+ SDK` is not currently in `PATH`. | Document .NET 8 LTS SDK as a prerequisite for Phase 3 (`windows-client/`). |

---

## 3. Monorepo Structure

```text
devstudio-lab-manager/
├── admin-dashboard/       # React 19/18 + TypeScript + Vite + Tailwind CSS v4 + shadcn-style UI
├── backend/               # Node.js + Express + TypeScript + MongoDB + Mongoose + Socket.IO (Phase 2)
├── windows-client/        # C# .NET 8 Windows Service + visible tray app (Phase 3)
├── student-interface/     # Student-facing desktop/web portal (Phase 3/4)
├── shared/                # Shared TypeScript domain types, constants, permission enums, DTOs
├── database/              # MongoDB indexes, seed scripts, migration & backup scripts (Phase 2)
├── installers/            # Server & Client installer specs / WiX or Inno Setup scripts (Phase 6)
├── documentation/         # Feasibility matrix, AD/GPO/Veyon guides, security & pilot runbooks
└── tests/                 # Automated unit, API, load (31+ simulated clients), & security tests
```

---

## 4. Phased Delivery Roadmap

### Phase 1 — Design System & Complete Admin Dashboard UI *(Current Phase)*
- Initialize monorepo layout and shared TypeScript contracts (`shared/`).
- Implement design tokens (dark & light mode, Inter / Inter Tight, `#09090B` / `#111113` / `#18181B` / `#6366F1` / `#8B5CF6`).
- Build responsive collapsible sidebar with all 16 navigation views + footer status block (admin profile, server status, version, logout).
- Seed 31 realistic mock student computers (`AI-LAB-01`..`AI-LAB-31`) with clearly visible **DEMO MODE** banner and truthful simulated state labeling.
- Build interactive controls across all 16 pages with confirmation modals for disruptive actions and per-device success/failure reporting.
- Verify clean TypeScript compilation, production build, and live dev server.

### Phase 2 — Backend API, MongoDB & Real-Time Socket.IO
- Express + TypeScript REST API with Zod/Joi validation, Helmet, CORS, rate limiting.
- Mongoose models implementing `DATABASE_SCHEMA.md` with indexes, TTL retention, and audit trails.
- Authentication (`argon2` / `bcrypt`), short-lived JWT + HttpOnly refresh cookie / secure sessions, RBAC (`SUPER_ADMIN`, `TEACHER`, `LAB_ASSISTANT`, `STUDENT`).
- Typed Socket.IO gateway with device auth, heartbeat tracking, policy state lifecycle, and no-replay rules for expired/disruptive commands.

### Phase 3 — Windows Client & Student Interface
- C# .NET 8 Windows Service (least-privilege separated from user tray UI).
- Administrator-approved device enrollment with unique device identity & TLS pinning.
- Hardware/software inventory, heartbeat, policy acknowledgment reporting, and visible monitoring indicator.
- Pilot verification on 2 physical test computers (not production lab fleet).

### Phase 4 — Supported Windows Policy Enforcement
- Audit-only mode before enforcement for application control policies.
- Managed browser policies (Edge/Chrome GPO JSON/registry keys).
- Removable storage policy toggles, temporary permission timers, auto-expiry, and policy rollback.
- Honest policy state reporting (`Requested`, `Pending`, `Applied`, `Failed`, `Unsupported`).

### Phase 5 — Veyon Integration, File Distribution & Reports
- Veyon CLI/config integration (authorized viewing, screen lock, teaching broadcast, remote assist).
- Chunked file distribution with SHA-256 integrity verification, retry, and no auto-execution.
- Teacher announcements, assignment collection, and PDF/Excel/CSV report exports.

### Phase 6 — Security, Load Testing, Installers & Pilot
- Security audit, OWASP checks, RBAC negative tests, input fuzzing.
- 31+ (and 35+) simulated client load test against backend + Socket.IO.
- Build signed `DevStudio-Lab-Server-Setup.exe` and `DevStudio-Lab-Client-Setup.exe`.
- Backup/restore drills, emergency policy recovery drill, supervised pilot deployment guide.

---

## 5. Windows Licensing & External Software Requirements

See full matrix in [documentation/FEASIBILITY_AND_DEPENDENCIES.md](./documentation/FEASIBILITY_AND_DEPENDENCIES.md). Summary:
- **Operating System:** Windows 11 Pro (36 machines licensed by school). Optional Windows Server 2022/2025 + CALs if adopting Active Directory / centralized GPO.
- **Database:** MongoDB Community Server 7.x/8.x (SSPL — free for internal self-hosted school lab use).
- **Runtime:** Node.js 20/22/24 LTS on admin host; .NET 8 LTS Desktop Runtime on student PCs.
- **Classroom Monitoring:** Veyon (GPL-2.0 — free, open source) for authorized viewing, locking, demo broadcast, and remote assistance.
- **Code Signing Certificate:** EV/OV certificate (or school internal CA cert trusted via GPO for LAN-only pilot) for signed installer & client updates.
- **Browser Management:** Microsoft Edge / Google Chrome Enterprise ADMX templates (free from Microsoft/Google).
- **Network Filtering (Optional):** Dedicated LAN DNS/proxy filter (e.g., Pi-hole, AdGuard Home, OPNsense, or existing school firewall) for network-level website enforcement.
- **Installer Tooling:** Inno Setup or WiX Toolset v4 (free/open source).

---

## 6. Risk Controls & Safety Guardrails

1. **No covert surveillance:** Every monitoring/broadcast session triggers a visible banner/tray state on student PCs.
2. **No arbitrary shell execution:** Only typed, allowlisted policy/action payloads exist across REST and Socket.IO.
3. **Standard student accounts:** Student Windows accounts must remain non-administrator standard users.
4. **Essential OS protection:** App control templates explicitly exclude Windows core services, accessibility tools, and management agents.
5. **Emergency recovery:** Documented local recovery procedure and one-click policy rollback before Exam Mode activation.
6. **Development isolation:** Zero modifications to live school computers or active Windows Group Policies during development.
