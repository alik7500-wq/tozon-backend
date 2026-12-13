# M04.4C Phase C2.4 — End-to-End Test Plan (Live Meta Lead Ads in Sandbox)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Pipeline:** `Meta Instant Form ("TOZON PLAZA — CRM Integration Test") → Render Webhook → Supabase Sandbox Queue (sxhbruwgjaeoritzpmkh) → LiveMetaLeadAdsProvider (GET-only) → LeadNormalizer (RU/TG, E.164) → Business Deduplication → SandboxCrmIntakeService (Project 3 Round-Robin) → Immutable Attribution Touchpoint`

---

## 1. Attribution & Contact Fields Captured (Only When Present in Meta Response)

- `Meta Lead ID` (`external_lead_id` / `leadgen_id`)
- `Page ID` (`1353508414520413`)
- `Form ID` (from newly created test Instant Form)
- `Campaign ID`, `Ad Set ID`, `Ad ID` (stored if present; marked `UNVERIFIED_ON_TEST_TOOL` if omitted by Meta Testing Tool — NEVER fabricated)
- `created_time` (ISO-8601)
- `platform` (`FACEBOOK_LEAD_ADS` / `INSTAGRAM_LEAD_ADS` only when confirmed)
- `Project ID` (`3` — TOZON PLAZA, resolved strictly from `mkt_lead_channel_bindings`)

---

## 2. Pre-Verified Guarantees (Local + Cloud Mock)

- Idempotency & repeat delivery dedup (`UNIQUE(external_source, external_lead_id)` + `APPEND_REPEAT_TOUCHPOINT`).
- Cross-project isolation (unknown pages quarantined; Project 3 binding isolated from all other projects).
- Webhook HMAC-SHA256 verification before DB write; HTTP `503` on DB outage (never `200`).
- Zero PII in technical logs; zero writes to Production CRM.

---

## 3. Execution Gate

Live E2E execution (`scripts/runM044cLiveE2e.mjs --i-approve-live-meta-test-lead --page-id=1353508414520413 --form-id=<NEW_FORM_ID> --project-id=3`) starts **ONLY** after:
1. Owner completes `dry-run` + approves `execute` subscription (`appSubscribed: true, leadgenSubscribed: true`).
2. Owner creates test Instant Form `TOZON PLAZA — CRM Integration Test`.
3. Owner gives explicit authorization for 1 synthetic test lead submission via Meta Lead Ads Testing Tool.
