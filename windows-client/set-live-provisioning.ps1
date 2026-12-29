#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Local administrator-controlled toggle for enableLiveAccountProvisioning on a
  single authorized pilot computer (e.g., VIVEK-PC ONLY).

  Preserves approved enrollment, TLS certificate pin, and DPAPI-encrypted device token.
  Does NOT create or modify any Windows user accounts itself.

.EXAMPLE
  # Enable live provisioning on VIVEK-PC only:
  .\set-live-provisioning.ps1 -Mode enable -ConfirmHost VIVEK-PC

  # Disable live provisioning and return immediately to Dry-Run Safe Mode:
  .\set-live-provisioning.ps1 -Mode disable -ConfirmHost VIVEK-PC
#>
param(
    [Parameter(Mandatory = $true)][ValidateSet("enable", "disable", "status")][string]$Mode,
    [string]$ConfirmHost = "",
    [string]$ServiceExe = "C:\Program Files\SMBM Lab Client\SMBM-Lab-Service.exe",
    [string]$ConfigPath = ""
)

$ErrorActionPreference = "Stop"
$serviceName = "SMBMLabClientService"

if (-not (Test-Path $ServiceExe)) {
    Write-Error "SMBM-Lab-Service.exe not found at: $ServiceExe"
    exit 1
}

if ($Mode -eq "status") {
    if ($ConfigPath) {
        & $ServiceExe --provisioning-status $ConfigPath
    } else {
        & $ServiceExe --provisioning-status
    }
    exit $LASTEXITCODE
}

if ([string]::IsNullOrWhiteSpace($ConfirmHost)) {
    Write-Error "-ConfirmHost is required (e.g., -ConfirmHost VIVEK-PC)."
    exit 1
}

$targetBool = if ($Mode -eq "enable") { "true" } else { "false" }

if ($Mode -eq "enable") {
    Write-Host ""
    Write-Host "WARNING: Enabling LIVE Windows local account provisioning on $ConfirmHost." -ForegroundColor Yellow
    Write-Host "  - Only standard local users (built-in Users group) will be created."
    Write-Host "  - Existing unmanaged accounts, Administrator accounts, profiles, and files are NEVER modified."
    Write-Host "  - Passwords are NEVER stored in SQLite or logs."
    Write-Host "  - Return to Dry-Run anytime with: .\set-live-provisioning.ps1 -Mode disable -ConfirmHost $ConfirmHost"
    Write-Host ""
}

$cliArgs = @("--set-live-provisioning", $targetBool, "--confirm-host", $ConfirmHost)
if ($ConfigPath) { $cliArgs += $ConfigPath }

& $ServiceExe @cliArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

if (-not $ConfigPath) {
    if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
        Restart-Service -Name $serviceName -Force
        Start-Sleep -Seconds 2
        $st = (Get-Service -Name $serviceName).Status
        Write-Host "Restarted $serviceName (Status: $st)." -ForegroundColor Green
    }
    Write-Host "Check SMBM-Lab-Tray.exe -> Provisioning should show:" -ForegroundColor Cyan
    if ($Mode -eq "enable") {
        Write-Host "  Live Windows Accounts" -ForegroundColor Green
    } else {
        Write-Host "  Dry-Run (Safe Mode)" -ForegroundColor Yellow
    }
}
