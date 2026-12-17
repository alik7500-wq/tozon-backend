<#
.SYNOPSIS
  M05.3.4 (Hotfix 2) — Zero-Secret Local Logical Backup for TOZON Marketing Sandbox (sxhbruwgjaeoritzpmkh).
  Accepts full MARKETING_SANDBOX_DATABASE_URL (hidden input, single URL-decode) or raw password,
  validates exact Sandbox target (fail-closed), runs read-only psql preflight + PG version check
  over Session Pooler (port 5432), creates atomic pg_dump outside Git, computes SHA256, and
  validates restore in isolated local PGlite.
#>
[CmdletBinding()]
param(
  [string]$BackupDir = 'D:\TOZON_BACKUPS\MARKETING_SANDBOX',
  [string]$PgBinDir = 'C:\Program Files\PostgreSQL\16\bin',
  [string]$AllowedHost = 'aws-1-eu-central-1.pooler.supabase.com',
  [int]$SessionPoolerPort = 5432,
  [string]$AllowedDatabase = 'postgres',
  [string]$AllowedUsername = 'postgres.sxhbruwgjaeoritzpmkh',
  [switch]$SelfTestOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Parse-AndValidateSandboxConnectionInput {
  param(
    [Parameter(Mandatory = $true)][string]$RawInput,
    [Parameter(Mandatory = $true)][string]$ExpectedHost,
    [Parameter(Mandatory = $true)][string]$ExpectedUser,
    [Parameter(Mandatory = $true)][string]$ExpectedDb
  )

  $trimmed = $RawInput.Trim()
  if (($trimmed.StartsWith('"') -and $trimmed.EndsWith('"')) -or ($trimmed.StartsWith("'") -and $trimmed.EndsWith("'"))) {
    if ($trimmed.Length -ge 2) {
      $trimmed = $trimmed.Substring(1, $trimmed.Length - 2).Trim()
    }
  }
  if ([string]::IsNullOrWhiteSpace($trimmed)) {
    throw 'INPUT_EMPTY: Empty connection string or password provided.'
  }

  $parsedHost = $ExpectedHost
  $parsedUser = $ExpectedUser
  $parsedDb = $ExpectedDb
  $uriPort = 0
  $decodedPassword = $trimmed
  $inputMode = 'RAW_PASSWORD'

  if ($trimmed -match '^(?i)postgres(?:ql)?://') {
    $inputMode = 'DATABASE_URL'
    $withoutScheme = $trimmed -replace '^(?i)postgres(?:ql)?://', ''
    $atIndex = $withoutScheme.LastIndexOf('@')
    if ($atIndex -le 0) {
      throw 'URI_INVALID: Missing user:password@host separator in MARKETING_SANDBOX_DATABASE_URL.'
    }
    $userInfo = $withoutScheme.Substring(0, $atIndex)
    $hostAndPath = $withoutScheme.Substring($atIndex + 1)

    $colonIndex = $userInfo.IndexOf(':')
    if ($colonIndex -le 0) {
      throw 'URI_INVALID: Missing password segment in MARKETING_SANDBOX_DATABASE_URL.'
    }
    $rawUser = $userInfo.Substring(0, $colonIndex)
    $rawPass = $userInfo.Substring($colonIndex + 1)

    $parsedUser = [System.Uri]::UnescapeDataString($rawUser)
    $decodedPassword = [System.Uri]::UnescapeDataString($rawPass)

    $qIndex = $hostAndPath.IndexOf('?')
    if ($qIndex -ge 0) {
      $hostAndPath = $hostAndPath.Substring(0, $qIndex)
    }
    $slashIndex = $hostAndPath.IndexOf('/')
    if ($slashIndex -lt 0) {
      $hostPort = $hostAndPath
      $parsedDb = 'postgres'
    } else {
      $hostPort = $hostAndPath.Substring(0, $slashIndex)
      $dbPart = $hostAndPath.Substring($slashIndex + 1).Trim()
      $parsedDb = if ([string]::IsNullOrWhiteSpace($dbPart)) { 'postgres' } else { $dbPart }
    }

    $portColon = $hostPort.LastIndexOf(':')
    if ($portColon -gt 0) {
      $parsedHost = $hostPort.Substring(0, $portColon).ToLowerInvariant()
      $portStr = $hostPort.Substring($portColon + 1)
      if ($portStr -match '^\d+$') {
        $uriPort = [int]$portStr
      }
    } else {
      $parsedHost = $hostPort.ToLowerInvariant()
    }
  } else {
    # If user pasted a URL-encoded password directly (e.g. contains %XX), decode once safely
    if ($trimmed -match '%[0-9A-Fa-f]{2}') {
      $decodedPassword = [System.Uri]::UnescapeDataString($trimmed)
    }
  }

  $combined = ("{0} {1} {2}" -f $parsedHost, $parsedUser, $parsedDb).ToLowerInvariant()
  if ($combined -match 'yeslzrrcwgcqfxhgbrqk' -or $combined -match 'poputki') {
    throw 'FATAL_SANDBOX_GUARD: Refusing to connect to Production CRM or POPUTKI.ONLINE.'
  }
  if ($parsedHost -ne $ExpectedHost.ToLowerInvariant()) {
    throw ("FATAL_SANDBOX_GUARD: Host '{0}' does not match allowed Sandbox host '{1}'." -f $parsedHost, $ExpectedHost)
  }
  if ($parsedUser -ne $ExpectedUser) {
    throw ("FATAL_SANDBOX_GUARD: Username '{0}' does not match allowed Sandbox user '{1}'." -f $parsedUser, $ExpectedUser)
  }
  if ($parsedDb -ne $ExpectedDb) {
    throw ("FATAL_SANDBOX_GUARD: Database '{0}' does not match allowed Sandbox database '{1}'." -f $parsedDb, $ExpectedDb)
  }
  if ([string]::IsNullOrWhiteSpace($decodedPassword)) {
    throw 'AUTH_INVALID: Decoded password is empty.'
  }

  return [PSCustomObject]@{
    InputMode = $inputMode
    Host      = $parsedHost
    Username  = $parsedUser
    Database  = $parsedDb
    UriPort   = $uriPort
    Password  = $decodedPassword
  }
}

function Classify-PgClientError {
  param([string]$StderrText)
  $txt = if ($null -eq $StderrText) { '' } else { $StderrText }
  if ($txt -match 'password authentication failed|28P01|Tenant or user not found|no password supplied|authentication failed') {
    return 'AUTH_ERROR'
  }
  if ($txt -match 'server version mismatch|aborting because of server version mismatch') {
    return 'PG_VERSION_MISMATCH'
  }
  if ($txt -match 'could not translate host name|Connection timed out|timeout expired|Connection refused|could not connect|SSL|certificate|network is unreachable') {
    return 'NETWORK_ERROR'
  }
  return 'PG_CLIENT_ERROR'
}

if ($SelfTestOnly) {
  # Offline self-test mode (zero DB connections, zero secrets)
  $t1 = Parse-AndValidateSandboxConnectionInput `
    -RawInput '"postgresql://postgres.sxhbruwgjaeoritzpmkh:Test%40Pass%23123%25@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require"' `
    -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase
  if ($t1.InputMode -ne 'DATABASE_URL' -or $t1.UriPort -ne 6543 -or $t1.Password -ne 'Test@Pass#123%') {
    throw 'SELF_TEST_FAILED: URI decode mismatch'
  }
  $prodBlocked = $false
  try {
    [void](Parse-AndValidateSandboxConnectionInput `
      -RawInput 'postgresql://postgres.yeslzrrcwgcqfxhgbrqk:abc@aws-1-eu-central-1.pooler.supabase.com:5432/postgres' `
      -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase)
  } catch {
    if ($_.Exception.Message -match 'FATAL_SANDBOX_GUARD') { $prodBlocked = $true }
  }
  if (-not $prodBlocked) { throw 'SELF_TEST_FAILED: Production URI was not blocked' }
  if ((Classify-PgClientError 'FATAL: password authentication failed for user "postgres"') -ne 'AUTH_ERROR') {
    throw 'SELF_TEST_FAILED: AUTH_ERROR classification failed'
  }
  if ((Classify-PgClientError 'pg_dump: error: aborting because of server version mismatch') -ne 'PG_VERSION_MISMATCH') {
    throw 'SELF_TEST_FAILED: PG_VERSION_MISMATCH classification failed'
  }
  if ((Classify-PgClientError 'could not translate host name') -ne 'NETWORK_ERROR') {
    throw 'SELF_TEST_FAILED: NETWORK_ERROR classification failed'
  }
  Write-Host 'SELF_TEST_PASS=True'
  exit 0
}

$psqlPath = Join-Path $PgBinDir 'psql.exe'
$pgDumpPath = Join-Path $PgBinDir 'pg_dump.exe'

if (-not (Test-Path -LiteralPath $psqlPath)) {
  throw ("psql.exe not found at '{0}'." -f $psqlPath)
}
if (-not (Test-Path -LiteralPath $pgDumpPath)) {
  throw ("pg_dump.exe not found at '{0}'." -f $pgDumpPath)
}
if (-not (Test-Path -LiteralPath $BackupDir)) {
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

# Detect local pg_dump major version
$localPgDumpVersionLine = (& $pgDumpPath --version 2>&1 | Out-String).Trim()
$localMajor = 0
if ($localPgDumpVersionLine -match '(\d+)\.\d+') {
  $localMajor = [int]$Matches[1]
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss')
$outFile = Join-Path $BackupDir ("tozon_marketing_sandbox_sxhbruwgjaeoritzpmkh_{0}Z.sql" -f $stamp)
$tmpOutFile = "{0}.tmp" -f $outFile
$shaFile = "{0}.sha256" -f $outFile

Write-Host ("Allowed Sandbox: {0}:{1} / {2} (user={3}, SSL=require)" -f $AllowedHost, $SessionPoolerPort, $AllowedDatabase, $AllowedUsername) -ForegroundColor Cyan
Write-Host ("Local pg_dump:   {0}" -f $localPgDumpVersionLine) -ForegroundColor Cyan
Write-Host ("Backup target:   {0}" -f $outFile) -ForegroundColor Cyan
Write-Host ''
Write-Host 'Paste the full working MARKETING_SANDBOX_DATABASE_URL from Render (recommended, hidden input)' -ForegroundColor Yellow
Write-Host 'OR paste the raw Sandbox DB password (hidden input):' -ForegroundColor Yellow

$bstr = [IntPtr]::Zero
$rawSecret = $null
$conn = $null

try {
  $secInput = Read-Host -AsSecureString 'MARKETING_SANDBOX_DATABASE_URL (or password)'
  if ($null -eq $secInput) {
    throw 'INPUT_CANCELLED: Input was cancelled.'
  }
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secInput)
  $rawSecret = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)

  $conn = Parse-AndValidateSandboxConnectionInput `
    -RawInput $rawSecret `
    -ExpectedHost $AllowedHost `
    -ExpectedUser $AllowedUsername `
    -ExpectedDb $AllowedDatabase

  Write-Host ("Input mode:      {0} (Sandbox target validated)" -f $conn.InputMode) -ForegroundColor Green
  if ($conn.UriPort -eq 6543) {
    Write-Host ("Pooler switch:   URI port 6543 (Transaction Pooler) -> using port {0} (Session Pooler) for pg_dump" -f $SessionPoolerPort) -ForegroundColor Cyan
  }

  $env:PGPASSWORD = $conn.Password
  $env:PGSSLMODE = 'require'
  $env:PGCONNECT_TIMEOUT = '15'

  # Step 1: Read-only preflight via psql (verifies auth, network, role, and PostgreSQL server version)
  Write-Host 'Step 1/3: Running read-only psql connection & version preflight...' -ForegroundColor Cyan
  $psqlArgs = @(
    ("--host={0}" -f $conn.Host),
    ("--port={0}" -f $SessionPoolerPort),
    ("--username={0}" -f $conn.Username),
    ("--dbname={0}" -f $conn.Database),
    '-X', '-q', '-t', '-A', '-F', '|',
    '-c', "SELECT current_user, current_database(), current_setting('server_version'), current_setting('server_version_num');"
  )
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $psqlOutput = (& $psqlPath @psqlArgs 2>&1 | Out-String).Trim()
  $psqlExit = $LASTEXITCODE
  $ErrorActionPreference = $prevPref

  if ($psqlExit -ne 0) {
    $errClass = Classify-PgClientError $psqlOutput
    throw ("PREFLIGHT_FAILED [{0}]: psql exited with code {1}. Details: {2}" -f $errClass, $psqlExit, ($psqlOutput -replace 'postgres(?:ql)?://\S+', '[REDACTED_URI]'))
  }

  $parts = $psqlOutput -split '\|'
  if ($parts.Length -lt 4) {
    throw ("PREFLIGHT_FAILED [UNEXPECTED_OUTPUT]: Could not parse psql preflight response.")
  }
  $srvUser = $parts[0].Trim()
  $srvDb = $parts[1].Trim()
  $srvVersion = $parts[2].Trim()
  $srvVersionNum = [int]($parts[3].Trim())
  $srvMajor = [int][Math]::Floor($srvVersionNum / 10000)

  Write-Host ("Preflight PASS:  user={0}; db={1}; server_version={2} (major={3})" -f $srvUser, $srvDb, $srvVersion, $srvMajor) -ForegroundColor Green

  if ($localMajor -gt 0 -and $srvMajor -gt $localMajor) {
    throw ("PG_VERSION_MISMATCH: Remote PostgreSQL server is v{0}, but local pg_dump is v{1}. Install PostgreSQL {0} client tools to dump safely." -f $srvMajor, $localMajor)
  }

  # Step 2: Atomic pg_dump to temporary file first (never leave partial/empty .sql)
  Write-Host 'Step 2/3: Running pg_dump (--schema=public --inserts --no-owner)...' -ForegroundColor Cyan
  $pgDumpArgs = @(
    ("--host={0}" -f $conn.Host),
    ("--port={0}" -f $SessionPoolerPort),
    ("--username={0}" -f $conn.Username),
    ("--dbname={0}" -f $conn.Database),
    '--schema=public',
    '--format=plain',
    '--encoding=UTF8',
    '--inserts',
    '--no-owner',
    ("--file={0}" -f $tmpOutFile)
  )
  $prevPref = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $dumpStdErr = (& $pgDumpPath @pgDumpArgs 2>&1 | Out-String).Trim()
  $dumpExit = $LASTEXITCODE
  $ErrorActionPreference = $prevPref

  if ($dumpExit -ne 0) {
    $errClass = Classify-PgClientError $dumpStdErr
    if (Test-Path -LiteralPath $tmpOutFile) { Remove-Item -LiteralPath $tmpOutFile -Force -ErrorAction SilentlyContinue }
    throw ("PG_DUMP_FAILED [{0}]: pg_dump exited with code {1}. Details: {2}" -f $errClass, $dumpExit, ($dumpStdErr -replace 'postgres(?:ql)?://\S+', '[REDACTED_URI]'))
  }

  if (-not (Test-Path -LiteralPath $tmpOutFile)) {
    throw 'PG_DUMP_FAILED [MISSING_FILE]: Temporary dump file was not created.'
  }
  $tmpItem = Get-Item -LiteralPath $tmpOutFile
  if ($tmpItem.Length -lt 200) {
    Remove-Item -LiteralPath $tmpOutFile -Force -ErrorAction SilentlyContinue
    throw ("PG_DUMP_FAILED [EMPTY_OR_PARTIAL]: Dump file is too small ({0} bytes) and was discarded." -f $tmpItem.Length)
  }
  $headText = (Get-Content -LiteralPath $tmpOutFile -TotalCount 60 -Encoding UTF8) -join "`n"
  if ($headText -notmatch 'PostgreSQL database dump') {
    Remove-Item -LiteralPath $tmpOutFile -Force -ErrorAction SilentlyContinue
    throw 'PG_DUMP_FAILED [INVALID_HEADER]: Dump file missing PostgreSQL header and was discarded.'
  }

  Move-Item -LiteralPath $tmpOutFile -Destination $outFile -Force
}
finally {
  if ($bstr -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  $rawSecret = $null
  $conn = $null
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:PGSSLMODE -ErrorAction SilentlyContinue
  Remove-Item Env:PGCONNECT_TIMEOUT -ErrorAction SilentlyContinue
  if (Test-Path -LiteralPath $tmpOutFile) {
    Remove-Item -LiteralPath $tmpOutFile -Force -ErrorAction SilentlyContinue
  }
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
Write-Host 'Step 3/3: Running isolated local restore validation (PGlite, zero cloud impact)...' -ForegroundColor Cyan

$verifyScript = Join-Path $PSScriptRoot 'verifySandboxBackupRestore.mjs'
& node $verifyScript $outFile
if ($LASTEXITCODE -ne 0) {
  throw ("RESTORE_VALIDATION_FAILED: verifySandboxBackupRestore.mjs exited with code {0}" -f $LASTEXITCODE)
}
