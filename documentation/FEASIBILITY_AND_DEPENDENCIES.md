# Feature Feasibility, Dependency Matrix & Licensing Guide

This matrix truthfully separates **supported standalone Windows 11 Pro features**, **features requiring external tools or domain/network infrastructure**, and **features excluded by policy**.

## 1. Feature Feasibility Matrix

| Capability | Windows 11 Pro (Workgroup) | With Active Directory / GPO | External Software / Infra Needed | Honest Status if Missing |
| --- | --- | --- | --- | --- |
| Device Heartbeat & Telemetry (CPU/RAM/Disk/OS/IP) | Fully supported | Fully supported | `.NET 8` Windows Service | Offline / Disconnected |
| Enrollment Approval & Device Identity | Fully supported | Fully supported | TLS certificate (internal CA or setup cert) | Pending Enrollment |
| Authorized Screen Viewing, Locking, Demo Broadcast | Supported via **Veyon** | Supported via **Veyon** | **Veyon** (open source, GPL-2.0) + visible student banner | `Unsupported policy` / Veyon Not Configured |
| Managed Browser Policies (Edge / Chrome allow/block lists) | Supported (local registry/ADMX) | Best (centralized GPO) | Edge / Chrome ADMX templates | Browser-specific note; Firefox requires `policies.json` |
| System-Wide Website Filtering (non-browser apps) | Not reliable via browser GPO alone | Partial (Windows Firewall/proxy) | Dedicated LAN DNS/proxy filter (e.g., OPNsense, Pi-hole, AdGuard Home, school UTM) | Clearly marked browser-only vs network-wide |
| USB Storage Read/Block | Supported (`USBSTOR` / Device Installation Restrictions via Service) | Best (GPO) | Elevated service; standard student user | `Pending` / `Failed` / `Unsupported` |
| App Control (**AppLocker** enforcement) | **Limited**: Microsoft officially restricts GPO AppLocker *enforcement* on Pro SKU; **Audit / SRP / WDAC** vary by build | Full on **Enterprise / Education** SKUs | Windows 11 Education/Enterprise for full AppLocker, or WDAC policies | Report `Unsupported policy` when SKU lacks enforcement |
| Software Installation Blocking | Supported natively via **Standard User Accounts** | Best + AppLocker/WDAC | Ensure student Windows accounts are non-admin | Warning if local admin detected |
| Bluetooth / Printing / Windows Settings Restrictions | Supported (local policy / CSP / registry via Service) | Best (GPO) | Elevated Windows Service | `Pending` / `Failed` / `Unsupported` |
| File Distribution & SHA-256 Verification | Fully supported | Fully supported | Dedicated non-executable folder on client | `Failed` with retry option |
| Assignment Collection | Fully supported | Fully supported | Same LAN file store | `Failed` with retry option |
| Teacher Announcements & Student Requests | Fully supported | Fully supported | Visible tray UI (no admin rights) | Queued only if non-expired |
| Restart / Shutdown Selected PCs | Supported (typed API only, requires confirmation) | Supported | Elevated Windows Service | Never replayed on late reconnect |
| Covert Screen Capture / Keylogging / Arbitrary Shell | **Excluded by design** | **Excluded by design** | Not implemented | N/A |

---

## 2. Browser-Specific Website Policy Limitations

- **Microsoft Edge & Google Chrome:** Full URL allowlist/blocklist via enterprise policies (`HKLM\SOFTWARE\Policies\Microsoft\Edge` and `HKLM\SOFTWARE\Policies\Google\Chrome`).
- **Mozilla Firefox:** Requires deploying `distribution/policies.json` alongside the Firefox binary.
- **Portable / Unmanaged Browsers:** Must be blocked via standard-user restrictions + application control (WDAC/AppLocker) and reinforced at the LAN DNS/proxy layer.
- **Privacy Guarantee:** DevStudio Lab Manager never intercepts TLS traffic, never reads passwords, cookies, or auth tokens, and never collects browsing history beyond policy enforcement events.

---

## 3. External Software & Licensing Requirements

| Component | Purpose | License / Cost | Notes |
| --- | --- | --- | --- |
| Windows 11 Pro (x36) | OS for 1 admin + 35 student seats (31 active in default config) | Commercial Microsoft OEM/Volume | Already provisioned by school; consider Education SKU upgrade if full AppLocker enforcement is mandatory |
| Windows Server 2022/2025 + CALs | Optional AD DS / centralized GPO | Commercial (optional) | Not required for initial standalone LAN deployment |
| Node.js 22/24 LTS | Backend API & Socket.IO server | MIT (Free) | Dev host currently runs `v24.13.0` |
| MongoDB Community 7.x/8.x | Local database | SSPL (Free self-hosted) | Runs on Admin Host LAN only |
| .NET 8 LTS SDK & Desktop Runtime | Windows client Service + Tray UI | MIT (Free) | Needs to be installed on dev/build machine for Phase 3 |
| Veyon | Authorized monitoring, screen lock, teaching broadcast, remote assist | GPL-2.0 (Free) | Install Veyon Master on Admin PC, Veyon Service on Student PCs |
| Inno Setup or WiX Toolset v4 | Windows installer generation | Open Source / Free | Produces `DevStudio-Lab-Server-Setup.exe` & `DevStudio-Lab-Client-Setup.exe` |
| Code Signing Certificate | Trusted Windows Service & update signing | Paid OV/EV cert (or internal School CA cert for LAN-only pilot) | Required to avoid SmartScreen warnings and ensure update authenticity |
| Edge / Chrome ADMX Templates | Managed browser policies | Free (Microsoft / Google) | Shipped alongside server documentation |

---

## 4. Development Machine Check

- **Detected:** Node.js `v24.13.0`, npm `11.12.1` (sufficient for Phases 1 & 2).
- **Not detected in PATH:** `pnpm`, `.NET 8+ SDK` (`dotnet`), `mongod` (needed starting Phase 2/3).
- Phase 1 uses `npm` inside `admin-dashboard/` with zero external network database dependency.
