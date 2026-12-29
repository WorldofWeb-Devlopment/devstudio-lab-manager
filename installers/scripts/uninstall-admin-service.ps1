param(
    [int]$Port = 8443
)

$ErrorActionPreference = "Continue"
$ServiceName = "SMBMLabAdminService"

$svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($svc) {
    if ($svc.Status -ne "Stopped") {
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
    & sc.exe delete $ServiceName | Out-Null
    Write-Host "Removed Windows Service '$ServiceName'."
}

# Remove desktop shortcut
$urlShortcut = Join-Path ([Environment]::GetFolderPath("CommonDesktopDirectory")) "SMBM Lab Manager.url"
if (Test-Path $urlShortcut) {
    Remove-Item -Path $urlShortcut -Force -ErrorAction SilentlyContinue
}

# Remove firewall rule created by installer (matching any SMBM Lab Manager HTTPS rule)
Get-NetFirewallRule -DisplayName "SMBM Lab Manager HTTPS (*)" -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue

# IMPORTANT: NEVER delete %ProgramData%\SMBM Lab Admin\data, certs, or backups!
Write-Host "User data, SQLite database, certificates, enrollment records, and backups in C:\ProgramData\SMBM Lab Admin were PRESERVED."
