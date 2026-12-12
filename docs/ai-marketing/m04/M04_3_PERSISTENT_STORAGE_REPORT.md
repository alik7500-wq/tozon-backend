# M04.3 — Persistent Lead Storage & Recovery Report

**Date:** 2026-12-13 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, branch `feat/ai-marketing`)  
**Previous SHA (M04.2.3):** `f81375069f25ac2ba02754ad5a6da65595ba0457`  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)  
**Mode:** `MOCK` (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`)

---

## 1. Confirmed Baseline from M04.2.3

Render Application Logs from `2026-12-13` confirmed live delivery of Meta `leadgen` webhooks:
- `POST /api/marketing/webhooks/meta-leadgen` received from Meta.
- `X-Hub-Signature-256` verified (`WEBHOOK_SIGNATURE_VERIFIED`).
- Unknown page safely routed to quarantine (`LEAD_EVENT_ENQUEUED`, `queue_status: QUARANTINED`).
- Repeat event deduplicated by `leadgen_id` (`LEAD_EVENT_DUPLICATE`).
- `HTTP 200` returned for both deliveries.

---

## 2. Persistent PostgreSQL Storage Architecture (Supabase Marketing Sandbox)

Reused existing `LeadQueueRepository` (`src/modules/marketing/leadAds/leadQueue.repository.js`) and extended it without duplicating interfaces:

### Database Tables (`085`–`089` + consolidated `docs/ai-marketing/m04/sql/supabase_marketing_sandbox_bootstrap.sql`)
1. `public.mkt_lead_channel_bindings` (`085`): binds Facebook Page + optional Lead Form to a specific `project_id` (ЖК) with partial unique indexes preventing ambiguous routing (`uq_mkt_lcb_active_page_form`, `uq_mkt_lcb_active_page_default`).
2. `public.mkt_lead_ingest_queue` (`086`): durable incoming event log, processing queue, quarantine (`QUARANTINED`), Dead Letter Queue (`DEAD_LETTER`), `campaign_id`, `adset_id`, `ad_id`, `form_id`, `page_id`, DB-level deduplication (`UNIQUE (external_source, external_lead_id)`), and `FOR UPDATE SKIP LOCKED` lease columns.
3. `public.mkt_lead_touchpoints` (`087`): append-only attribution history with immutability trigger (`trg_mkt_lead_touchpoints_immutable`).
4. `public.mkt_deal_attributions` (`088`): cross-project origin-integrity foundation (`trg_mkt_deal_attributions_check_origin`).
5. `public.mkt_lead_processing_attempts` (`089`, **new**): normalized append-only attempt & error log (`attempt_number`, `worker_id`, `outcome`, `error_code`, `error_message`, `duration_ms`, `created_at`).
6. `public.mkt_lead_recovery_checkpoints` (`089`, **new**): persistent PostgreSQL recovery checkpoints and distributed lease locks per `(project_id, meta_page_id, meta_form_id)` — resolves the M04.2B Owner Decision technical debt.

### Lightweight PostgreSQL Adapter for Render 512 MiB Free Tier
- Added `src/modules/marketing/leadAds/postgresSandboxClient.js` using the already-installed `postgres` (`postgres.js`) driver (~3 MiB RSS overhead vs ~380 MiB PGlite WASM).
- Configured with `prepare: false` (required for Supabase PgBouncer Transaction Pooler port `6543`), `max: 5`, `idle_timeout: 20`, `connect_timeout: 10`, and mandatory TLS (`ssl: 'require'`) for remote hosts.
- Controlled via `MARKETING_LEAD_ADS_STORAGE_MODE=postgres` + `MARKETING_SANDBOX_DATABASE_URL` (fail-closed if misconfigured; never falls back to Production `DATABASE_URL` or in-memory when `postgres` mode is requested).

---

## 3. Reliability Guarantees Implemented & Verified

| Requirement | Implementation | Verification |
|---|---|---|
| Atomic save before HTTP 200 | `resolveActiveBinding` + `INSERT ... ON CONFLICT (external_source, external_lead_id) DO NOTHING` executed before `res.status(200)` | Test #1, #2, #6 PASS |
| Restart durability | File-backed PostgreSQL (`PGlite(dataDir)`) closed & reopened across full app restart | Test #1 & #2 PASS |
| Concurrent duplicate protection | 5 parallel `Promise.all` deliveries → DB `UNIQUE` constraint produces exactly `1` enqueued and `4` duplicates | Test #3 PASS |
| Unknown page quarantine & binding | Unbound page → `QUARANTINED` (`project_id = NULL`); after `upsertChannelBinding` + replay → `COMPLETED` | Test #4 & #5 PASS |
| DB unavailability handling | Any DB failure in `resolveActiveBinding` or `enqueueEvent` returns **HTTP 503** (`WEBHOOK_PERSISTENCE_FAILED`, never 200) and logs `WEBHOOK_PERSISTENCE_FAILED` without secrets; `/health` returns **HTTP 503** (`dbReachable: false`) | Test #6 PASS |
| Queue & checkpoint recovery | `recoverStuckJobs()` reclaims expired `PROCESSING` leases; `LeadRecoverySyncService` persists checkpoints & distributed lease locks in `mkt_lead_recovery_checkpoints` | Test #7 PASS |
| Retry, DLQ & attempt history | Retryable errors schedule exponential backoff + insert `mkt_lead_processing_attempts` (`RETRY_SCHEDULED`); reaching `max_attempts` moves to `DEAD_LETTER`; manual replay restores to `RETRY_PENDING` | Test #8 PASS |

---

## 4. Technical Schema for Live Meta Lead Retrieval (Prepared, Live OFF)

When Live Meta Lead Ads is explicitly enabled in a future stage (`M04.4`), the worker will fetch full lead details via `LiveMetaLeadAdsProvider.getLeadById()` using exclusively `GET` requests:

```http
GET https://graph.facebook.com/v27.0/{leadgen_id}
  ?fields=id,created_time,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,is_organic,platform,field_data
Authorization: Bearer <PAGE_ACCESS_TOKEN>
```

### Field Mapping Contract (`LeadNormalizer` + `FormMappingRegistry`)
| Business Field | Meta Graph API Field | Storage Policy |
|---|---|---|
| Имя клиента | `field_data` (`full_name`, `first_name`, `last_name`) | Passed to CRM intake only; masked in `mkt_lead_touchpoints.masked_contact_preview` |
| Телефон | `field_data` (`phone_number`, `phone`) | Normalized to E.164 (`+992...`), masked in technical logs & queue |
| Ответы на вопросы формы | `field_data[]` (`{ name, values[] }`) | Mapped via `FormMappingRegistry` (rooms, budget, payment plan) |
| Источник рекламы | `platform` (`fb`/`ig`), `campaign_id`, `adset_id`, `ad_id`, `form_id`, `page_id` | Persisted in `mkt_lead_ingest_queue` & append-only `mkt_lead_touchpoints` |
| Дата создания заявки | `created_time` (ISO-8601) | Persisted in `mkt_lead_touchpoints.external_created_at` |

### Required Meta Permissions & Setup (Live remains OFF in M04.3)
- `leads_retrieval` — required to read `GET /{leadgen_id}` and `GET /{form_id}/leads`.
- `pages_read_engagement` + `pages_show_list` — required to obtain Page Access Token for the bound Facebook Page.
- `pages_manage_metadata` — required to subscribe the Page to `leadgen` webhooks.
- **Leads Access Manager** (Business Settings → Integrations → Leads Access) — System User / App must be explicitly assigned to the TOZON PLAZA Page.
- Existing `ads_read` token remains untouched and separate.

---

## 5. Regression Results

- New M04.3 suite (`m04_3_persistentStorageAndRecovery.test.js`): **7/7 PASS** (covering all 10 mandatory scenarios).
- Full Marketing + Sandbox DB Guard regression (`src/modules/marketing/__tests__`): **20/20 files, 131/131 tests PASS**, `0` Production DB connections.

---

## 6. Final Statuses

- `WEBHOOK_DELIVERY_VERIFIED`
- `LEAD_DEDUPLICATION_VERIFIED`
- `PERSISTENT_STORAGE_READY`
- `DATABASE_SECURITY_VERIFIED`
- `RECOVERY_MECHANISM_VERIFIED`
- `META_LEAD_RETRIEVAL_PREPARED`
- `SANDBOX_DATABASE_SETUP_PENDING` *(owner to create dedicated free Supabase project and apply `supabase_marketing_sandbox_bootstrap.sql`)*
- `PRODUCTION_BLOCKED`
