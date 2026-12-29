# SMBM LAB MANAGER — Windows Client (`SMBM-Lab-Client.exe`)

Visible C# WinForms application for **authorized Windows client enrollment** over encrypted HTTPS/TLS with explicit SHA-256 certificate pinning and Windows DPAPI token storage.

- **Build:** `powershell -NoProfile -ExecutionPolicy Bypass -File .\windows-client\build-client.ps1`
- **Output:** `installers/output/SMBM-Lab-Client.exe`
- **Documentation:** [CLIENT_BUILD_AND_INSTALL.md](../documentation/CLIENT_BUILD_AND_INSTALL.md) · [PILOT_DEPLOYMENT_GUIDE.md](../documentation/PILOT_DEPLOYMENT_GUIDE.md)

Compiles cleanly with both Windows' built-in `.NET Framework 4.x csc.exe` and `.NET 8 SDK` (`SMBM.LabClient.csproj`).
