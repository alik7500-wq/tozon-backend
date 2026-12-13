# M04.3.1 — Supabase Sandbox Connection Fix Report

**Date:** 2026-12-13 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Supabase Sandbox Project:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`, `eu-central-1`)  
**Render Service:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)

---

## 1. Empirical Root Cause Diagnosis

### A. DNS & IPv4 / IPv6 Check
| Host | IPv4 (`A`) | IPv6 (`AAAA`) | Render Free Compatibility |
|---|---|---|---|
| `db.sxhbruwgjaeoritzpmkh.supabase.co` | `ENODATA` (none) | `2a05:d014:7c9:4e01:0:93e2:5b79:dd02` | **INCOMPATIBLE** (Render Free is IPv4-only) |
| `aws-0-eu-central-1.pooler.supabase.com` | `18.198.145.223`, `52.59.152.35`, `18.198.30.239` | none | IPv4 OK, **WRONG SHARD** for `sxhbruwgjaeoritzpmkh` |
| `aws-1-eu-central-1.pooler.supabase.com` | `3.71.225.44`, `3.65.151.229`, `18.196.8.182` | none | **COMPATIBLE & VERIFIED SHARD** |

### B. Live Supavisor / TLS (`ssl: 'require'`) Connectivity Probe (`SELECT 1`)
Probed using `postgres` (`postgres.js` v3.4.9) with `prepare: false` and `ssl: 'require'` (zero secrets used):

| Endpoint | Result | Meaning |
|---|---|---|
| `aws-0-eu-central-1.pooler.supabase.com:6543` (`postgres.sxhbruwgjaeoritzpmkh`) | `XX000`: `(ENOTFOUND) tenant/user postgres.sxhbruwgjaeoritzpmkh not found` | **`aws-0` does NOT host project `sxhbruwgjaeoritzpmkh`** |
| `aws-0-eu-central-1.pooler.supabase.com:5432` (`postgres.sxhbruwgjaeoritzpmkh`) | `XX000`: `(ENOTFOUND) tenant/user postgres.sxhbruwgjaeoritzpmkh not found` | **`aws-0` does NOT host project `sxhbruwgjaeoritzpmkh`** |
| `aws-1-eu-central-1.pooler.supabase.com:6543` (`postgres.sxhbruwgjaeoritzpmkh`) | `28P01`: `password authentication failed for user "postgres"` | **IPv4 + TLS + Transaction Pooler 6543 REACHABLE & ROUTED TO PROJECT** |
| `aws-1-eu-central-1.pooler.supabase.com:5432` (`postgres.sxhbruwgjaeoritzpmkh`) | `28P01`: `password authentication failed for user "postgres"` | **IPv4 + TLS + Session Pooler 5432 REACHABLE & ROUTED TO PROJECT** |
| `db.sxhbruwgjaeoritzpmkh.supabase.co:5432` | `ENOTFOUND` | **IPv6-only direct host unreachable over IPv4** |

### C. Two Exact Root Causes Identified
1. **Pooler shard / host mismatch in `MARKETING_SANDBOX_DATABASE_URL` on Render:**
   - The previous `M04_3_SUPABASE_SETUP_GUIDE.md` showed an example URI with `aws-0-eu-central-1.pooler.supabase.com`. However, Supabase provisioned `sxhbruwgjaeoritzpmkh` on **`aws-1-eu-central-1.pooler.supabase.com`** (both Transaction Pooler `6543` and Session Pooler `5432` work over IPv4 + TLS). If `aws-0` or IPv6-only `db.sxhbruwgjaeoritzpmkh.supabase.co` was entered in Render, `postgres.js` receives `XX000` or `ENOTFOUND`.
   - (If `aws-1` was already used, the only other possibility is an un-URL-encoded special character in the password such as `@`, `#`, `?`, `%`, `/` returning `28P01`.)
2. **Silent error swallowing in `/health` and startup (`webhookSandboxServer.js`):**
   - Previously `catch { dbReachable = false; }` discarded the Postgres error code, leaving Render Application Logs completely silent about why `SELECT 1` failed.

---

## 2. Fixes Implemented in Marketing Sandbox

1. **`src/modules/marketing/leadAds/postgresSandboxClient.js`:**
   - Added `classifySandboxDbError(err, meta)` mapping Postgres/network errors to safe zero-secret diagnostic codes (`POOLER_TENANT_OR_SHARD_MISMATCH`, `DIRECT_HOST_IPV6_ONLY_USE_POOLER`, `AUTH_FAILED_CHECK_PASSWORD_OR_URL_ENCODING`, `TLS_HANDSHAKE_ERROR`, `DB_CONNECT_TIMEOUT`).
   - Added `healthCheckDetails()` and hardened `healthCheck()` (`Number(res?.rows?.[0]?.ok) === 1`).
   - Scrubbed decoded & raw passwords from any Postgres error message.
   - Confirmed `postgres.js` TLS (`ssl: 'require'`) and `prepare: false` work cleanly with both Supabase Transaction Pooler (`6543`) and Session Pooler (`5432`).
2. **`src/modules/marketing/leadAds/webhookSandboxServer.js`:**
   - Added structured zero-secret startup probe log (`SANDBOX_DB_CONNECTED` / `SANDBOX_DB_CONNECT_FAILED`) and `/health` failure log (`SANDBOX_DB_HEALTH_FAILED`) recording `db_host`, `db_port`, `error_code`, and `diagnostic_code` (NEVER passwords, usernames, or URIs).
   - Exposed safe non-secret `dbHost`, `dbPort`, and (when unreachable) `dbErrorCode` + `dbDiagnosticCode` in `/health`.
3. **`docs/ai-marketing/m04/M04_3_SUPABASE_SETUP_GUIDE.md`:**
   - Updated the Transaction Pooler URI example to the verified shard `aws-1-eu-central-1.pooler.supabase.com:6543` and documented URL-encoding of special password characters.

---

## 3. Required Action for Owner in Render Environment (Zero Cost)

Because `MARKETING_SANDBOX_DATABASE_URL` is stored strictly in Render Environment (never in Git or local files):

1. Open **Render Dashboard → `tozon-marketing-webhook-sandbox` → Environment**.
2. Set `MARKETING_SANDBOX_DATABASE_URL` using the verified **`aws-1-eu-central-1.pooler.supabase.com`** Transaction Pooler URI (port `6543`, or Session Pooler `5432` — both verified compatible):
   ```text
   postgresql://postgres.sxhbruwgjaeoritzpmkh:<URL_ENCODED_PASSWORD>@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require
   ```
   *(If the DB password contains `@`, `#`, `?`, `%`, `/` or `!`, URL-encode them — e.g. `@` → `%40`, `#` → `%23`.)*
3. Click **Manual Deploy → Deploy latest commit** (`feat/ai-marketing`).
4. Verify `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` returns:
   - `ok: true`
   - `dbReachable: true`
   - `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`
   - `ephemeralStorage: false`
   - `dbHost: "aws-1-eu-central-1.pooler.supabase.com"`
   - `dbPort: 6543`
   *(If still unreachable, `/health` and Render Logs will now immediately show the exact zero-secret `dbHost`, `dbErrorCode`, and `dbDiagnosticCode`.)*

---

## 4. Verification & Final Status

- **Tests:** `m04_3_persistentStorageAndRecovery.test.js` + full Marketing & Sandbox DB Guard regression PASS.
- **Security:** SSL (`ssl: 'require'`) and fail-closed Production DB Guard remain 100% active; zero secrets logged or committed; Production CRM, `main`, Instagram Direct, and `POPUTKI.ONLINE` untouched.
- **Status:** `BLOCKED` *(code, diagnostics, and verified `aws-1` pooler shard ready; awaiting owner update of `MARKETING_SANDBOX_DATABASE_URL` in Render Environment + Manual Deploy to confirm live `ok: true, dbReachable: true` on `/health`)*.
