param(
    [string]$CertPath = ""
)

$ErrorActionPreference = "Stop"

if ([string]::IsNullOrWhiteSpace($CertPath)) {
    $candidates = @(
        (Join-Path $env:ProgramData "SMBM Lab Admin\SMBM-Lab-Server-CA.crt"),
        (Join-Path $env:ProgramData "SMBM Lab Admin\certs\server-cert.pem")
    )
    $CertPath = $candidates | Where-Object { Test-Path $_ } | Select-Object -First 1
}

if (-not $CertPath -or -not (Test-Path $CertPath)) {
    Write-Error "Server public certificate not found. Provide -CertPath <path-to-SMBM-Lab-Server-CA.crt>."
    exit 1
}

Write-Host "Importing SMBM Lab Manager public certificate (no private key) into Trusted Root Certification Authorities..."
$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($CertPath)
Write-Host "Subject   : $($cert.Subject)"
Write-Host "Thumbprint: $($cert.Thumbprint)"
Write-Host "Expires   : $($cert.NotAfter)"

Import-Certificate -FilePath $CertPath -CertStoreLocation "Cert:\LocalMachine\Root" | Out-Null
Write-Host "Certificate trusted successfully. Restart browsers to apply."
