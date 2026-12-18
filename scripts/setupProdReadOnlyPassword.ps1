<#
.SYNOPSIS
  M05.4.1D — Zero-Disclosure Password & PostgreSQL SCRAM-SHA-256 Verifier Setup
  for role `tozon_marketing_readonly` on Production CRM `yeslzrrcwgcqfxhgbrqk`.
  - Generates a 36-char CSPRNG URL-safe password in memory.
  - Saves password encrypted with Windows DPAPI (current user only) outside Git in D:\TOZON_SECRETS\.
  - Computes PostgreSQL SCRAM-SHA-256 verifier via Node.js crypto (PBKDF2-HMAC-SHA256, 4096 iters).
  - Copies `ALTER ROLE tozon_marketing_readonly WITH PASSWORD 'SCRAM-SHA-256$...';` directly to Clipboard.
  - NEVER prints the password or verifier to console, logs, or Git.
#>
[CmdletBinding()]
param(
  [string]$SecretDir = 'D:\TOZON_SECRETS',
  [string]$RoleName = 'tozon_marketing_readonly',
  [string]$ProjectRef = 'yeslzrrcwgcqfxhgbrqk'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if ($RoleName -ne 'tozon_marketing_readonly') {
  throw 'FATAL_ROLE_GUARD: This script is restricted exclusively to role tozon_marketing_readonly.'
}
if ($ProjectRef -ne 'yeslzrrcwgcqfxhgbrqk') {
  throw 'FATAL_PROJECT_GUARD: Target project must be yeslzrrcwgcqfxhgbrqk.'
}

if (-not (Test-Path -LiteralPath $SecretDir)) {
  New-Item -ItemType Directory -Path $SecretDir -Force | Out-Null
}
$credFile = Join-Path $SecretDir 'prod_marketing_readonly_cred.dpapi.xml'

# Generate 36-char CSPRNG URL-safe strong password (no URL-encoding ambiguity, >210 bits entropy)
$alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789-_'
$rng = [System.Security.Cryptography.RNGCryptoServiceProvider]::new()
$bytes = New-Object byte[] 36
$rng.GetBytes($bytes)
$rng.Dispose()
$chars = for ($i = 0; $i -lt 36; $i++) { $alphabet[$bytes[$i] % $alphabet.Length] }
$plainPw = -join $chars

$secPw = $null
$verifier = $null
try {
  # Save DPAPI-encrypted credential (bound to current Windows user + machine) strictly outside Git
  $secPw = ConvertTo-SecureString -String $plainPw -AsPlainText -Force
  $credObj = [PSCustomObject]@{
    ProjectRef = $ProjectRef
    RoleName   = $RoleName
    CreatedUtc = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')
    Encrypted  = (ConvertFrom-SecureString -SecureString $secPw)
  }
  $credObj | Export-Clixml -LiteralPath $credFile -Force

  # Build PostgreSQL SCRAM-SHA-256 verifier via stdin (never CLI args!)
  $nodeScript = Join-Path $PSScriptRoot 'generateScramVerifier.mjs'
  $psi = New-Object System.Diagnostics.ProcessStartInfo
  $psi.FileName = 'node'
  $psi.Arguments = ('"{0}"' -f $nodeScript)
  $psi.RedirectStandardInput = $true
  $psi.RedirectStandardOutput = $true
  $psi.RedirectStandardError = $true
  $psi.UseShellExecute = $false
  $psi.CreateNoWindow = $true

  $proc = [System.Diagnostics.Process]::Start($psi)
  $proc.StandardInput.Write($plainPw)
  $proc.StandardInput.Close()
  $verifier = $proc.StandardOutput.ReadToEnd().Trim()
  $errText = $proc.StandardError.ReadToEnd().Trim()
  $proc.WaitForExit()

  if ($proc.ExitCode -ne 0 -or -not ($verifier -match '^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$')) {
    throw ("SCRAM_GENERATION_FAILED: {0}" -f $errText)
  }

  $sqlForClipboard = ("ALTER ROLE {0} WITH PASSWORD '{1}';" -f $RoleName, $verifier)
  Set-Clipboard -Value $sqlForClipboard
}
finally {
  $plainPw = $null
  $verifier = $null
  $sqlForClipboard = $null
  [System.GC]::Collect()
}

Write-Host '=== SECURE CREDENTIAL GENERATED (ZERO DISCLOSURE) ===' -ForegroundColor Green
Write-Host ("Role:            {0}" -f $RoleName)
Write-Host ("Target Project:  {0}" -f $ProjectRef)
Write-Host ("DPAPI Vault:     {0}" -f $credFile)
Write-Host 'SCRAM-SHA-256:   VALID (format verified, NOT printed to console)'
Write-Host 'Clipboard:       ALTER ROLE SQL copied to clipboard.' -ForegroundColor Cyan
Write-Host ''
Write-Host 'NEXT STEPS:' -ForegroundColor Yellow
Write-Host '1. Open Supabase Dashboard -> tozon-crm (yeslzrrcwgcqfxhgbrqk) -> SQL Editor.'
Write-Host '2. Paste (Ctrl+V) and Run the ALTER ROLE statement.'
Write-Host '3. Clear clipboard afterwards: cmd.exe /c "type nul | clip"'
Write-Host '4. Run live verification: powershell -ExecutionPolicy Bypass -File .\scripts\verifyProdReadOnlyConnection.ps1'
