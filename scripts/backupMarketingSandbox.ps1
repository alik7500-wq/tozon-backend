<#
.SYNOPSIS
  M05.3.4 — Zero-Secret Local Logical Backup for TOZON Marketing Sandbox (sxhbruwgjaeoritzpmkh).
  Uses PostgreSQL pg_dump over Session Pooler (port 5432) and saves strictly OUTSIDE Git repositories.
  Automatically computes SHA256 and runs isolated local PGlite restore validation.
#>
[CmdletBinding()]
param(
  [string]$BackupDir = 'D:\TOZON_BACKUPS\MARKETING_SANDBOX',
  [string]$PgDumpPath = 'C:\Program Files\PostgreSQL\16\bin\pg_dump.exe',
  [string]$HostName = 'aws-1-eu-central-1.pooler.supabase.com',
  [int]$Port = 5432,
  [string]$Database = 'postgres',
  [string]$Username = 'postgres.sxhbruwgjaeoritzpmkh'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

# Fail-closed guard against Production CRM or POPUTKI.ONLINE
$combinedTarget = "$HostName $Username $Database".ToLowerInvariant()
if ($combinedTarget -match 'yeslzrrcwgcqfxhgbrqk' -or $combinedTarget -match 'poputki') {
  throw 'FATAL_SANDBOX_GUARD: Refusing to connect to Production CRM or POPUTKI.ONLINE.'
}
if ($Username -notmatch 'sxhbruwgjaeoritzpmkh') {
  throw 'FATAL_SANDBOX_GUARD: Only Marketing Sandbox project sxhbruwgjaeoritzpmkh is permitted.'
}

if (-not (Test-Path $PgDumpPath)) {
  throw "pg_dump not found at '$PgDumpPath'. Install PostgreSQL 16+ client tools or pass -PgDumpPath."
}
if (-not (Test-Path $BackupDir)) {
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss')
$outFile = Join-Path $BackupDir "tozon_marketing_sandbox_sxhbruwgjaeoritzpmkh_${stamp}Z.sql"
$shaFile = "$outFile.sha256"

Write-Host "Target: $HostName:$Port / $Database (user=$Username, SSL=require)" -ForegroundColor Cyan
Write-Host "Output: $outFile" -ForegroundColor Cyan

$secPw = Read-Host -AsSecureString 'Enter Marketing Sandbox DB password (input hidden)'
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)
try {
  $plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  if ([string]::IsNullOrWhiteSpace($plainPw)) {
    throw 'Empty password provided. Aborting.'
  }

  $env:PGPASSWORD = $plainPw
  $env:PGSSLMODE = 'require'

  & $PgDumpPath `
    --host=$HostName `
    --port=$Port `
    --username=$Username `
    --dbname=$Database `
    --schema=public `
    --format=plain `
    --encoding=UTF8 `
    --inserts `
    --no-owner `
    --file=$outFile

  if ($LASTEXITCODE -ne 0) {
    throw "pg_dump exited with code $LASTEXITCODE. If server is newer than local pg_dump, use PostgreSQL 17 pg_dump or Supabase CLI."
  }
}
finally {
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  $plainPw = $null
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
}

if (-not (Test-Path $outFile)) {
  throw "Backup file was not created: $outFile"
}

$item = Get-Item $outFile
$sha256 = (Get-FileHash -Path $outFile -Algorithm SHA256).Hash.ToLowerInvariant()
"$sha256  $($item.Name)" | Set-Content -Path $shaFile -Encoding ascii

Write-Host ''
Write-Host '=== BACKUP CREATED (OUTSIDE GIT) ===' -ForegroundColor Green
Write-Host "File:   $($item.FullName)"
Write-Host "Size:   $($item.Length) bytes ($([Math]::Round($item.Length / 1KB, 2)) KB)"
Write-Host "SHA256: $sha256"
Write-Host "HashFile: $shaFile"
Write-Host ''
Write-Host 'Running isolated local restore validation (PGlite, zero cloud impact)...' -ForegroundColor Cyan

$verifyScript = Join-Path $PSScriptRoot 'verifySandboxBackupRestore.mjs'
& node $verifyScript $outFile
if ($LASTEXITCODE -ne 0) {
  throw "Restore validation failed with exit code $LASTEXITCODE"
}
