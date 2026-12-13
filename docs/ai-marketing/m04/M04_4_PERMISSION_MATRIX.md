# M04.4 — Permission Matrix (Meta API, CRM RBAC & Supabase Sandbox RLS)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Scope:** Marketing Sandbox (`tozon-marketing-sandbox` / `sxhbruwgjaeoritzpmkh`)  
**Policy:** Least Privilege & Fail-Closed by Default (DO NOT request new Meta permissions or enable Live Worker without separate owner sign-off)

---

## 1. Meta Marketing / Lead Ads API Permissions Matrix

| Permission / Setting | Purpose in M04.4 | Required for Mock E2E (M04.4A/B)? | Required for Live Lead Retrieval (M04.4C)? | Current Status |
|---|---|---|---|---|
| `ads_read` | Existing M01/M02 campaign/insights read-only adapter (`META_ACCESS_TOKEN`) | No (already active in M01) | Separate token — **DO NOT MODIFY** | Active (keep isolated) |
| `leads_retrieval` | `GET /v27.0/{leadgen_id}` and `GET /v27.0/{form_id}/leads` (Recovery Sync) | No | **YES (Mandatory)** | Ready for testing in App `1693612795557994` |
| `pages_manage_metadata` | Subscribe Facebook Page to `leadgen` webhook field | No (already subscribed) | **YES (Mandatory)** | Ready for testing |
| `pages_read_engagement` | Read Page metadata & generate Page Access Token for Lead Ads | No | **YES (Mandatory)** | Owner to verify before M04.4C |
| `pages_show_list` | List Pages accessible to System User / Page token issuance | No | **YES (Mandatory)** | Owner to verify before M04.4C |
| **Leads Access Manager** | Explicitly grants App `1693612795557994` / System User `TozonMarketing` access to TOZON PLAZA Page leads | No | **YES (Mandatory — Meta returns `#200` / `#10` without it)** | Owner to configure in Business Settings → Integrations → Leads Access |
| `ads_management` | Create/edit ads or budgets | **FORBIDDEN** | **FORBIDDEN** | Strictly blocked |
| `business_management` | Mutate Business Manager assets | **FORBIDDEN** | **FORBIDDEN** | Strictly blocked |

### Token Separation Rule
- **Existing `META_ACCESS_TOKEN` (`ads_read`):** untouched, used strictly by M01/M02 insights.
- **Dedicated `META_LEAD_ADS_PAGE_TOKEN`:** separate Page Access Token for Lead Ads GET-only retrieval; never committed to Git, never logged, never shared with Instagram Direct or POPUTKI.ONLINE.

---

## 2. CRM RBAC & Project Isolation Matrix (`marketingAccess.js`)

Existing roles and `access.v2` matrix users are NOT auto-granted new M04 permissions (fail-closed):

| Endpoint / Action | Required Permission | `ADMIN` | `DIRECTOR` | `MARKETING_MANAGER` | `ROP` / `SALES_MANAGER` | `CASHIER` / Unauthenticated | Project Isolation Scope |
|---|---|---|---|---|---|---|---|
| `GET /webhooks/meta-leadgen` | Meta `verify_token` | Public (token-gated) | Public (token-gated) | Public (token-gated) | Public (token-gated) | Public (token-gated) | N/A |
| `POST /webhooks/meta-leadgen` | Meta `X-Hub-Signature-256` | Public (HMAC-gated) | Public (HMAC-gated) | Public (HMAC-gated) | Public (HMAC-gated) | Public (HMAC-gated) | Resolved strictly from `mkt_lead_channel_bindings` (external `project_id` ignored) |
| `GET /lead-ads/bindings` | `marketing.leads.view` | All projects | Allowed projects | Allowed projects | Denied by default | `403` | `getAllowedMarketingProjectIds(req.user)` |
| `POST/PATCH /lead-ads/bindings` | `marketing.leads.manage` | All projects | Explicit grant only | Explicit grant only | Denied | `403` | Must own target `project_id` |
| `GET /lead-ads/dlq` | `marketing.leads.view` | All projects | Allowed projects | Allowed projects | Denied by default | `403` | Filtered by `allowedProjectIds` |
| `POST /lead-ads/dlq/:id/replay` | `marketing.leads.manage` | All projects | Explicit grant only | Explicit grant only | Denied | `403` | `403` on cross-project or unassigned quarantine for non-admins |
| `POST /lead-ads/worker/run-once` | `marketing.leads.manage` | Allowed (if worker flag ON) | Explicit grant only | Explicit grant only | Denied | `403` | Requires `MARKETING_LEAD_ADS_WORKER_ENABLED=true` |
| `POST /lead-ads/recovery/sync` | `marketing.leads.manage` | Allowed (if recovery flag ON) | Explicit grant only | Explicit grant only | Denied | `403` | Requires `MARKETING_LEAD_ADS_RECOVERY_ENABLED=true` + project access |
| `GET /lead-ads/sandbox-leads` | `marketing.leads.view` | All projects | Allowed projects | Allowed projects | Denied by default | `403` | Filtered by `allowedProjectIds`; masked PII unless explicitly authorized |

---

## 3. Supabase Marketing Sandbox (`sxhbruwgjaeoritzpmkh`) Database Permissions

Applies to all existing `085`–`089` tables AND planned `090_mkt_sandbox_crm_intake.sql` tables (`mkt_sandbox_contacts`, `mkt_sandbox_managers`, `mkt_sandbox_leads`):

| PostgreSQL Role | `SELECT` | `INSERT` | `UPDATE` | `DELETE` | RLS Enforcement |
|---|---|---|---|---|---|
| `PUBLIC` | **REVOKED** | **REVOKED** | **REVOKED** | **REVOKED** | `ENABLE + FORCE RLS` |
| `anon` | **REVOKED** | **REVOKED** | **REVOKED** | **REVOKED** | `ENABLE + FORCE RLS` |
| `authenticated` | **REVOKED** | **REVOKED** | **REVOKED** | **REVOKED** | `ENABLE + FORCE RLS` |
| Sandbox Backend (`postgres.sxhbruwgjaeoritzpmkh` via TLS Pooler `6543`) | Controlled by Backend RBAC & Repository | Controlled by Backend RBAC & Repository | Controlled (prohibited on append-only `mkt_lead_touchpoints`) | Prohibited on audit/touchpoint tables | Enforced via Backend + DB triggers |

---

## 4. Feature Flag Safety Defaults (Fail-Closed)

| Flag | Default | Purpose |
|---|---|---|
| `MARKETING_LEAD_ADS_ENABLED` | `false` | Master switch for Live Meta Lead Ads API |
| `MARKETING_LEAD_ADS_PROVIDER` | `mock` | Forces `MockMetaLeadAdsProvider` until explicitly switched to `live` |
| `MARKETING_LEAD_ADS_WEBHOOK_ENABLED` | `true` (Sandbox) | Allows signed webhook ingestion |
| `MARKETING_LEAD_ADS_WORKER_ENABLED` | `false` | Keeps queue worker OFF until M04.4B approval |
| `MARKETING_LEAD_ADS_RECOVERY_ENABLED` | `false` | Keeps on-demand Recovery Sync OFF until approved |
| `MARKETING_AI_LIVE_ENABLED` | `false` | Keeps paid OpenAI calls OFF |
