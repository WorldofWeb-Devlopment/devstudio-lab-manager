# SMBM-Lab-Client.exe — Build & Installation Documentation

**Scope:** Authenticated Windows client enrollment, TLS certificate-pinned HTTPS communication, heartbeat reporting (Computer Name, IP Address, Windows Version, Online/Offline Status, Last Connected Time), and graceful disconnect.  
**Excluded in this phase:** Remote control, screen capture, and Windows local account changes.

---

## Build Environment Note

This development machine has:
- **.NET 8.0.34 Desktop Runtime** installed (`Microsoft.WindowsDesktop.App 8.0.34`)
- **No .NET 8 SDK** installed (`dotnet --list-sdks` is empty)
- **Windows .NET Framework 4.x C# Compiler** installed (`C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe`)

Because the .NET 8 SDK is not installed, `windows-client/build-client.ps1` automatically builds `installers/output/SMBM-Lab-Client.exe` using Windows' built-in `csc.exe` (targeting .NET Framework 4.x, which runs natively on Windows 10/11).  
Once the **.NET 8 SDK** is installed (`winget install Microsoft.DotNet.SDK.8`), the exact same source files also build via `SMBM.LabClient.csproj` (`net8.0-windows`).

---

## How to Build `SMBM-Lab-Client.exe`

```powershell
cd "h:\HTML\AI LAB REMOTE MANAGER\devstudio-lab-manager"
powershell -NoProfile -ExecutionPolicy Bypass -File .\windows-client\build-client.ps1
```

Output path:
```
installers\output\SMBM-Lab-Client.exe
```

The build script prints the exact file size and `SHA-256` hash.

### Optional: Build with .NET 8 SDK (once installed)

```powershell
dotnet publish .\windows-client\SMBM.LabClient.csproj -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o .\installers\output
```

---

## Installing on an Authorized Student Computer

1. **Download** `SMBM-Lab-Client.exe` from the Admin Dashboard (**Live Mode → Computers → + Add Computer → Windows Client Enrollment**) — the download button is enabled only when the server detects the compiled executable on disk.
2. **Verify integrity (recommended):**
   ```powershell
   Get-FileHash .\SMBM-Lab-Client.exe -Algorithm SHA256
   ```
   Compare against the `SHA-256` checksum displayed in the Admin Dashboard.
3. Place `SMBM-Lab-Client.exe` in a dedicated folder (e.g., `C:\Program Files\SMBM Lab Client\` or a test folder during pilot).
4. Double-click `SMBM-Lab-Client.exe` to open the visible setup screen.
5. **No administrator privileges are required** for this enrollment-only client phase.
6. Enrolled device credentials are stored encrypted via **Windows DPAPI** (`CurrentUser` scope) at:
   ```
   %LOCALAPPDATA%\SMBM Lab Manager\device-config.json
   ```
   The one-time enrollment code is cleared from memory immediately after submitting enrollment and is never saved to disk.

---

## Uninstall / Cleanup

1. Open `SMBM-Lab-Client.exe` and click **Clear Enrollment** (sends graceful disconnect and removes local `device-config.json`).
2. Close the app and delete `SMBM-Lab-Client.exe`.
3. In the Admin Dashboard (**Live Mode → Computers**), click **Revoke** (or delete the record) so the old device token cannot be reused.
