# M04.4B — Database Security Report (10-Table Sandbox Schema Audit)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Target Sandbox DB:** `sxhbruwgjaeoritzpmkh` (isolated org `TOZON AI Marketing`)  
**Production Impact:** ZERO (`yeslzrrcwgcqfxhgbrqk` and `POPUTKI.ONLINE` untouched & actively blocked fail-closed)

---

## 1. 10-Table RLS, FORCE RLS & Privilege Revocation Audit

Verified BOTH in isolated PostgreSQL (`m04_4b_full18Scenarios.test.js`) AND in **Live Cloud Supabase Sandbox (`sxhbruwgjaeoritzpmkh`)** by owner execution of `runM044bCloudAcceptance.mjs` across all 10 `mkt_*` tables (`085`–`090`):

1. `public.mkt_deal_attributions`
2. `public.mkt_lead_binding_audit_log`
3. `public.mkt_lead_channel_bindings`
4. `public.mkt_lead_ingest_queue`
5. `public.mkt_lead_processing_attempts`
6. `public.mkt_lead_recovery_checkpoints`
7. `public.mkt_lead_touchpoints`
8. `public.mkt_sandbox_contacts`
9. `public.mkt_sandbox_leads`
10. `public.mkt_sandbox_managers`

**Verified Guarantees on ALL 10 tables:**
- `relrowsecurity = true` (`ENABLE ROW LEVEL SECURITY`)
- `relforcerowsecurity = true` (`FORCE ROW LEVEL SECURITY`)
- `has_table_privilege('public', oid, 'SELECT'|'INSERT'|'UPDATE'|'DELETE') = false`
- `REVOKE ALL` from `anon` and `authenticated` in migration SQL (`089` + `090`)
- `pg_views` count for `mkt_*` = **0** (no views bypassing RLS)
- `pg_proc` `SECURITY DEFINER` count for `mkt_*` = **0** (no RPC privilege escalation)

---

## 2. Application & Transport Security Verification

- **Webhook HMAC-SHA256:** Verified live on Render (`401` missing, `403` invalid) & locally.
- **RBAC & Project Isolation:** Verified across bindings, DLQ, replay, worker trigger, recovery sync, and sandbox leads (`403` fail-closed).
- **PII & Secret Protection:** Masked contact previews in technical DTOs (`maskFullName`, `maskPhone`, `maskEmail`); zero raw phones, passwords, tokens, or URIs in logs or HTTP errors.
- **Rate Limiting & Concurrency:** `429` on rapid worker/recovery triggers; `409` on in-flight worker overlap; DB partial unique indexes prevent parallel duplicate contacts/leads.
- **Production DB & Live Meta Guard:** `m03_4_sandboxDbGuard.test.js` 4/4 PASS + `assertSafeMarketingSandboxDbUrl` fail-closed + `MARKETING_LEAD_ADS_PROVIDER=mock` & `MARKETING_LEAD_ADS_ENABLED=false`.
- **Cloud E2E Security Confirmation (`d84704e`):** `quarantined_preserved = 1`, zero cross-project leakage between Project 101 (10 leads) and Project 102 (1 lead), zero secrets or raw PII in Render/script logs, permanent worker remains OFF (`workerEnabled: false`).
