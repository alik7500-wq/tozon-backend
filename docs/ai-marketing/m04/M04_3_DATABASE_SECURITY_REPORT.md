# M04.3 — Database Security Report (Marketing Sandbox PostgreSQL)

**Date:** 2026-12-13 (Asia/Dushanbe)  
**Scope:** Isolated Marketing Sandbox PostgreSQL (`085`–`089`) & `postgresSandboxClient.js`  
**Production Impact:** ZERO (Production TOZON CRM, POPUTKI.ONLINE, and Instagram Direct are untouched and actively blocked fail-closed)

---

## 1. Row-Level Security (RLS) & Least-Privilege Access

Applied in `089_mkt_lead_persistent_recovery.sql` and `docs/ai-marketing/m04/sql/supabase_marketing_sandbox_bootstrap.sql` across all 6 marketing lead tables:

| Table | `ENABLE RLS` | `FORCE RLS` | `REVOKE ALL` from `PUBLIC` | `REVOKE ALL` from `anon` | `REVOKE ALL` from `authenticated` |
|---|---|---|---|---|---|
| `public.mkt_lead_channel_bindings` | YES | YES | YES | YES | YES |
| `public.mkt_lead_ingest_queue` | YES | YES | YES | YES | YES |
| `public.mkt_lead_touchpoints` | YES | YES | YES | YES | YES |
| `public.mkt_deal_attributions` | YES | YES | YES | YES | YES |
| `public.mkt_lead_processing_attempts` | YES | YES | YES | YES | YES |
| `public.mkt_lead_recovery_checkpoints` | YES | YES | YES | YES | YES |

- **Zero direct client access:** Neither Supabase PostgREST `anon` nor `authenticated` JWTs can read, insert, update, or delete any queue, binding, attempt, or checkpoint row.
- **Verified in Postgres catalog** (`pg_class.relrowsecurity = true`, `pg_class.relforcerowsecurity = true`, `has_table_privilege('public', ..., 'SELECT'/'INSERT') = false`) by automated test #9 in `m04_3_persistentStorageAndRecovery.test.js`.

---

## 2. Fail-Closed Production Database Isolation Guard

Implemented in `src/modules/marketing/leadAds/postgresSandboxClient.js` (`assertSafeMarketingSandboxDbUrl`):

1. **Dedicated env var only:** Reads strictly `MARKETING_SANDBOX_DATABASE_URL` — NEVER falls back to `DATABASE_URL` or `SUPABASE_URL`.
2. **Explicit Production & POPUTKI denylist:** Immediately throws `FATAL_MARKETING_SANDBOX_PRODUCTION_DB_FORBIDDEN` before opening any socket if the URI host, username, or database path contains:
   - `yeslzrrcwgcqfxhgbrqk` (TOZON CRM Production Supabase project ref), or
   - `poputki` (POPUTKI.ONLINE).
3. **Production env collision check:** Rejects `MARKETING_SANDBOX_DATABASE_URL` if it equals `process.env.DATABASE_URL`.
4. **Mandatory TLS for remote hosts:** Rejects `sslmode=disable` for any non-localhost host (`FATAL_MARKETING_SANDBOX_SSL_REQUIRED`) and enforces `ssl: 'require'`.
5. **Fail-closed on missing/malformed config:** If `MARKETING_LEAD_ADS_STORAGE_MODE=postgres` and `MARKETING_SANDBOX_DATABASE_URL` is missing or malformed, startup fails immediately instead of silently degrading to ephemeral memory.
6. **Zero credential leakage:** Raw connection strings and passwords are NEVER included in error messages, HTTP responses, or structured logs (`scrubSecretsAndPii` + URI redaction verified by automated tests #6 and #10).

---

## 3. Cross-Project Isolation & RBAC

- **Webhook routing:** External `project_id` in Meta payloads is strictly ignored; `project_id` is resolved exclusively from active `mkt_lead_channel_bindings` (`meta_page_id`, `meta_form_id`). Unknown pages are isolated in `QUARANTINED` with `project_id = NULL`.
- **DLQ & Quarantine inspection (`GET /api/marketing/lead-ads/dlq`):** Requires `marketing.leads.view` and filters strictly by `getAllowedMarketingProjectIds(req.user)`.
- **DLQ & Quarantine replay (`POST /api/marketing/lead-ads/dlq/:id/replay`):** Hardened in M04.3 — requires `marketing.leads.manage` AND verifies `allowedProjectIds` against `target.project_id`. Cross-project replay attempts return `403 MARKETING_LEADS_PROJECT_FORBIDDEN` (verified by test #9).

---

## 4. PII Minimization & Secret Protection

- `mkt_lead_ingest_queue.sanitized_payload` stores ONLY non-PII Meta identifiers (`leadgen_id`, `page_id`, `form_id`, `ad_id`, `adset_id`, `created_time`).
- `mkt_lead_processing_attempts.error_message` and `mkt_lead_ingest_queue.last_error_message` pass through `scrubSecretsAndPii(...)` removing phones, emails, Bearer/Meta/OpenAI tokens, App Secret, Verify Token, and DB URIs.
- `.env.marketing.local` remains excluded from Git; zero secrets committed to `feat/ai-marketing`.

---

## 5. Security Verification Status

- `DATABASE_SECURITY_VERIFIED`
- `PRODUCTION_BLOCKED`
