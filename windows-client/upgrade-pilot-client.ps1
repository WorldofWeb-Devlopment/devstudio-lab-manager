#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Upgrades an existing enrolled pilot workstation (e.g., VIVEK-PC) from standalone
  SMBM-Lab-Client.exe to the automatic SMBM-Lab-Service.exe + visible tray UI
  WITHOUT losing approved enrollment or requiring a new enrollment code.
#>
param(
    [string]$PilotUserConfigPath = "$env:LOCALAPPDATA\SMBM Lab Manager\device-config.json",
    [string]$InstallDir = "C:\Program Files\SMBM Lab Client",
    [string]$SourceDir = (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "..\installers\output")
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $PilotUserConfigPath)) {
    Write-Error "Existing pilot enrollment config not found at: $PilotUserConfigPath. Pass -PilotUserConfigPath explicitly."
    exit 1
}

Write-Host "Stopping any running standalone SMBM-Lab-Client.exe (preserves enrollment)..." -ForegroundColor Cyan
Get-Process -Name "SMBM-Lab-Client" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
Copy-Item -Force (Join-Path $SourceDir "SMBM-Lab-Service.exe") (Join-Path $InstallDir "SMBM-Lab-Service.exe")
Copy-Item -Force (Join-Path $SourceDir "SMBM-Lab-Tray.exe") (Join-Path $InstallDir "SMBM-Lab-Tray.exe")

# Migrate approved pilot enrollment from CurrentUser DPAPI -> LocalMachine DPAPI safely
# Always keeps enableLiveAccountProvisioning = false (Dry-Run Safe Mode) until explicitly approved!
$svcExe = Join-Path $InstallDir "SMBM-Lab-Service.exe"
& $svcExe --migrate-from $PilotUserConfigPath
if ($LASTEXITCODE -ne 0) {
    Write-Error "Failed to migrate existing pilot enrollment config."
    exit $LASTEXITCODE
}

& (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "install-service.ps1") -InstallDir $InstallDir -SourceDir $SourceDir
Write-Host "Pilot upgrade complete! Existing approved enrollment preserved (Dry-Run Safe Mode enabled by default)." -ForegroundColor Green
