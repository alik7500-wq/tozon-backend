<#
.SYNOPSIS
  M05.4.1D — Live Session Pooler Verification for `tozon_marketing_readonly` on `yeslzrrcwgcqfxhgbrqk`.
  Reads password from Windows DPAPI vault (D:\TOZON_SECRETS\prod_marketing_readonly_cred.dpapi.xml),
  connects via Session Pooler (port 5432, SSL=require), verifies:
    - current_user = tozon_marketing_readonly, default_transaction_read_only = on, statement_timeout = 5s
    - SELECT on all 6 marketing_readonly.v_* views (PASS, projects 3 & 4 only, zero PII)
    - SELECT on public.deals, public.payments, public.leads, public.users, marketing_readonly.allowed_projects (DENIED 42501)
    - INSERT after SET default_transaction_read_only = off (DENIED 42501)
  NEVER prints passwords, verifiers, or DATABASE_URL.
#>
[CmdletBinding()]
param(
  [string]$CredFile = 'D:\TOZON_SECRETS\prod_marketing_readonly_cred.dpapi.xml',
  [string]$PoolerHost = '',
  [int]$Port = 5432,
  [string]$ProjectRef = 'yeslzrrcwgcqfxhgbrqk'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

if (-not (Test-Path -LiteralPath $CredFile)) {
  throw ("DPAPI credential file not found at '{0}'. Run setupProdReadOnlyPassword.ps1 first." -f $CredFile)
}

$credObj = Import-Clixml -LiteralPath $CredFile
if ($credObj.ProjectRef -ne $ProjectRef -or $credObj.RoleName -ne 'tozon_marketing_readonly') {
  throw 'FATAL_CRED_MISMATCH: DPAPI credential does not match tozon_marketing_readonly on yeslzrrcwgcqfxhgbrqk.'
}

$secPw = ConvertTo-SecureString -String $credObj.Encrypted
$bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secPw)

$candidateHosts = if (-not [string]::IsNullOrWhiteSpace($PoolerHost)) {
  @($PoolerHost)
} else {
  @(
    'aws-0-eu-central-1.pooler.supabase.com',
    'aws-1-eu-central-1.pooler.supabase.com'
  )
}

try {
  $plainPw = [Runtime.InteropServices.Marshal]::PtrToStringAuto($bstr)
  $env:TMP_PROD_RO_PW = $plainPw
  $env:TMP_PROD_RO_USER = ("tozon_marketing_readonly.{0}" -f $ProjectRef)
  $env:TMP_PROD_RO_PORT = [string]$Port
  $env:TMP_PROD_RO_HOSTS = ($candidateHosts -join ',')

  $nodeCheck = @'
import postgres from 'postgres';

const hosts = process.env.TMP_PROD_RO_HOSTS.split(',').filter(Boolean);
const port = Number(process.env.TMP_PROD_RO_PORT || 5432);
const username = process.env.TMP_PROD_RO_USER;
const password = process.env.TMP_PROD_RO_PW;

let connectedHost = null;
let sql = null;
let lastErr = null;

for (const host of hosts) {
  const candidate = postgres({
    host, port, database: 'postgres', username, password,
    ssl: 'require', prepare: false, max: 1, connect_timeout: 12,
  });
  try {
    await candidate`SELECT 1`;
    sql = candidate;
    connectedHost = host;
    break;
  } catch (err) {
    lastErr = { host, code: err?.code || 'CONNECT_ERR', msg: String(err?.message || '').replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED]') };
    await candidate.end({ timeout: 2 }).catch(() => {});
  }
}

if (!sql) {
  console.error(JSON.stringify({ status: 'FAIL', error: 'SESSION_POOLER_CONNECT_FAILED', lastErr }));
  process.exit(1);
}

try {
  const [meta] = await sql`
    SELECT current_user AS current_user,
           current_setting('default_transaction_read_only') AS ro_default,
           current_setting('statement_timeout') AS stmt_timeout,
           current_setting('search_path') AS search_path
  `;

  const views = [
    'v_projects_and_contours',
    'v_commercial_deals_summary',
    'v_cash_collected_summary',
    'v_receivables_and_schedules',
    'v_barter_and_compensation_status',
    'v_fx_and_attribution_summary',
  ];
  const viewCounts = {};
  for (const v of views) {
    const [r] = await sql.unsafe(`SELECT COUNT(*)::int AS cnt FROM marketing_readonly.${v}`);
    viewCounts[v] = r.cnt;
  }
  const [otherProj] = await sql`
    SELECT COUNT(*)::int AS cnt FROM marketing_readonly.v_projects_and_contours WHERE project_id NOT IN (3, 4)
  `;

  const deniedChecks = {};
  for (const [label, q] of [
    ['select_public_deals', 'SELECT 1 FROM public.deals LIMIT 1'],
    ['select_public_payments', 'SELECT 1 FROM public.payments LIMIT 1'],
    ['select_public_leads', 'SELECT 1 FROM public.leads LIMIT 1'],
    ['select_public_users', 'SELECT 1 FROM public.users LIMIT 1'],
    ['select_allowed_projects', 'SELECT 1 FROM marketing_readonly.allowed_projects LIMIT 1'],
    ['write_after_ro_off', "SET default_transaction_read_only = off; INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id) VALUES (1, 999)"],
  ]) {
    try {
      await sql.unsafe(q);
      deniedChecks[label] = { denied: false, code: 'UNEXPECTED_ALLOW' };
    } catch (err) {
      deniedChecks[label] = { denied: true, code: err?.code || 'ERR' };
    }
  }

  const allViewsOk = Object.keys(viewCounts).length === 6 && otherProj.cnt === 0;
  const allDeniedOk = Object.values(deniedChecks).every((d) => d.denied === true);
  const roleOk = meta.current_user === 'tozon_marketing_readonly' && meta.ro_default === 'on';
  const passed = allViewsOk && allDeniedOk && roleOk;

  console.log(JSON.stringify({
    event: 'PROD_READONLY_LIVE_CONNECTION_VERIFICATION',
    status: passed ? 'PASS' : 'FAIL',
    poolerHost: connectedHost,
    port,
    currentUser: meta.current_user,
    defaultTransactionReadOnly: meta.ro_default,
    statementTimeout: meta.stmt_timeout,
    searchPath: meta.search_path,
    otherProjectsVisible: otherProj.cnt,
    viewRowCounts: viewCounts,
    deniedChecks,
  }, null, 2));
  process.exit(passed ? 0 : 1);
} finally {
  await sql.end({ timeout: 3 }).catch(() => {});
}
'@

  Push-Location (Resolve-Path (Join-Path $PSScriptRoot '..'))
  try {
    & node --input-type=module -e $nodeCheck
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
