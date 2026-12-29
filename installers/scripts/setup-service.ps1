param(
    [Parameter(Mandatory = $true)][string]$InstallDir,
    [string]$DataDir = "C:\ProgramData\SMBM Lab Manager",
    [string]$ServerUrl = "",
    [string]$ComputerName = "",
    [string]$CertPin = "",
    [string]$EnrollmentCode = "",
    [string]$EnrollmentCodeFile = "",
    [string]$BatchId = "",
    [string]$BatchTokenFile = "",
    [string]$TrustedPublishersFile = "",
    [string]$PilotUserConfigPath = "",
    [switch]$IsolatedTestMode,
    [switch]$SimulateFailureAfterBackup
)

$ErrorActionPreference = "Stop"
$serviceName = "SMBMLabClientService"
$displayName = "SMBM Lab Manager Client Service"
$logPath = Join-Path $DataDir "install.log"
$backupDir = Join-Path $InstallDir "rollback-backup"
$configPath = Join-Path $DataDir "device-config.json"

function Write-InstallLog {
    param([string]$Message, [string]$Level = "INFO")
    try {
        New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
        $line = "{0} [{1}] {2}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss"), $Level, $Message
        Add-Content -Path $logPath -Value $line -Encoding UTF8
    } catch {}
    Write-Output $Message
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

$isUpgrade = Test-Path $configPath
$didBackupConfig = $false
$createdService = $false

try {
    Write-InstallLog "Starting SMBM Lab setup configuration (Upgrade=$isUpgrade, IsolatedTestMode=$IsolatedTestMode)."

    # 1. Back up existing enrollment config & managed-accounts ledger before any changes (supports rollback)
    if (Test-Path $configPath) {
        Copy-Item -Force $configPath (Join-Path $backupDir "device-config.json.bak")
        $didBackupConfig = $true
        Write-InstallLog "Backed up existing device-config.json for rollback safety."
    }
    $ledgerPath = Join-Path $DataDir "managed-accounts.json"
    if (Test-Path $ledgerPath) {
        Copy-Item -Force $ledgerPath (Join-Path $backupDir "managed-accounts.json.bak")
        Write-InstallLog "Backed up existing managed-accounts.json (never deleted)."
    }
    $trustedPubPath = Join-Path $DataDir "trusted-publishers.json"
    if (Test-Path $trustedPubPath) {
        Copy-Item -Force $trustedPubPath (Join-Path $backupDir "trusted-publishers.json.bak")
        Write-InstallLog "Backed up existing trusted-publishers.json."
    }

    # 2. Restrict DataDir NTFS ACL to SYSTEM + Administrators only (skip in isolated test mode)
    if (-not $IsolatedTestMode) {
        & icacls $DataDir /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F" | Out-Null
        if ($LASTEXITCODE -ne 0) {
            throw "Failed to apply restrictive NTFS ACL to $DataDir (exit $LASTEXITCODE)."
        }
        Write-InstallLog "Applied restrictive NTFS ACL (SYSTEM + Administrators only) on $DataDir."
    } else {
        Write-InstallLog "Isolated test mode: skipped icacls/SCM/HKLM mutations."
    }

    # 3. Preserve existing approved enrollment OR migrate standalone pilot config OR perform new enrollment
    if ([string]::IsNullOrWhiteSpace($EnrollmentCode) -and -not [string]::IsNullOrWhiteSpace($EnrollmentCodeFile) -and (Test-Path $EnrollmentCodeFile)) {
        try {
            $EnrollmentCode = (Get-Content -Raw -Path $EnrollmentCodeFile -Encoding UTF8).Trim()
        } finally {
            Remove-Item -Force -Path $EnrollmentCodeFile -ErrorAction SilentlyContinue
        }
    }
    $hasEnrollmentCode = -not [string]::IsNullOrWhiteSpace($EnrollmentCode)
    $batchToken = ""
    if (-not [string]::IsNullOrWhiteSpace($BatchTokenFile) -and (Test-Path $BatchTokenFile)) {
        try {
            $batchToken = (Get-Content -Raw -Path $BatchTokenFile -Encoding UTF8).Trim()
        } finally {
            Remove-Item -Force -Path $BatchTokenFile -ErrorAction SilentlyContinue
        }
    }
    $hasBatchToken = (-not [string]::IsNullOrWhiteSpace($BatchId)) -and (-not [string]::IsNullOrWhiteSpace($batchToken))
    if ($isUpgrade -and -not $hasEnrollmentCode) {
        $batchToken = ""
        Write-InstallLog "Preserving existing approved enrollment in $configPath (upgrade mode)."
    } elseif (-not $isUpgrade -and -not [string]::IsNullOrWhiteSpace($PilotUserConfigPath) -and (Test-Path $PilotUserConfigPath) -and -not $hasEnrollmentCode) {
        $svcExe = Join-Path $InstallDir "SMBM-Lab-Service.exe"
        if (-not $IsolatedTestMode -and (Test-Path $svcExe)) {
            & $svcExe --migrate-from $PilotUserConfigPath
            if ($LASTEXITCODE -ne 0) {
                throw "Failed to migrate existing pilot enrollment from $PilotUserConfigPath."
            }
            Write-InstallLog "Migrated existing pilot enrollment to LocalMachine DPAPI store (Dry-Run Safe Mode enforced)."
        } else {
            Copy-Item -Force $PilotUserConfigPath $configPath
            Write-InstallLog "Isolated test mode: copied existing pilot config to simulate migration."
        }
    } elseif ($hasEnrollmentCode) {
        if ([string]::IsNullOrWhiteSpace($ServerUrl) -or -not $ServerUrl.StartsWith("https://")) {
            throw "HTTPS Server Address is required when enrolling with a one-time code."
        }
        if ([string]::IsNullOrWhiteSpace($ComputerName)) {
            $ComputerName = $env:COMPUTERNAME
        }
        $clientExe = Join-Path $InstallDir "SMBM-Lab-Client.exe"
        if (-not (Test-Path $clientExe)) {
            throw "SMBM-Lab-Client.exe not found at $clientExe."
        }
        Write-InstallLog "Submitting authenticated enrollment for $ComputerName to $ServerUrl (code passed via stdin, never logged)."
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $clientExe
        $psi.Arguments = "--enroll-machine-stdin `"$ServerUrl`" `"$CertPin`" `"$ComputerName`" `"$configPath`""
        $psi.UseShellExecute = $false
        $psi.RedirectStandardInput = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true

        $proc = [System.Diagnostics.Process]::Start($psi)
        $proc.StandardInput.WriteLine($EnrollmentCode)
        $proc.StandardInput.Close()
        # Clear local code variable immediately
        $EnrollmentCode = ""

        $stdOut = $proc.StandardOutput.ReadToEnd()
        $stdErr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        $exit = $proc.ExitCode
        if ($exit -ne 0) {
            throw "Enrollment failed (exit $exit): $stdErr $stdOut"
        }
        Write-InstallLog "Enrollment submitted successfully over verified TLS (live account provisioning remains DISABLED)."
    } elseif ($hasBatchToken) {
        if ([string]::IsNullOrWhiteSpace($ServerUrl) -or -not $ServerUrl.StartsWith("https://")) {
            $batchToken = ""
            throw "HTTPS Server Address is required for bulk enrollment."
        }
        if ([string]::IsNullOrWhiteSpace($ComputerName)) {
            $ComputerName = $env:COMPUTERNAME
        }
        $clientExe = Join-Path $InstallDir "SMBM-Lab-Client.exe"
        if (-not (Test-Path $clientExe)) {
            $batchToken = ""
            throw "SMBM-Lab-Client.exe not found at $clientExe."
        }
        Write-InstallLog "Submitting bulk enrollment for $ComputerName (batch $BatchId) to $ServerUrl (token passed via stdin, never logged)."
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $clientExe
        $psi.Arguments = "--enroll-bulk-stdin `"$ServerUrl`" `"$CertPin`" `"$BatchId`" `"$ComputerName`" `"$configPath`""
        $psi.UseShellExecute = $false
        $psi.RedirectStandardInput = $true
        $psi.RedirectStandardOutput = $true
        $psi.RedirectStandardError = $true
        $psi.CreateNoWindow = $true

        $proc = [System.Diagnostics.Process]::Start($psi)
        $proc.StandardInput.WriteLine($batchToken)
        $proc.StandardInput.Close()
        $batchToken = ""

        $stdOut = $proc.StandardOutput.ReadToEnd()
        $stdErr = $proc.StandardError.ReadToEnd()
        $proc.WaitForExit()
        $exit = $proc.ExitCode
        if ($exit -ne 0) {
            throw "Bulk enrollment failed (exit $exit): $stdErr $stdOut"
        }
        Write-InstallLog "Bulk enrollment request submitted over verified TLS (pending admin approval; live account provisioning DISABLED)."
    } else {
        Write-InstallLog "No enrollment code provided; service installed awaiting enrollment via SMBM-Lab-Client.exe."
    }

    if ($SimulateFailureAfterBackup) {
        throw "Simulated post-config failure to verify rollback."
    }

    # 3b. Merge verified trusted publisher Ed25519 PUBLIC keys (NEVER accept private keys, preserve existing keys on upgrade!)
    if (-not [string]::IsNullOrWhiteSpace($TrustedPublishersFile) -and (Test-Path $TrustedPublishersFile)) {
        $rawPubJson = Get-Content -Raw -Path $TrustedPublishersFile -Encoding UTF8
        if ($rawPubJson -match "PRIVATE KEY") {
            throw "SECURITY REJECTED: trusted-publishers.json must NEVER contain a private signing key."
        }
        $incomingObj = $rawPubJson | ConvertFrom-Json
        $mergedMap = @{}
        if (Test-Path $trustedPubPath) {
            $existingObj = (Get-Content -Raw -Path $trustedPubPath -Encoding UTF8) | ConvertFrom-Json
            foreach ($prop in $existingObj.PSObject.Properties) {
                $mergedMap[$prop.Name] = [string]$prop.Value
            }
        }
        $addedPubCount = 0
        foreach ($prop in $incomingObj.PSObject.Properties) {
            $pemVal = ([string]$prop.Value).Trim()
            if ($pemVal -match "BEGIN PUBLIC KEY" -and $pemVal -notmatch "PRIVATE KEY") {
                $mergedMap[$prop.Name] = $pemVal
                $addedPubCount++
            }
        }
        if ($addedPubCount -gt 0) {
            $mergedMap | ConvertTo-Json -Depth 3 | Set-Content -Path $trustedPubPath -Encoding UTF8
            Write-InstallLog "Provisioned $addedPubCount trusted Ed25519 publisher PUBLIC key(s) into $trustedPubPath."
        } else {
            Write-InstallLog "No valid Ed25519 public keys found in $TrustedPublishersFile; skipped." "WARN"
        }
    }

    # 4. Install / update Windows Service with automatic startup & crash recovery
    if (-not $IsolatedTestMode) {
        $svcBin = Join-Path $InstallDir "SMBM-Lab-Service.exe"
        $trayBin = Join-Path $InstallDir "SMBM-Lab-Tray.exe"

        $existingSvc = Get-Service -Name $serviceName -ErrorAction SilentlyContinue
        if ($existingSvc) {
            Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
            Start-Sleep -Seconds 1
            & sc.exe config $serviceName binPath= "`"$svcBin`"" start= auto DisplayName= "$displayName" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "sc.exe config failed (exit $LASTEXITCODE)." }
            Write-InstallLog "Updated existing Windows Service $serviceName (auto-start)."
        } else {
            & sc.exe create $serviceName binPath= "`"$svcBin`"" start= auto obj= LocalSystem DisplayName= "$displayName" | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "sc.exe create failed (exit $LASTEXITCODE)." }
            $createdService = $true
            Write-InstallLog "Created Windows Service $serviceName (LocalSystem, Automatic)."
        }

        & sc.exe description $serviceName "Authenticated HTTPS connectivity and safe standard local account provisioning for SMBM LAB MANAGER." | Out-Null
        & sc.exe failure $serviceName reset= 86400 actions= restart/5000/restart/15000/restart/60000 | Out-Null

        # Auto-start visible system tray UI for interactive users
        New-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Run" -Name "SMBMLabTray" -Value "`"$trayBin`"" -PropertyType String -Force | Out-Null

        Start-Service -Name $serviceName
        Start-Sleep -Seconds 2
        $svcState = (Get-Service -Name $serviceName).Status
        if ($svcState -ne "Running") {
            throw "Windows Service $serviceName did not reach Running state (current: $svcState)."
        }
        Write-InstallLog "Started $serviceName successfully (Status=$svcState)."
    }

    Write-InstallLog "Setup configuration completed cleanly. Live Windows account provisioning remains DISABLED by default."
    exit 0
}
catch {
    Write-InstallLog ("ERROR: " + $_.Exception.Message) "ERROR"
    Write-InstallLog "Initiating rollback..." "WARN"

    if ($didBackupConfig -and (Test-Path (Join-Path $backupDir "device-config.json.bak"))) {
        Copy-Item -Force (Join-Path $backupDir "device-config.json.bak") $configPath
        Write-InstallLog "Rolled back device-config.json from backup." "WARN"
    }
    $ledgerBak = Join-Path $backupDir "managed-accounts.json.bak"
    if (Test-Path $ledgerBak) {
        Copy-Item -Force $ledgerBak (Join-Path $DataDir "managed-accounts.json")
        Write-InstallLog "Rolled back managed-accounts.json from backup." "WARN"
    }
    $pubBak = Join-Path $backupDir "trusted-publishers.json.bak"
    if (Test-Path $pubBak) {
        Copy-Item -Force $pubBak (Join-Path $DataDir "trusted-publishers.json")
        Write-InstallLog "Rolled back trusted-publishers.json from backup." "WARN"
    }
    if ($createdService -and -not $IsolatedTestMode) {
        Stop-Service -Name $serviceName -Force -ErrorAction SilentlyContinue
        & sc.exe delete $serviceName | Out-Null
        Write-InstallLog "Removed newly created service $serviceName during rollback." "WARN"
    }
    exit 1
}
