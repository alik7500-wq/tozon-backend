<#
.SYNOPSIS
  M05.4.1D (Hotfix) — Live Session Pooler Verification for `tozon_marketing_readonly` on `yeslzrrcwgcqfxhgbrqk`.
  Reads password from Windows DPAPI vault (D:\TOZON_SECRETS\prod_marketing_readonly_cred.dpapi.xml)
  and invokes standalone scripts/verifyProdReadOnlyConnection.mjs (zero node -e quoting bugs, zero CLI secrets).
#>
[CmdletBinding()]
param(
  [string]$CredFile = 'D:\TOZON_SECRETS\prod_marketing_readonly_cred.dpapi.xml',
  [string]$PoolerHost = '',
  [int]$Port = 5432,
  [string]$ProjectRef = 'yeslzrrcwgcqfxhgbrqk',
  [switch]$SelfTestOnly
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$nodeScript = Join-Path $PSScriptRoot 'verifyProdReadOnlyConnection.mjs'
if (-not (Test-Path -LiteralPath $nodeScript)) {
  throw ("Verifier module not found: {0}" -f $nodeScript)
}

if ($SelfTestOnly) {
  Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
  try {
    & node $nodeScript --self-test
    if ($LASTEXITCODE -ne 0) {
      throw ("Self-test verification failed with exit code {0}" -f $LASTEXITCODE)
    }
  }
  finally {
    Pop-Location
  }
  exit 0
}

if (-not (Test-Path -LiteralPath $CredFile)) {
  throw ("DPAPI credential file not found at '{0}'. Run setupProdReadOnlyPassword.ps1 first." -f $CredFile)
}

$credObj = Import-Clixml -LiteralPath $CredFile
if ($credObj.ProjectRef -ne $ProjectRef -or $credObj.RoleName -ne 'tozon_marketing_readonly') {
  throw 'FATAL_CRED_MISMATCH: DPAPI credential does not match tozon_marketing_readonly on yeslzrrcwgcqfxhgbrqk.'
}

$secPw = ConvertTo-SecureString -String $credObj.Encrypted
$bstr = [IntPtr]::Zero

$candidateHosts = if (-not [string]::IsNullOrWhiteSpace($PoolerHost)) {
  @($PoolerHost)
} else {
  @(
    'aws-0-eu-central-1.pooler.supabase.com',
    'aws-1-eu-central-1.pooler.supabase.com'
  )
}

try {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)
  $plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  $env:TMP_PROD_RO_PW = $plainPw
  $env:TMP_PROD_RO_USER = ("tozon_marketing_readonly.{0}" -f $ProjectRef)
  $env:TMP_PROD_RO_PORT = [string]$Port
  $env:TMP_PROD_RO_HOSTS = ($candidateHosts -join ',')

  Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
  try {
    & node $nodeScript
    if ($LASTEXITCODE -ne 0) {
      throw ("Live verification failed with exit code {0}" -f $LASTEXITCODE)
    }
  }
  finally {
    Pop-Location
  }
}
finally {
  if ($bstr -ne [IntPtr]::Zero) {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
  $plainPw = $null
  Remove-Item Env:TMP_PROD_RO_PW -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_USER -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_PORT -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_HOSTS -ErrorAction SilentlyContinue
}
