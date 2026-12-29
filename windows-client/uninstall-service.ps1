#Requires -RunAsAdministrator
<#
.SYNOPSIS
  Authorized uninstall of SMBM Lab Manager Client Service and Tray UI.
  PRESERVES all student Windows local accounts, profiles (C:\Users\*), and files.
#>
param(
    [string]$InstallDir = "C:\Program Files\SMBM Lab Client",
    [switch]$RemoveEnrollmentConfig
)

$ErrorActionPreference = "Stop"
$serviceName = "SMBMLabClientService"

Get-Process -Name "SMBM-Lab-Tray" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
Remove-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SMBMLabTray" -ErrorAction SilentlyContinue

if (Get-Service -Name $serviceName -ErrorAction SilentlyContinue) {
    Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
    sc.exe delete $serviceName | Out-Null
}

if (Test-Path $InstallDir) {
    Remove-Item -Recurse -Force $InstallDir
}

if ($RemoveEnrollmentConfig -and (Test-Path "C:\ProgramData\SMBM Lab Manager")) {
    Remove-Item -Recurse -Force "C:\ProgramData\SMBM Lab Manager"
}

Write-Host "SMBM Lab Manager Client Service uninstalled." -ForegroundColor Green
Write-Host "All existing student Windows user accounts, profiles, and files were PRESERVED." -ForegroundColor Yellow
