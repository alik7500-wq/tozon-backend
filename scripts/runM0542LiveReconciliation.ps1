<#
.SYNOPSIS
  M05.4.2 — Live Financial Reconciliation Wrapper (DPAPI -> tozon_marketing_readonly -> 6 views ONLY).
#>
[CmdletBinding()]
param(
  [string]$CredFile = 'D:\TOZON_SECRETS\prod_marketing_readonly_cred.dpapi.xml',
  [int]$Port = 5432,
  [string]$ProjectRef = 'yeslzrrcwgcqfxhgbrqk'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $CredFile)) {
  throw ("DPAPI credential file not found: {0}" -f $CredFile)
}
$credObj = Import-Clixml -LiteralPath $CredFile
if ($credObj.ProjectRef -ne $ProjectRef -or $credObj.RoleName -ne 'tozon_marketing_readonly') {
  throw 'FATAL_CRED_MISMATCH: Expected tozon_marketing_readonly on yeslzrrcwgcqfxhgbrqk.'
}

$secPw = ConvertTo-SecureString -String $credObj.Encrypted
$bstr = [IntPtr]::Zero
$nodeScript = Join-Path $PSScriptRoot 'runM0542LiveReconciliation.mjs'

try {
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)
  $env:TMP_PROD_RO_PW = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  $env:TMP_PROD_RO_USER = ("tozon_marketing_readonly.{0}" -f $ProjectRef)
  $env:TMP_PROD_RO_PORT = [string]$Port
  $env:TMP_PROD_RO_HOSTS = 'aws-0-eu-central-1.pooler.supabase.com,aws-1-eu-central-1.pooler.supabase.com'

  Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
  try {
    & node $nodeScript
    if ($LASTEXITCODE -ne 0) {
      throw ("M05.4.2 live reconciliation exited with code {0}" -f $LASTEXITCODE)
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
  Remove-Item Env:TMP_PROD_RO_PW -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_USER -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_PORT -ErrorAction SilentlyContinue
  Remove-Item Env:TMP_PROD_RO_HOSTS -ErrorAction SilentlyContinue
}
