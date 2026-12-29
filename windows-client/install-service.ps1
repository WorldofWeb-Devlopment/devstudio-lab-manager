#Requires -RunAsAdministrator
param(
    [string]$InstallDir = "C:\Program Files\SMBM Lab Client",
    [string]$SourceDir = (Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) "..\installers\output")
)

$ErrorActionPreference = "Stop"
$serviceName = "SMBMLabClientService"
$displayName = "SMBM Lab Manager Client Service"

New-Item -ItemType Directory -Force -Path $InstallDir | Out-Null
New-Item -ItemType Directory -Force -Path "C:\ProgramData\SMBM Lab Manager" | Out-Null

# Lock ProgramData config directory to SYSTEM and Administrators only
icacls "C:\ProgramData\SMBM Lab Manager" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null

Copy-Item -Force (Join-Path $SourceDir "SMBM-Lab-Client.exe") (Join-Path $InstallDir "SMBM-Lab-Client.exe")
Copy-Item -Force (Join-Path $SourceDir "SMBM-Lab-Service.exe") (Join-Path $InstallDir "SMBM-Lab-Service.exe")
Copy-Item -Force (Join-Path $SourceDir "SMBM-Lab-Tray.exe") (Join-Path $InstallDir "SMBM-Lab-Tray.exe")

$svcBin = Join-Path $InstallDir "SMBM-Lab-Service.exe"
$trayBin = Join-Path $InstallDir "SMBM-Lab-Tray.exe"

$existing = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
if ($existing) {
    Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
    sc.exe config $serviceName binPath= "`"$svcBin`"" start= auto DisplayName= "$displayName" | Out-Null
} else {
    sc.exe create $serviceName binPath= "`"$svcBin`"" start= auto obj= LocalSystem DisplayName= "$displayName" | Out-Null
}

sc.exe description $serviceName "Maintains authenticated HTTPS connectivity and authorized local student account provisioning for SMBM LAB MANAGER." | Out-Null
# Automatic SCM crash recovery: restart after 5s, 15s, 60s
sc.exe failure $serviceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null

# Register visible system tray UI for all interactive users at logon
New-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SMBMLabTray" -Value "`"$trayBin`"" -PropertyType String -Force | Out-Null

Start-Service -Name $serviceName
Start-Process -FilePath $trayBin

Write-Host "Installed and started $serviceName + visible tray UI." -ForegroundColor Green
Write-Host "NOTE: Live Windows local account provisioning defaults to Dry-Run (Safe Mode)." -ForegroundColor Yellow
