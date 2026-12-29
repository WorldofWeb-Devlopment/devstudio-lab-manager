$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $scriptDir
$outDir = Join-Path $scriptDir "output"
$setupExe = Join-Path $outDir "SMBM-Lab-Setup.exe"

# Ensure client, service, and tray binaries are built first
$buildClient = Join-Path $projectRoot "windows-client\build-client.ps1"
& powershell -NoProfile -ExecutionPolicy Bypass -File $buildClient
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Locate Inno Setup Compiler (ISCC.exe)
$isccCandidates = @(
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe",
    "C:\Program Files\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
)
$iscc = $isccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) {
    $cmd = Get-Command ISCC.exe -ErrorAction SilentlyContinue
    if ($cmd) { $iscc = $cmd.Source }
}
if (-not $iscc) {
    Write-Error "Inno Setup 6 compiler (ISCC.exe) not found. Install via: winget install JRSoftware.InnoSetup"
    exit 1
}

Write-Host "Compiling SMBM-Lab-Setup.exe using $iscc..." -ForegroundColor Cyan
& $iscc (Join-Path $scriptDir "SMBM-Lab-Setup.iss")
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

if (-not (Test-Path $setupExe)) {
    Write-Error "Expected output not found: $setupExe"
    exit 1
}

$hash = (Get-FileHash $setupExe -Algorithm SHA256).Hash
$size = (Get-Item $setupExe).Length
Write-Host ""
Write-Host "Installer build succeeded!" -ForegroundColor Green
Write-Host "Output : $setupExe"
Write-Host "Size   : $size bytes"
Write-Host "SHA256 : $hash"
