param(
    [switch]$SkipFrontendBuild
)

$ErrorActionPreference = "Stop"

$InstallersDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectRoot = Split-Path -Parent $InstallersDir
$OutputDir = Join-Path $InstallersDir "output"
$StageDir = Join-Path $InstallersDir "stage-admin"
$DashDir = Join-Path $ProjectRoot "admin-dashboard"
$BackendDir = Join-Path $ProjectRoot "backend"
$ServiceCs = Join-Path $ProjectRoot "admin-service\AdminServiceProgram.cs"
$ServiceExe = Join-Path $OutputDir "SMBM-Lab-Admin-Service.exe"
$AdminUpdaterCs = Join-Path $ProjectRoot "admin-service\AdminUpdaterProgram.cs"
$SharedEd25519Cs = Join-Path $ProjectRoot "windows-client\updater\Ed25519Verifier.cs"
$AdminUpdaterExe = Join-Path $OutputDir "SMBM-Lab-Admin-Updater.exe"
$IssFile = Join-Path $InstallersDir "SMBM-Lab-Admin-Setup.iss"
$SetupExe = Join-Path $OutputDir "SMBM-Lab-Admin-Setup.exe"

New-Item -ItemType Directory -Force -Path $OutputDir | Out-Null

# 1. Build React frontend for production (same-origin HTTPS API)
if (-not $SkipFrontendBuild) {
    Write-Host "[1/5] Building React frontend for production..."
    Push-Location $DashDir
    try {
        npm run build
        if ($LASTEXITCODE -ne 0) { throw "Frontend production build failed." }
    } finally {
        Pop-Location
    }
} else {
    Write-Host "[1/5] Using existing admin-dashboard\dist production build."
}

$DistIndex = Join-Path $DashDir "dist\index.html"
if (-not (Test-Path $DistIndex)) {
    throw "Production frontend build not found at $DistIndex"
}

# 2. Compile Admin Windows Service supervisor & dedicated Admin Server Auto-Updater
Write-Host "[2/5] Compiling SMBM-Lab-Admin-Service.exe and SMBM-Lab-Admin-Updater.exe..."
$Csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $Csc)) { throw ".NET Framework C# compiler not found at $Csc" }
& $Csc /nologo /target:exe /optimize+ /out:$ServiceExe /r:System.dll /r:System.ServiceProcess.dll $ServiceCs
if ($LASTEXITCODE -ne 0) { throw "Failed to compile SMBM-Lab-Admin-Service.exe" }
& $Csc /nologo /target:exe /optimize+ /out:$AdminUpdaterExe /r:System.dll /r:System.Core.dll /r:System.Numerics.dll /r:System.Security.dll /r:System.ServiceProcess.dll $SharedEd25519Cs $AdminUpdaterCs
if ($LASTEXITCODE -ne 0) { throw "Failed to compile SMBM-Lab-Admin-Updater.exe" }

# 3. Stage bundled runtime, backend, frontend dist, and client installers
Write-Host "[3/5] Staging production runtime and application files..."
if (Test-Path $StageDir) { Remove-Item -Recurse -Force $StageDir }
New-Item -ItemType Directory -Force -Path (Join-Path $StageDir "runtime"), (Join-Path $StageDir "app\backend"), (Join-Path $StageDir "app\admin-dashboard\dist"), (Join-Path $StageDir "app\client-installers") | Out-Null

$NodeExe = (Get-Command node).Source
Copy-Item -Path $NodeExe -Destination (Join-Path $StageDir "runtime\node.exe") -Force

# Copy ONLY backend code & package.json (NEVER copy live certs, .env, or live SQLite DB!)
Copy-Item -Path (Join-Path $BackendDir "package.json") -Destination (Join-Path $StageDir "app\backend\package.json") -Force
Copy-Item -Path (Join-Path $BackendDir "src") -Destination (Join-Path $StageDir "app\backend\src") -Recurse -Force

# Copy production frontend build
Copy-Item -Path (Join-Path $DashDir "dist\*") -Destination (Join-Path $StageDir "app\admin-dashboard\dist") -Recurse -Force

# Copy existing student client installers if built
foreach ($bin in @("SMBM-Lab-Setup.exe", "SMBM-Lab-Client.exe", "SMBM-Lab-Service.exe", "SMBM-Lab-Tray.exe", "SMBM-Lab-Updater.exe")) {
    $srcBin = Join-Path $OutputDir $bin
    if (Test-Path $srcBin) {
        Copy-Item -Path $srcBin -Destination (Join-Path $StageDir "app\client-installers\$bin") -Force
    }
}

# 4. Compile Inno Setup 6 installer
Write-Host "[4/5] Compiling SMBM-Lab-Admin-Setup.exe with Inno Setup 6..."
$IsccCandidates = @(
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe"
)
$Iscc = $IsccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $Iscc) { throw "Inno Setup 6 compiler (ISCC.exe) not found." }

& $Iscc $IssFile
if ($LASTEXITCODE -ne 0) { throw "Inno Setup compilation failed." }

# 5. Clean up staging directory & print summary
Write-Host "[5/5] Verifying installer output..."
Remove-Item -Recurse -Force $StageDir -ErrorAction SilentlyContinue

if (-not (Test-Path $SetupExe)) { throw "Expected installer missing at $SetupExe" }
$Info = Get-Item $SetupExe
$Hash = (Get-FileHash -Path $SetupExe -Algorithm SHA256).Hash
Write-Host ""
Write-Host "=========================================================="
Write-Host " SMBM-Lab-Admin-Setup.exe BUILT SUCCESSFULLY"
Write-Host "=========================================================="
Write-Host " Path   : $($Info.FullName)"
Write-Host " Size   : $($Info.Length) bytes ($([Math]::Round($Info.Length / 1MB, 2)) MB)"
Write-Host " SHA256 : $Hash"
Write-Host "=========================================================="
