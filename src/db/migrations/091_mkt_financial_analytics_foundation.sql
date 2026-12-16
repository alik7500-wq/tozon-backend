-- M05.1 / M05.3.1 Migration: Marketing Financial Analytics Foundation (Sandbox / PGlite ONLY)
-- IMPORTANT: NEVER apply to Production DB (yeslzrrcwgcqfxhgbrqk) without explicit Owner approval.

-- 1. Historical FX Rate Snapshots (USD <-> TJS on exact operation date, multi-source priority support)
CREATE TABLE IF NOT EXISTS public.mkt_fx_rate_snapshots (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  rate_date DATE NOT NULL,
  base_currency TEXT NOT NULL CHECK (base_currency IN ('USD', 'TJS')),
  quote_currency TEXT NOT NULL CHECK (quote_currency IN ('USD', 'TJS')),
  rate_numeric NUMERIC(14, 6) NOT NULL CHECK (rate_numeric > 0),
  source_name TEXT NOT NULL DEFAULT 'NBT_OFFICIAL' CHECK (source_name IN (
    'NBT_OFFICIAL', 'CRM_INTERNAL_RATE', 'MANUAL_OVERRIDE'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mkt_fx_diff_currency CHECK (base_currency <> quote_currency),
  CONSTRAINT uq_mkt_fx_org_date_pair_source UNIQUE (organization_id, rate_date, base_currency, quote_currency, source_name)
);

CREATE INDEX IF NOT EXISTS idx_mkt_fx_lookup
  ON public.mkt_fx_rate_snapshots (organization_id, base_currency, quote_currency, rate_date DESC);

-- 2. Append-Only Audit Log for Manual Attribution Source Overrides (strictly project-isolated)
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
  ON public.mkt_financial_source_overrides (organization_id, project_id, entity_type, entity_id, created_at DESC);

-- 3. Explicit Test / Synthetic / E2E Exclusion Rules Registry (project-isolated & org-wide, never deletes records)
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
  CONSTRAINT uq_mkt_ate_rule UNIQUE NULLS NOT DISTINCT (organization_id, project_id, rule_type, match_value)
);

CREATE INDEX IF NOT EXISTS idx_mkt_ate_org_project_active
  ON public.mkt_analytics_test_exclusions (organization_id, project_id, is_active);

-- Enforce strict RLS + FORCE RLS on all 3 tables
ALTER TABLE public.mkt_fx_rate_snapshots ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_fx_rate_snapshots FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_financial_source_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_financial_source_overrides FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_analytics_test_exclusions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_analytics_test_exclusions FORCE ROW LEVEL SECURITY;

-- REVOKE ALL from PUBLIC on tables AND BIGSERIAL sequences
REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM PUBLIC;

REVOKE ALL ON SEQUENCE public.mkt_fx_rate_snapshots_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.mkt_financial_source_overrides_id_seq FROM PUBLIC;
REVOKE ALL ON SEQUENCE public.mkt_analytics_test_exclusions_id_seq FROM PUBLIC;

-- REVOKE ALL from Supabase client roles (anon, authenticated) on tables AND BIGSERIAL sequences
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM anon;
    REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM anon;
    REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM anon;
    REVOKE ALL ON SEQUENCE public.mkt_fx_rate_snapshots_id_seq FROM anon;
    REVOKE ALL ON SEQUENCE public.mkt_financial_source_overrides_id_seq FROM anon;
    REVOKE ALL ON SEQUENCE public.mkt_analytics_test_exclusions_id_seq FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_fx_rate_snapshots FROM authenticated;
    REVOKE ALL ON TABLE public.mkt_financial_source_overrides FROM authenticated;
    REVOKE ALL ON TABLE public.mkt_analytics_test_exclusions FROM authenticated;
    REVOKE ALL ON SEQUENCE public.mkt_fx_rate_snapshots_id_seq FROM authenticated;
    REVOKE ALL ON SEQUENCE public.mkt_financial_source_overrides_id_seq FROM authenticated;
    REVOKE ALL ON SEQUENCE public.mkt_analytics_test_exclusions_id_seq FROM authenticated;
  END IF;
END $$;
