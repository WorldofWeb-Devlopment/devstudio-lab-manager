param(
    [string]$DataDir = "C:\ProgramData\SMBM Lab Manager",
    [switch]$IsolatedTestMode
)

$ErrorActionPreference = "Continue"
$serviceName = "SMBMLabClientService"
$logPath = Join-Path $DataDir "install.log"

function Write-UninstallLog {
    param([string]$Message)
    try {
        New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
        $line = "{0} [UNINSTALL] {1}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Message
        Add-Content -Path $logPath -Value $line -Encoding UTF8
    } catch {}
    Write-Output $Message
}

Write-UninstallLog "Starting authorized uninstall (IsolatedTestMode=$IsolatedTestMode)."

if (-not $IsolatedTestMode) {
    Get-Process -Name "SMBM-Lab-Tray" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Get-Process -Name "SMBM-Lab-Client" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SMBMLabTray" -ErrorAction SilentlyContinue

    if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
        Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 1
        & sc.exe delete $serviceName | Out-Null
        Write-UninstallLog "Stopped and removed Windows Service $serviceName."
    }
} else {
    Write-UninstallLog "Isolated test mode: skipped SCM/process/registry actions."
}

# IMPORTANT: NEVER delete student Windows local accounts, user profiles (C:\Users\*),
# managed-accounts.json, device-config.json, or install/service logs.
Write-UninstallLog "Preserved all student Windows user accounts, profiles (C:\Users\*), student files, and audit logs."
exit 0
