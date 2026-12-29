param(
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$LanIp = "",
    [int]$Port = 8443,
    [string]$MigrateFromDir = "",
    [switch]$CreateFirewallRule,
    [switch]$TrustCertLocally,
    [switch]$RepairOnly
)

$ErrorActionPreference = "Stop"

$ServiceName = "SMBMLabAdminService"
$DisplayName = "SMBM Lab Manager Admin Server"
$ServiceExe = Join-Path $InstallDir "SMBM-Lab-Admin-Service.exe"
$DataRoot = Join-Path $env:ProgramData "SMBM Lab Admin"
$ConfigDir = Join-Path $DataRoot "config"
$DataDir = Join-Path $DataRoot "data"
$CertDir = Join-Path $DataRoot "certs"
$BackupDir = Join-Path $DataRoot "backups"
$UpdatesDir = Join-Path $DataRoot "updates"
$SoftwareRepoDir = Join-Path $DataRoot "software-repo"
$SharedFilesDir = Join-Path $DataRoot "shared-files"
$CollectedWorkDir = Join-Path $DataRoot "collected-work"
$LogDir = Join-Path $DataRoot "logs"
$ConfigPath = Join-Path $ConfigDir "service-config.json"

$ServiceAccount = "NT SERVICE\$ServiceName"
$SetupLog = Join-Path $LogDir "setup-service.log"

New-Item -ItemType Directory -Force -Path $ConfigDir, $DataDir, $CertDir, $BackupDir, $UpdatesDir, $SoftwareRepoDir, $SharedFilesDir, $CollectedWorkDir, $LogDir | Out-Null
try { Start-Transcript -Path $SetupLog -Append -Force | Out-Null } catch {}

# Clean any accidental trailing quote or whitespace from MigrateFromDir
if ($MigrateFromDir) {
    $MigrateFromDir = $MigrateFromDir.Trim().Trim('"').TrimEnd('\')
}

# Stop existing service cleanly before upgrade/repair
$existingSvc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
if ($existingSvc) {
    if ($existingSvc.Status -ne "Stopped") {
        Stop-Service -Name $ServiceName -Force -ErrorAction SilentlyContinue
        Start-Sleep -Seconds 2
    }
}

# Optional safe migration from an existing SMBM Lab Manager installation (READ-ONLY copy; NEVER deletes source!)
$targetDb = Join-Path $DataDir "smbm-lab.sqlite"
if (-not [string]::IsNullOrWhiteSpace($MigrateFromDir) -and (Test-Path $MigrateFromDir)) {
    $srcDb1 = Join-Path $MigrateFromDir "database\smbm-lab.sqlite"
    $srcDb2 = Join-Path $MigrateFromDir "smbm-lab.sqlite"
    $srcDb = if (Test-Path $srcDb1) { $srcDb1 } elseif (Test-Path $srcDb2) { $srcDb2 } else { $null }

    if ($srcDb -and (-not (Test-Path $targetDb))) {
        Copy-Item -Path $srcDb -Destination $targetDb -Force
        foreach ($side in @("-wal", "-shm")) {
            if (Test-Path ($srcDb + $side)) {
                Copy-Item -Path ($srcDb + $side) -Destination ($targetDb + $side) -Force
            }
        }
        Write-Host "Migrated SQLite database from $srcDb to $targetDb (source untouched)."
    }

    $srcCert1 = Join-Path $MigrateFromDir "backend\certs"
    $srcCert2 = Join-Path $MigrateFromDir "certs"
    $srcCertDir = if (Test-Path $srcCert1) { $srcCert1 } elseif (Test-Path $srcCert2) { $srcCert2 } else { $null }
    if ($srcCertDir) {
        Get-ChildItem -Path $srcCertDir -File | ForEach-Object {
            $dst = Join-Path $CertDir $_.Name
            if (-not (Test-Path $dst)) {
                Copy-Item -Path $_.FullName -Destination $dst -Force
            }
        }
        Write-Host "Migrated TLS certificates and keys from $srcCertDir to $CertDir (source untouched)."
    }
}

# Auto-detect LAN IP if not provided
if ([string]::IsNullOrWhiteSpace($LanIp)) {
    $detected = Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { $_.IPAddress -notlike "127.*" -and $_.IPAddress -notlike "169.254.*" -and $_.PrefixOrigin -ne "WellKnown" } |
        Select-Object -First 1 -ExpandProperty IPAddress
    $LanIp = if ($detected) { $detected } else { "127.0.0.1" }
}

# Preserve existing config values on repair if port/IP omitted
if ($RepairOnly -and (Test-Path $ConfigPath)) {
    $oldCfg = Get-Content -Raw $ConfigPath | ConvertFrom-Json
    if ($oldCfg.lanIp) { $LanIp = $oldCfg.lanIp }
    if ($oldCfg.port) { $Port = [int]$oldCfg.port }
}

$publicUrl = "https://${LanIp}:${Port}"
$cfgObj = [ordered]@{
    nodeExePath       = Join-Path $InstallDir "runtime\node.exe"
    backendScriptPath = Join-Path $InstallDir "app\backend\src\server.mjs"
    workingDir        = Join-Path $InstallDir "app\backend"
    host              = $LanIp
    lanIp             = $LanIp
    port              = $Port
    publicServerUrl   = $publicUrl
    dbPath            = $targetDb
    certDir           = $CertDir
    backupDir         = $BackupDir
    updatesDir        = $UpdatesDir
    softwareRepoDir   = $SoftwareRepoDir
    sharedFilesDir    = $SharedFilesDir
    collectedWorkDir  = $CollectedWorkDir
    staticDistDir     = Join-Path $InstallDir "app\admin-dashboard\dist"
    clientExePath     = Join-Path $InstallDir "app\client-installers\SMBM-Lab-Client.exe"
    logDir            = $LogDir
    allowedOrigins    = "${publicUrl},https://127.0.0.1:${Port},https://localhost:${Port}"
}
$cfgObj | ConvertTo-Json -Depth 4 | Set-Content -Path $ConfigPath -Encoding UTF8

# Also create Desktop shortcut pointing to the HTTPS LAN dashboard
$desktopPath = [Environment]::GetFolderPath("CommonDesktopDirectory")
$urlShortcut = Join-Path $desktopPath "SMBM Lab Manager.url"
@"
[InternetShortcut]
URL=$publicUrl/
IconIndex=0
"@ | Set-Content -Path $urlShortcut -Encoding ASCII

# Register / update automatic Windows Service using least-privileged virtual service account
# NT SERVICE\SMBMLabAdminService has NO OS admin rights, NO password, and scoped NTFS ACLs only.
if (-not $existingSvc) {
    & sc.exe create $ServiceName binPath= "`"$ServiceExe`"" start= auto DisplayName= $DisplayName obj= $ServiceAccount
    if ($LASTEXITCODE -ne 0) { throw "sc.exe create failed with exit code $LASTEXITCODE" }
    & sc.exe description $ServiceName "Runs SMBM Lab Manager HTTPS Admin Server and Dashboard on port $Port under least-privileged virtual service account with automatic crash recovery." | Out-Null
} else {
    & sc.exe config $ServiceName binPath= "`"$ServiceExe`"" start= auto DisplayName= $DisplayName obj= $ServiceAccount
    if ($LASTEXITCODE -ne 0) { throw "sc.exe config failed with exit code $LASTEXITCODE" }
}

# Enable dedicated per-service SID so NTFS ACLs bind directly to NT SERVICE\SMBMLabAdminService
& sc.exe sidtype $ServiceName unrestricted | Out-Null

# Apply least-privileged NTFS ACLs (read-only binaries & config; modify strictly inside data/certs/backups/logs)
try {
    & icacls $DataRoot /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "${ServiceAccount}:(RX)" | Out-Null
    & icacls $ConfigDir /grant:r "${ServiceAccount}:(OI)(CI)RX" | Out-Null
    foreach ($rwDir in @($DataDir, $CertDir, $BackupDir, $UpdatesDir, $SoftwareRepoDir, $SharedFilesDir, $CollectedWorkDir, $LogDir)) {
        & icacls $rwDir /grant:r "${ServiceAccount}:(OI)(CI)M" | Out-Null
    }
    & icacls $InstallDir /grant "${ServiceAccount}:(OI)(CI)RX" | Out-Null
    Write-Host "Applied least-privileged NTFS ACLs for $ServiceAccount."
} catch {
    Write-Warning "Could not apply scoped ACLs for ${ServiceAccount}: $_"
}

# Configure Windows SCM automatic crash recovery (restart after 5s, 10s, 30s)
& sc.exe failure $ServiceName reset= 86400 actions= restart/5000/restart/10000/restart/30000 | Out-Null
& sc.exe failureflag $ServiceName 1 | Out-Null

# Optional Windows Firewall inbound rule (only when explicitly requested by Admin)
if ($CreateFirewallRule) {
    $ruleName = "SMBM Lab Manager HTTPS ($Port)"
    Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue | Remove-NetFirewallRule -ErrorAction SilentlyContinue
    New-NetFirewallRule -DisplayName $ruleName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -Profile Private,Domain -Description "Allow authorized school LAN computers and Lab Admin browsers to reach SMBM Lab Manager over HTTPS." | Out-Null
    Write-Host "Added Windows Firewall rule for TCP port $Port (Private, Domain)."
}

# Start service and wait briefly for TLS certificate generation
Start-Service -Name $ServiceName
Start-Sleep -Seconds 3

$certPem = Join-Path $CertDir "server-cert.pem"
$publicCrt = Join-Path $DataRoot "SMBM-Lab-Server-CA.crt"
for ($i = 0; $i -lt 10; $i++) {
    if (Test-Path $certPem) { break }
    Start-Sleep -Milliseconds 500
}

if (Test-Path $certPem) {
    Copy-Item -Path $certPem -Destination $publicCrt -Force
    if ($TrustCertLocally) {
        Import-Certificate -FilePath $publicCrt -CertStoreLocation "Cert:\LocalMachine\Root" | Out-Null
        Write-Host "Trusted SMBM Lab Server certificate in LocalMachine\Root store."
    }
}

Write-Host "SMBM Lab Admin Service configured and started at $publicUrl"
try { Stop-Transcript | Out-Null } catch {}
