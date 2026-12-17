<#
.SYNOPSIS
  M05.3.4 (Hotfix 3) — Zero-Secret Local Logical Backup for TOZON Marketing Sandbox (sxhbruwgjaeoritzpmkh).
  Supports:
    - Full MARKETING_SANDBOX_DATABASE_URL with embedded password (postgres:// or postgresql://),
    - Passwordless MARKETING_SANDBOX_DATABASE_URL + separate hidden MARKETING_SANDBOX_DB_PASSWORD (Render split-env format),
    - Direct hidden MARKETING_SANDBOX_DB_PASSWORD.
  Detects Render-masked values, prints zero-secret diagnostics, validates Sandbox allowlist (fail-closed),
  runs read-only psql preflight + PG version check over Session Pooler (port 5432), creates atomic pg_dump
  outside Git, computes SHA256, and validates restore in isolated local PGlite.
#>
[CmdletBinding()]
param(
  [string]$BackupDir = 'D:\TOZON_BACKUPS\MARKETING_SANDBOX',
  [string]$PgBinDir = '',
  [string]$AllowedHost = 'aws-1-eu-central-1.pooler.supabase.com',
  [int]$SessionPoolerPort = 5432,
  [string]$AllowedDatabase = 'postgres',
  [string]$AllowedUsername = 'postgres.sxhbruwgjaeoritzpmkh',
  [string]$AllowedProjectRef = 'sxhbruwgjaeoritzpmkh',
  [switch]$SelfTestOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Strip-EnvPrefixAndQuotes {
  param([string]$Value)
  if ($null -eq $Value) { return '' }
  $v = $Value.Trim()
  if ($v -match '^(?i)(?:MARKETING_SANDBOX_DATABASE_URL|MARKETING_SANDBOX_DB_PASSWORD|DATABASE_URL)\s*=\s*(.+)$') {
    $v = $Matches[1].Trim()
  }
  if (($v.StartsWith('"') -and $v.EndsWith('"')) -or ($v.StartsWith("'") -and $v.EndsWith("'"))) {
    if ($v.Length -ge 2) {
      $v = $v.Substring(1, $v.Length - 2).Trim()
    }
  }
  return $v
}

function Test-IsMaskedSecret {
  param([string]$Value)
  if ([string]::IsNullOrEmpty($Value)) { return $false }
  if ($Value -match '[\u2022\u25CF\u25AA]{3,}') { return $true } # bullet/dot masks from Render UI
  if ($Value -match '\*{4,}') { return $true }                  # **** masks
  if ($Value -match '(?i)^(\[.*password.*\]|<.*password.*>|redacted|hidden|masked|your[-_]password)$') { return $true }
  return $false
}

function Parse-AndValidateSandboxConnectionInput {
  param(
    [Parameter(Mandatory = $true)][string]$RawInput,
    [Parameter(Mandatory = $true)][string]$ExpectedHost,
    [Parameter(Mandatory = $true)][string]$ExpectedUser,
    [Parameter(Mandatory = $true)][string]$ExpectedDb,
    [Parameter(Mandatory = $true)][string]$ExpectedProjectRef
  )

  $trimmed = Strip-EnvPrefixAndQuotes $RawInput
  if ([string]::IsNullOrWhiteSpace($trimmed)) {
    throw 'INPUT_EMPTY: Empty connection string or password provided.'
  }
  if (Test-IsMaskedSecret $trimmed) {
    throw 'MASKED_VALUE_DETECTED: Input looks masked (bullets/asterisks/placeholder). Click the Reveal (eye) icon in Render before copying.'
  }

  $parsedHost = $ExpectedHost.ToLowerInvariant()
  $parsedUser = $ExpectedUser
  $parsedDb = $ExpectedDb
  $uriPort = 0
  $decodedPassword = $null
  $inputMode = 'RAW_PASSWORD'
  $uriSchemeValid = $true
  $usernamePresent = $true
  $passwordPresent = $false

  if ($trimmed -match '://' -or $trimmed -match '^(?i)postgres') {
    $inputMode = 'DATABASE_URL'
    $uriSchemeValid = [bool]($trimmed -match '^(?i)postgres(?:ql)?://')
    if (-not $uriSchemeValid) {
      throw 'URI_SCHEME_INVALID: MARKETING_SANDBOX_DATABASE_URL must start with postgres:// or postgresql://'
    }

    $withoutScheme = $trimmed -replace '^(?i)postgres(?:ql)?://', ''
    $atIndex = $withoutScheme.LastIndexOf('@')
    if ($atIndex -le 0) {
      throw 'URI_INVALID: Missing user@host separator in MARKETING_SANDBOX_DATABASE_URL.'
    }
    $userInfo = $withoutScheme.Substring(0, $atIndex)
    $hostAndPath = $withoutScheme.Substring($atIndex + 1)

    $colonIndex = $userInfo.IndexOf(':')
    if ($colonIndex -lt 0) {
      # Valid passwordless URI (Render split-env mode with separate MARKETING_SANDBOX_DB_PASSWORD)
      $rawUser = $userInfo
      $parsedUser = [System.Uri]::UnescapeDataString($rawUser)
      $decodedPassword = $null
      $passwordPresent = $false
    } else {
      $rawUser = $userInfo.Substring(0, $colonIndex)
      $rawPass = $userInfo.Substring($colonIndex + 1)
      $parsedUser = [System.Uri]::UnescapeDataString($rawUser)
      if (-not [string]::IsNullOrEmpty($rawPass)) {
        if (Test-IsMaskedSecret $rawPass) {
          throw 'MASKED_VALUE_DETECTED: Embedded password in URI looks masked. Click Reveal in Render before copying.'
        }
        $decodedPassword = [System.Uri]::UnescapeDataString($rawPass)
        $passwordPresent = (-not [string]::IsNullOrWhiteSpace($decodedPassword))
      }
    }
    $usernamePresent = (-not [string]::IsNullOrWhiteSpace($parsedUser))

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
    # Direct raw password (identical to Render MARKETING_SANDBOX_DB_PASSWORD override — no extra URL-decoding)
    $decodedPassword = $trimmed
    $passwordPresent = $true
  }

  $hostMatch = ($parsedHost -eq $ExpectedHost.ToLowerInvariant())
  $projectMatch = ($parsedUser.ToLowerInvariant().Contains($ExpectedProjectRef.ToLowerInvariant()))
  $databaseMatch = ($parsedDb -eq $ExpectedDb)

  $diag = [PSCustomObject]@{
    URI_SCHEME_VALID = $uriSchemeValid
    USERNAME_PRESENT = $usernamePresent
    PASSWORD_PRESENT = $passwordPresent
    HOST_MATCH       = $hostMatch
    PROJECT_MATCH    = $projectMatch
    DATABASE_MATCH   = $databaseMatch
  }

  $combined = ("{0} {1} {2}" -f $parsedHost, $parsedUser, $parsedDb).ToLowerInvariant()
  if ($combined -match 'yeslzrrcwgcqfxhgbrqk' -or $combined -match 'poputki') {
    throw 'FATAL_SANDBOX_GUARD: Refusing to connect to Production CRM or POPUTKI.ONLINE.'
  }
  if (-not $usernamePresent) {
    throw 'URI_INVALID: Username is missing in MARKETING_SANDBOX_DATABASE_URL.'
  }
  if (-not $hostMatch) {
    throw ("FATAL_SANDBOX_GUARD: Host '{0}' does not match allowed Sandbox host '{1}'." -f $parsedHost, $ExpectedHost)
  }
  if (-not $projectMatch -or $parsedUser -ne $ExpectedUser) {
    throw ("FATAL_SANDBOX_GUARD: Username '{0}' does not match allowed Sandbox user '{1}'." -f $parsedUser, $ExpectedUser)
  }
  if (-not $databaseMatch) {
    throw ("FATAL_SANDBOX_GUARD: Database '{0}' does not match allowed Sandbox database '{1}'." -f $parsedDb, $ExpectedDb)
  }

  return [PSCustomObject]@{
    InputMode   = $inputMode
    Host        = $parsedHost
    Username    = $parsedUser
    Database    = $parsedDb
    UriPort     = $uriPort
    Password    = $decodedPassword
    Diagnostics = $diag
  }
}

function Discover-PgClientInstallations {
  param([string]$ExplicitBinDir = '')

  $candidateDirs = New-Object System.Collections.Generic.List[string]
  if (-not [string]::IsNullOrWhiteSpace($ExplicitBinDir)) {
    $candidateDirs.Add($ExplicitBinDir)
  } else {
    foreach ($pattern in @('D:\TOZON_TOOLS\pgsql-*\bin', 'C:\Program Files\PostgreSQL\*\bin')) {
      $matches = Get-ChildItem -Path $pattern -Directory -ErrorAction SilentlyContinue
      if ($matches) {
        foreach ($m in $matches) { $candidateDirs.Add($m.FullName) }
      }
    }
    $pathDump = Get-Command 'pg_dump.exe' -ErrorAction SilentlyContinue
    if ($pathDump -and $pathDump.Source) {
      $candidateDirs.Add((Split-Path -Parent $pathDump.Source))
    }
  }

  $found = @()
  $seen = @{}
  foreach ($dir in $candidateDirs) {
    $norm = $dir.TrimEnd('\').ToLowerInvariant()
    if ($seen.ContainsKey($norm)) { continue }
    $seen[$norm] = $true

    $dumpExe = Join-Path $dir 'pg_dump.exe'
    $psqlExe = Join-Path $dir 'psql.exe'
    if ((Test-Path -LiteralPath $dumpExe) -and (Test-Path -LiteralPath $psqlExe)) {
      $verLine = (& $dumpExe --version 2>&1 | Out-String).Trim()
      $major = 0
      if ($verLine -match '(\d+)\.\d+') { $major = [int]$Matches[1] }
      $found += [PSCustomObject]@{
        BinDir      = $dir
        PgDumpPath  = $dumpExe
        PsqlPath    = $psqlExe
        Major       = $major
        VersionLine = $verLine
      }
    }
  }

  return @($found | Sort-Object -Property Major -Descending)
}

function Select-CompatiblePgClient {
  param(
    [Parameter(Mandatory = $true)][array]$Installations,
    [int]$RequiredMajor = 0
  )
  if ($Installations.Count -eq 0) { return $null }
  if ($RequiredMajor -le 0) { return $Installations[0] }
  $exact = $Installations | Where-Object { $_.Major -eq $RequiredMajor } | Select-Object -First 1
  if ($null -ne $exact) { return $exact }
  $newer = $Installations | Where-Object { $_.Major -ge $RequiredMajor } | Sort-Object -Property Major | Select-Object -First 1
  if ($null -ne $newer) { return $newer }
  return $null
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
  # 1. postgres:// with URL-encoded special chars + query params
  $t1 = Parse-AndValidateSandboxConnectionInput `
    -RawInput '"postgres://postgres.sxhbruwgjaeoritzpmkh:Test%40Pass%23123%25@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require&pgbouncer=true"' `
    -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase -ExpectedProjectRef $AllowedProjectRef
  if ($t1.InputMode -ne 'DATABASE_URL' -or $t1.UriPort -ne 6543 -or $t1.Password -ne 'Test@Pass#123%' -or -not $t1.Diagnostics.PASSWORD_PRESENT) {
    throw 'SELF_TEST_FAILED: Case 1 (postgres:// encoded password)'
  }

  # 2. postgresql:// WITHOUT embedded password (Render split-env format) + KEY= prefix
  $t2 = Parse-AndValidateSandboxConnectionInput `
    -RawInput 'MARKETING_SANDBOX_DATABASE_URL=postgresql://postgres.sxhbruwgjaeoritzpmkh@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require' `
    -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase -ExpectedProjectRef $AllowedProjectRef
  if ($t2.InputMode -ne 'DATABASE_URL' -or $t2.Diagnostics.PASSWORD_PRESENT -ne $false -or -not $t2.Diagnostics.HOST_MATCH -or -not $t2.Diagnostics.PROJECT_MATCH) {
    throw 'SELF_TEST_FAILED: Case 2 (passwordless Render URI)'
  }

  # 3. Direct raw password with literal special chars (no mangling)
  $t3 = Parse-AndValidateSandboxConnectionInput `
    -RawInput 'MyRaw@Pass#100%!' `
    -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase -ExpectedProjectRef $AllowedProjectRef
  if ($t3.InputMode -ne 'RAW_PASSWORD' -or $t3.Password -ne 'MyRaw@Pass#100%!' -or -not $t3.Diagnostics.PASSWORD_PRESENT) {
    throw 'SELF_TEST_FAILED: Case 3 (raw password)'
  }

  # 4. Masked Render values rejected cleanly
  foreach ($maskedSample in @('••••••••••••', '********', 'postgresql://postgres.sxhbruwgjaeoritzpmkh:••••••••@aws-1-eu-central-1.pooler.supabase.com:6543/postgres')) {
    $maskedDetected = $false
    try {
      [void](Parse-AndValidateSandboxConnectionInput `
        -RawInput $maskedSample `
        -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase -ExpectedProjectRef $AllowedProjectRef)
    } catch {
      if ($_.Exception.Message -match 'MASKED_VALUE_DETECTED') { $maskedDetected = $true }
    }
    if (-not $maskedDetected) { throw ("SELF_TEST_FAILED: Case 4 (masked sample not caught)") }
  }

  # 5. Production CRM URI blocked fail-closed
  $prodBlocked = $false
  try {
    [void](Parse-AndValidateSandboxConnectionInput `
      -RawInput 'postgresql://postgres.yeslzrrcwgcqfxhgbrqk:abc@aws-1-eu-central-1.pooler.supabase.com:5432/postgres' `
      -ExpectedHost $AllowedHost -ExpectedUser $AllowedUsername -ExpectedDb $AllowedDatabase -ExpectedProjectRef $AllowedProjectRef)
  } catch {
    if ($_.Exception.Message -match 'FATAL_SANDBOX_GUARD') { $prodBlocked = $true }
  }
  if (-not $prodBlocked) { throw 'SELF_TEST_FAILED: Case 5 (Production URI not blocked)' }

  Write-Host 'SELF_TEST_PASS=True (5/5 synthetic suites passed)'
  exit 0
}

$installations = Discover-PgClientInstallations -ExplicitBinDir $PgBinDir
if ($installations.Count -eq 0) {
  throw 'PG_CLIENT_NOT_FOUND: No PostgreSQL client installation (pg_dump.exe + psql.exe) found.'
}
$selectedClient = $installations[0]
$psqlPath = $selectedClient.PsqlPath
$pgDumpPath = $selectedClient.PgDumpPath
$localPgDumpVersionLine = $selectedClient.VersionLine
$localMajor = $selectedClient.Major

if (-not (Test-Path -LiteralPath $BackupDir)) {
  New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

$stamp = (Get-Date).ToUniversalTime().ToString('yyyyMMdd_HHmmss')
$outFile = Join-Path $BackupDir ("tozon_marketing_sandbox_sxhbruwgjaeoritzpmkh_{0}Z.sql" -f $stamp)
$tmpOutFile = "{0}.tmp" -f $outFile
$shaFile = "{0}.sha256" -f $outFile

Write-Host ("Allowed Sandbox: {0}:{1} / {2} (user={3}, SSL=require)" -f $AllowedHost, $SessionPoolerPort, $AllowedDatabase, $AllowedUsername) -ForegroundColor Cyan
Write-Host ("Local pg_dump:   {0}" -f $localPgDumpVersionLine) -ForegroundColor Cyan
Write-Host ("Backup target:   {0}" -f $outFile) -ForegroundColor Cyan
Write-Host ''
Write-Host 'Paste MARKETING_SANDBOX_DATABASE_URL from Render (Click Reveal first, hidden input)' -ForegroundColor Yellow
Write-Host 'OR paste MARKETING_SANDBOX_DB_PASSWORD directly (hidden input):' -ForegroundColor Yellow

$bstr1 = [IntPtr]::Zero
$bstr2 = [IntPtr]::Zero
$rawSecret = $null
$rawPw2 = $null
$conn = $null

try {
  $secInput = Read-Host -AsSecureString 'MARKETING_SANDBOX_DATABASE_URL (or MARKETING_SANDBOX_DB_PASSWORD)'
  if ($null -eq $secInput) {
    throw 'INPUT_CANCELLED: Input was cancelled.'
  }
  $bstr1 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secInput)
  $rawSecret = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr1)

  $conn = Parse-AndValidateSandboxConnectionInput `
    -RawInput $rawSecret `
    -ExpectedHost $AllowedHost `
    -ExpectedUser $AllowedUsername `
    -ExpectedDb $AllowedDatabase `
    -ExpectedProjectRef $AllowedProjectRef

  $d = $conn.Diagnostics
  Write-Host ("Diagnostics:     URI_SCHEME_VALID={0}; USERNAME_PRESENT={1}; PASSWORD_PRESENT={2}; HOST_MATCH={3}; PROJECT_MATCH={4}; DATABASE_MATCH={5}" -f `
    $d.URI_SCHEME_VALID, $d.USERNAME_PRESENT, $d.PASSWORD_PRESENT, $d.HOST_MATCH, $d.PROJECT_MATCH, $d.DATABASE_MATCH) -ForegroundColor Cyan

  # If URI had no embedded password (Render split-env setup), prompt separately for MARKETING_SANDBOX_DB_PASSWORD
  if (-not $d.PASSWORD_PRESENT) {
    Write-Host 'URI validated without embedded password. Paste MARKETING_SANDBOX_DB_PASSWORD from Render (Click Reveal first, hidden input):' -ForegroundColor Yellow
    $secPw2 = Read-Host -AsSecureString 'MARKETING_SANDBOX_DB_PASSWORD'
    if ($null -eq $secPw2) {
      throw 'INPUT_CANCELLED: Password input was cancelled.'
    }
    $bstr2 = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw2)
    $rawPw2 = Strip-EnvPrefixAndQuotes ([Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr2))
    if ([string]::IsNullOrWhiteSpace($rawPw2)) {
      throw 'INPUT_EMPTY: MARKETING_SANDBOX_DB_PASSWORD is empty.'
    }
    if (Test-IsMaskedSecret $rawPw2) {
      throw 'MASKED_VALUE_DETECTED: MARKETING_SANDBOX_DB_PASSWORD looks masked. Click Reveal (eye icon) in Render before copying.'
    }
    $conn.Password = $rawPw2
    Write-Host 'Diagnostics:     SEPARATE_PASSWORD_PROVIDED=True' -ForegroundColor Green
  }

  if ($conn.UriPort -eq 6543) {
    Write-Host ("Pooler switch:   URI port 6543 (Transaction Pooler) -> using port {0} (Session Pooler) for pg_dump" -f $SessionPoolerPort) -ForegroundColor Cyan
  }

  $env:PGPASSWORD = $conn.Password
  $env:PGSSLMODE = 'require'
  $env:PGCONNECT_TIMEOUT = '15'

  # Step 1: Read-only preflight via psql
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
    throw 'PREFLIGHT_FAILED [UNEXPECTED_OUTPUT]: Could not parse psql preflight response.'
  }
  $srvUser = $parts[0].Trim()
  $srvDb = $parts[1].Trim()
  $srvVersion = $parts[2].Trim()
  $srvVersionNum = [int]($parts[3].Trim())
  $srvMajor = [int][Math]::Floor($srvVersionNum / 10000)

  Write-Host ("Preflight PASS:  user={0}; db={1}; server_version={2} (major={3})" -f $srvUser, $srvDb, $srvVersion, $srvMajor) -ForegroundColor Green

  $compatibleClient = Select-CompatiblePgClient -Installations $installations -RequiredMajor $srvMajor
  if ($null -eq $compatibleClient) {
    throw ("PG_VERSION_MISMATCH: Remote PostgreSQL server is v{0}, highest local pg_dump is v{1}. Install PostgreSQL {0} client tools." -f $srvMajor, $localMajor)
  }
  $pgDumpPath = $compatibleClient.PgDumpPath
  $localPgDumpVersionLine = $compatibleClient.VersionLine
  $localMajor = $compatibleClient.Major
  Write-Host ("Selected client: {0} ({1})" -f $localPgDumpVersionLine, $compatibleClient.BinDir) -ForegroundColor Green

  # Step 2: Atomic pg_dump to temporary file first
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
  if ($bstr1 -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr1)
  }
  if ($bstr2 -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr2)
  }
  $rawSecret = $null
  $rawPw2 = $null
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
