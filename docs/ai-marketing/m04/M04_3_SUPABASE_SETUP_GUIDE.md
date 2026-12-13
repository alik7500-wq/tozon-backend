# M04.3 — Supabase Marketing Sandbox Setup Guide (Owner Instructions)

> **IMPORTANT:** This guide creates a **brand-new, completely isolated** Supabase project for Marketing Sandbox only.  
> **NEVER** use the Production TOZON CRM Supabase project (`yeslzrrcwgcqfxhgbrqk`) or POPUTKI.ONLINE.

---

## 1. Cost & Tier Check

- **Supabase Free Plan:** **$0 / month**
  - Includes 500 MB PostgreSQL storage, unlimited API requests, RLS, and PgBouncer Transaction Pooler.
  - Limit: up to **2 active Free projects** per Supabase organization (note: free projects pause after 7 days of inactivity — sending 1 webhook or health check keeps it active).
- **If your Supabase organization already has 2 active Free projects:**
  - Option A ($0): create a separate Supabase Organization for Sandbox, OR
  - Option B ($25/month): upgrade to Supabase Pro — **do not upgrade without owner approval**.

---

## 2. Step-by-Step: Create the Isolated Supabase Sandbox Project

1. Open [Supabase Dashboard](https://supabase.com/dashboard) → **New Project**.
2. Set:
   - **Name:** `tozon-marketing-sandbox`
   - **Database Password:** generate a strong random password (save it in your password manager — **never** paste it into Git or chat).
   - **Region:** `Central EU (Frankfurt)` (`eu-central-1`) — closest low-latency region to Render EU / Tajikistan.
   - **Plan:** **Free ($0/mo)**.
3. Wait ~2 minutes for provisioning to complete.

---

## 3. Apply the Marketing Sandbox SQL Schema (085–089)

1. In the new **`tozon-marketing-sandbox`** project, open **SQL Editor → New Query**.
2. Copy the entire contents of:
   `D:\tozon-crm-marketing\server\docs\ai-marketing\m04\sql\supabase_marketing_sandbox_bootstrap.sql`
3. Click **Run** and confirm `Success. No rows returned`.
4. Verify tables & RLS in SQL Editor:
   ```sql
   SELECT relname, relrowsecurity, relforcerowsecurity
   FROM pg_class
   WHERE relnamespace = 'public'::regnamespace
     AND relname LIKE 'mkt_%'
   ORDER BY relname;
   ```
   Expected: **6 tables** (`mkt_deal_attributions`, `mkt_lead_channel_bindings`, `mkt_lead_ingest_queue`, `mkt_lead_processing_attempts`, `mkt_lead_recovery_checkpoints`, `mkt_lead_touchpoints`), all with `relrowsecurity = true` and `relforcerowsecurity = true`.

---

## 4. Connect Render (`tozon-marketing-webhook-sandbox`) to Supabase Sandbox

1. In **`tozon-marketing-sandbox`**, click **Connect** (top bar) → **Transaction pooler** (port **`6543`**, IPv4-compatible with Render Free Tier) or **Session pooler** (port **`5432`**, also IPv4-compatible).
2. Copy the URI **verbatim** from Supabase Connect (for project `sxhbruwgjaeoritzpmkh`, the verified shard is **`aws-1-eu-central-1.pooler.supabase.com`**, NOT `aws-0` and NOT `db.<ref>.supabase.co` which is IPv6-only). Replace `[YOUR-PASSWORD]` (URL-encode special characters like `@`, `#`, `?`, `%`, `/` if present) and ensure `?sslmode=require`:
   ```text
   postgresql://postgres.sxhbruwgjaeoritzpmkh:<URL_ENCODED_PASSWORD>@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require
   ```
3. Open **Render Dashboard → `tozon-marketing-webhook-sandbox` → Environment** and add/update ONLY these 2 variables:
   - `MARKETING_LEAD_ADS_STORAGE_MODE` = `postgres`
   - `MARKETING_SANDBOX_DATABASE_URL` = `<Transaction Pooler URI from step 2>`
4. Keep all existing safety flags **unchanged**:
   - `MARKETING_LEAD_ADS_ENABLED=false`
   - `MARKETING_LEAD_ADS_PROVIDER=mock`
   - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=false`
   - `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`
   - `MARKETING_AI_LIVE_ENABLED=false`
   - `META_API_VERSION=v27.0`
5. Click **Manual Deploy → Deploy latest commit** (`feat/ai-marketing`).
6. Verify `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` returns:
   - `ok: true`
   - `dbMode: "PERSISTENT_POSTGRES_SANDBOX"`
   - `ephemeralStorage: false`
   - `dbReachable: true`
   - `isMock: true`
   - `webhookEnabled: true`
   - `workerEnabled: false`

---

## 5. Preparation Checklist for Future Live Lead Retrieval (M04.4 — Do NOT Enable Yet)

Before enabling Live Meta Lead retrieval in a later stage, verify in Meta Business Settings:
1. App `TOZON AI Marketing` (`1693612795557994`) has permissions ready:
   - `leads_retrieval`
   - `pages_manage_metadata`
   - `pages_read_engagement`
   - `pages_show_list`
2. **Business Settings → Integrations → Leads Access**: assign System User `TozonMarketing` / App `TOZON AI Marketing` to the TOZON PLAZA Facebook Page.
3. Generate a separate **Page Access Token** scoped to Lead Ads (do **not** modify the existing `ads_read` token).
4. Bind the real TOZON PLAZA `meta_page_id` to `project_id = 3` in `public.mkt_lead_channel_bindings`.
