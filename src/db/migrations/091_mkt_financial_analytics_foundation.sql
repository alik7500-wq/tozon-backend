-- M05.1 Draft Migration: Marketing Financial Analytics Foundation (Sandbox / PGlite ONLY)
-- IMPORTANT: NEVER apply to Production DB (yeslzrrcwgcqfxhgbrqk) without explicit Owner approval.

-- 1. Historical FX Rate Snapshots (USD <-> TJS on exact operation date, integer micro-rate precision)
CREATE TABLE IF NOT EXISTS public.mkt_fx_rate_snapshots (
  id BIGSERIAL PRIMARY KEY,
  rate_date DATE NOT NULL,
  base_currency TEXT NOT NULL CHECK (base_currency IN ('USD', 'TJS')),
  quote_currency TEXT NOT NULL CHECK (quote_currency IN ('USD', 'TJS')),
  rate_numeric NUMERIC(14, 6) NOT NULL CHECK (rate_numeric > 0),
  source_name TEXT NOT NULL DEFAULT 'NBT_OFFICIAL',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mkt_fx_diff_currency CHECK (base_currency <> quote_currency),
  CONSTRAINT uq_mkt_fx_date_pair UNIQUE (rate_date, base_currency, quote_currency)
);

-- 2. Append-Only Audit Log for Manual Attribution Source Overrides
CREATE TABLE IF NOT EXISTS public.mkt_financial_source_overrides (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('LEAD', 'DEAL', 'CONTRACT')),
  entity_id BIGINT NOT NULL,
  previous_source_code TEXT,
  new_source_code TEXT NOT NULL CHECK (new_source_code IN (
    'META_LEAD_ADS', 'FACEBOOK_LEAD_ADS', 'INSTAGRAM_LEAD_ADS',
    'ORGANIC', 'DIRECT', 'REFERRAL', 'WEBSITE', 'WHATSAPP', 'TELEGRAM', 'UNKNOWN'
  )),
  new_campaign_id TEXT,
  new_adset_id TEXT,
  new_ad_id TEXT,
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 5),
  actor_user_id BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_fso_project_entity
  ON public.mkt_financial_source_overrides (project_id, entity_type, entity_id, created_at DESC);

-- 3. Explicit Test / Synthetic / E2E Exclusion Rules Registry (never deletes underlying test records)
CREATE TABLE IF NOT EXISTS public.mkt_analytics_test_exclusions (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT,
  rule_type TEXT NOT NULL CHECK (rule_type IN (
    'META_FORM_ID', 'EXTERNAL_LEAD_ID', 'PHONE_PREFIX', 'EMAIL_EXACT', 'MARKER_TAG'
  )),
  match_value TEXT NOT NULL,
  reason TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_ate_rule UNIQUE (organization_id, rule_type, match_value)
);

-- Enforce strict RLS + FORCE RLS + REVOKE ALL from PUBLIC, anon, authenticated
ALTER TABLE public.mkt_fx_rate_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_fx_rate_snapshots FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_financial_source_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_financial_source_overrides FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_analytics_test_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_analytics_test_exclusions FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM anon;
    REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM anon;
    REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM authenticated;
    REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM authenticated;
    REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM authenticated;
  END IF;
END $$;
