$ErrorActionPreference = "Stop"

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$projectRoot = Split-Path -Parent $scriptDir
$outDir = Join-Path $projectRoot "installers\output"

New-Item -ItemType Directory -Force -Path $outDir | Out-Null

$clientExe = Join-Path $outDir "SMBM-Lab-Client.exe"
$serviceExe = Join-Path $outDir "SMBM-Lab-Service.exe"
$trayExe = Join-Path $outDir "SMBM-Lab-Tray.exe"
$updaterExe = Join-Path $outDir "SMBM-Lab-Updater.exe"

$hasNet8Sdk = $false
try {
    $sdks = & dotnet --list-sdks 2>$null
    if ($sdks -and ($sdks | Where-Object { $_ -match '^8\.' })) {
        $hasNet8Sdk = $true
    }
} catch {}

if ($hasNet8Sdk) {
    Write-Host "Building SMBM Lab executables with .NET 8 SDK..." -ForegroundColor Cyan
    & dotnet publish (Join-Path $scriptDir "SMBM.LabClient.csproj") -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o $outDir
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & dotnet publish (Join-Path $scriptDir "service\SMBM.LabService.csproj") -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o $outDir
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & dotnet publish (Join-Path $scriptDir "tray\SMBM.LabTray.csproj") -c Release -r win-x64 --self-contained false -p:PublishSingleFile=true -o $outDir
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
} else {
    $csc = "C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    if (-not (Test-Path $csc)) {
        Write-Error "Neither .NET 8 SDK nor Windows Framework csc.exe was found."
        exit 1
    }
    Write-Host ".NET 8 SDK not found. Building with Windows Framework csc.exe (net4x target)..." -ForegroundColor Yellow

    # 1. Standalone Enrollment Client (preserved backward compatibility)
    $clientSources = Get-ChildItem (Join-Path $scriptDir "src") -Filter "*.cs" | ForEach-Object { $_.FullName }
    & $csc /nologo /target:winexe /optimize+ /platform:anycpu /out:$clientExe `
        /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll `
        /reference:System.Windows.Forms.dll /reference:System.Security.dll `
        $clientSources
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    # 2. Background Windows Service (ServiceBase + DPAPI + Named Pipe IPC + safe AccountManagement)
    $sharedCore = @(
        (Join-Path $scriptDir "src\JsonUtil.cs"),
        (Join-Path $scriptDir "src\DeviceIdentity.cs"),
        (Join-Path $scriptDir "src\ConfigStore.cs"),
        (Join-Path $scriptDir "src\ApiClient.cs")
    )
    $svcSources = Get-ChildItem (Join-Path $scriptDir "service") -Filter "*.cs" | ForEach-Object { $_.FullName }
    & $csc /nologo /target:exe /optimize+ /platform:anycpu /out:$serviceExe `
        /reference:System.dll /reference:System.Core.dll /reference:System.Security.dll `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
        /reference:System.ServiceProcess.dll /reference:System.DirectoryServices.AccountManagement.dll `
        $sharedCore $svcSources
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    # 3. Visible System Tray UI
    $traySources = @(
        (Join-Path $scriptDir "src\JsonUtil.cs"),
        (Join-Path $scriptDir "tray\TrayApp.cs")
    )
    & $csc /nologo /target:winexe /optimize+ /platform:anycpu /out:$trayExe `
        /reference:System.dll /reference:System.Core.dll /reference:System.Drawing.dll `
        /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll `
        /reference:System.Windows.Forms.dll `
        $traySources
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

    # 4. Dedicated Student Client Auto-Updater (v1.1.0, Ed25519 + SHA-256 + Auto-Rollback)
    $updaterSources = @(
        (Join-Path $scriptDir "src\JsonUtil.cs"),
        (Join-Path $scriptDir "src\DeviceIdentity.cs"),
        (Join-Path $scriptDir "src\ConfigStore.cs"),
        (Join-Path $scriptDir "src\ApiClient.cs"),
        (Join-Path $scriptDir "updater\Ed25519Verifier.cs"),
        (Join-Path $scriptDir "updater\UpdaterProgram.cs")
    )
    & $csc /nologo /target:exe /optimize+ /platform:anycpu /out:$updaterExe `
        /reference:System.dll /reference:System.Core.dll /reference:System.Numerics.dll `
        /reference:System.Security.dll /reference:System.ServiceProcess.dll `
        $updaterSources
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

Write-Host ""
Write-Host "Build succeeded!" -ForegroundColor Green
foreach ($exe in @($clientExe, $serviceExe, $trayExe, $updaterExe)) {
    if (Test-Path $exe) {
        $h = (Get-FileHash $exe -Algorithm SHA256).Hash
        $s = (Get-Item $exe).Length
        Write-Host ("  {0} ({1} bytes) SHA256: {2}" -f (Split-Path -Leaf $exe), $s, $h)
    }
}
