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
$combinedTarget = ("{0} {1} {2}" -f $HostName, $Username, $Database).ToLowerInvariant()
if ($combinedTarget -match 'yeslzrrcwgcqfxhgbrqk' -or $combinedTarget -match 'poputki') {
  throw 'FATAL_SANDBOX_GUARD: Refusing to connect to Production CRM or POPUTKI.ONLINE.'
}
if ($Username -notmatch 'sxhbruwgjaeoritzpmkh') {
  throw 'FATAL_SANDBOX_GUARD: Only Marketing Sandbox project sxhbruwgjaeoritzpmkh is permitted.'
}

if (-not (Test-Path -LiteralPath $PgDumpPath)) {
  throw ("pg_dump not found at '{0}'. Install PostgreSQL 16+ client tools or pass -PgDumpPath." -f $PgDumpPath)
}
if (-not (Test-Path -LiteralPath $BackupDir)) {
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss')
$outFile = Join-Path $BackupDir ("tozon_marketing_sandbox_sxhbruwgjaeoritzpmkh_{0}Z.sql" -f $stamp)
$shaFile = "{0}.sha256" -f $outFile

Write-Host ("Target: {0}:{1} / {2} (user={3}, SSL=require)" -f $HostName, $Port, $Database, $Username) -ForegroundColor Cyan
Write-Host ("Output: {0}" -f $outFile) -ForegroundColor Cyan

$bstr = [IntPtr]::Zero
$plainPw = $null

try {
  $secPw = Read-Host -AsSecureString 'Enter Marketing Sandbox DB password (input hidden)'
  if ($null -eq $secPw) {
    throw 'Password input cancelled. Aborting.'
  }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)
  $plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  if ([string]::IsNullOrWhiteSpace($plainPw)) {
    throw 'Empty password provided. Aborting.'
  }

  $env:PGPASSWORD = $plainPw
  $env:PGSSLMODE = 'require'

  $pgDumpArgs = @(
    ("--host={0}" -f $HostName),
    ("--port={0}" -f $Port),
    ("--username={0}" -f $Username),
    ("--dbname={0}" -f $Database),
    '--schema=public',
    '--format=plain',
    '--encoding=UTF8',
    '--inserts',
    '--no-owner',
    ("--file={0}" -f $outFile)
  )

  & $PgDumpPath @pgDumpArgs
  if ($LASTEXITCODE -ne 0) {
    throw ("pg_dump exited with code {0}. If server is newer than local pg_dump, use PostgreSQL 17 pg_dump or Supabase CLI." -f $LASTEXITCODE)
  }
}
finally {
  if ($bstr -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  $plainPw = $null
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
}

if (-not (Test-Path -LiteralPath $outFile)) {
  throw ("Backup file was not created: {0}" -f $outFile)
}

$item = Get-Item -LiteralPath $outFile
$sha256 = (Get-FileHash -LiteralPath $outFile -Algorithm SHA256).Hash.ToLowerInvariant()
("{0}  {1}" -f $sha256, $item.Name) | Set-Content -LiteralPath $shaFile -Encoding ascii

Write-Host ''
Write-Host '=== BACKUP CREATED (OUTSIDE GIT) ===' -ForegroundColor Green
Write-Host ("File:     {0}" -f $item.FullName)
Write-Host ("Size:     {0} bytes ({1} KB)" -f $item.Length, [Math]::Round($item.Length / 1KB, 2))
Write-Host ("SHA256:   {0}" -f $sha256)
Write-Host ("HashFile: {0}" -f $shaFile)
Write-Host ''
Write-Host 'Running isolated local restore validation (PGlite, zero cloud impact)...' -ForegroundColor Cyan

$verifyScript = Join-Path $PSScriptRoot 'verifySandboxBackupRestore.mjs'
& node $verifyScript $outFile
if ($LASTEXITCODE -ne 0) {
  throw ("Restore validation failed with exit code {0}" -f $LASTEXITCODE)
}
