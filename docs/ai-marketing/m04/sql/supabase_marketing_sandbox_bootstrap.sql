-- TOZON AI Marketing Sandbox — Consolidated Supabase PostgreSQL Bootstrap (085-089)
-- IMPORTANT: Run ONLY in the dedicated Marketing Sandbox Supabase project.
-- NEVER run in Production TOZON CRM or POPUTKI.ONLINE.

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- === src/db/migrations/085_mkt_lead_channel_bindings.sql ===
-- M04.1 Draft Migration: Multi-Project Marketing Lead Channel Bindings
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_lead_channel_bindings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  channel_type TEXT NOT NULL CHECK (channel_type IN (
    'META_LEAD_ADS',
    'WEBSITE_UTM',
    'WHATSAPP',
    'TELEGRAM',
    'INSTAGRAM_DIRECT_REF'
  )),
  meta_page_id TEXT NOT NULL,
  meta_ad_account_id TEXT,
  meta_form_id TEXT,
  auth_config_ref TEXT,
  encrypted_page_token TEXT,
  sla_first_contact_minutes INTEGER NOT NULL DEFAULT 15 CHECK (sla_first_contact_minutes BETWEEN 1 AND 1440),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_by BIGINT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_mkt_lcb_no_poputki CHECK (LOWER(COALESCE(auth_config_ref, '')) NOT LIKE '%poputki%')
);

-- Prevent ambiguous active routing:
-- 1) Form-specific active binding must be unique per (channel_type, meta_page_id, meta_form_id)
CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_lcb_active_page_form
  ON public.mkt_lead_channel_bindings (channel_type, meta_page_id, meta_form_id)
  WHERE is_active = TRUE AND meta_form_id IS NOT NULL;

-- 2) Page-wide fallback active binding must be unique per (channel_type, meta_page_id)
CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_lcb_active_page_default
  ON public.mkt_lead_channel_bindings (channel_type, meta_page_id)
  WHERE is_active = TRUE AND meta_form_id IS NULL;

CREATE INDEX IF NOT EXISTS idx_mkt_lcb_project_active
  ON public.mkt_lead_channel_bindings (project_id, is_active);

ALTER TABLE public.mkt_lead_channel_bindings ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_lead_channel_bindings FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_lead_channel_bindings FROM authenticated;
  END IF;
END $$;


-- === src/db/migrations/086_mkt_lead_ingest_queue.sql ===
-- M04.1 Draft Migration: Idempotent Marketing Lead Ingest Queue & Dead Letter Queue
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_lead_ingest_queue (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  binding_id UUID REFERENCES public.mkt_lead_channel_bindings(id) ON DELETE SET NULL,
  project_id BIGINT,
  external_source TEXT NOT NULL CHECK (external_source IN (
    'META_LEAD_ADS',
    'WEBSITE_UTM',
    'WHATSAPP',
    'TELEGRAM'
  )),
  external_lead_id TEXT NOT NULL,
  meta_page_id TEXT,
  meta_ad_account_id TEXT,
  meta_form_id TEXT,
  meta_ad_id TEXT,
  meta_adset_id TEXT,
  meta_campaign_id TEXT,
  status TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN (
    'RECEIVED',
    'PROCESSING',
    'RETRY_PENDING',
    'COMPLETED',
    'DEAD_LETTER',
    'QUARANTINED'
  )),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts INTEGER NOT NULL DEFAULT 5 CHECK (max_attempts BETWEEN 1 AND 20),
  next_retry_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_by TEXT,
  locked_at TIMESTAMPTZ,
  lease_expires_at TIMESTAMPTZ,
  first_error_at TIMESTAMPTZ,
  last_error_at TIMESTAMPTZ,
  last_error_code TEXT,
  last_error_message TEXT,
  dlq_reason TEXT,
  quarantine_reason TEXT,
  sanitized_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  processing_history JSONB NOT NULL DEFAULT '[]'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_liq_source_external_id UNIQUE (external_source, external_lead_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_liq_claimable
  ON public.mkt_lead_ingest_queue (status, next_retry_at)
  WHERE status IN ('RECEIVED', 'RETRY_PENDING');

CREATE INDEX IF NOT EXISTS idx_mkt_liq_stale_lease
  ON public.mkt_lead_ingest_queue (lease_expires_at)
  WHERE status = 'PROCESSING';

CREATE INDEX IF NOT EXISTS idx_mkt_liq_project_status
  ON public.mkt_lead_ingest_queue (project_id, status, received_at DESC);

ALTER TABLE public.mkt_lead_ingest_queue ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_lead_ingest_queue FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_lead_ingest_queue FROM authenticated;
  END IF;
END $$;


-- === src/db/migrations/087_mkt_lead_touchpoints.sql ===
-- M04.1 Draft Migration: Immutable Marketing Lead Touchpoints (Append-Only Attribution History)
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_lead_touchpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  crm_lead_id BIGINT,
  contact_id BIGINT,
  queue_event_id UUID REFERENCES public.mkt_lead_ingest_queue(id) ON DELETE SET NULL,
  external_source TEXT NOT NULL,
  external_lead_id TEXT NOT NULL,
  source_code TEXT NOT NULL CHECK (source_code IN (
    'FACEBOOK_LEAD_ADS',
    'INSTAGRAM_LEAD_ADS',
    'WEBSITE',
    'INSTAGRAM_DIRECT',
    'WHATSAPP',
    'TELEGRAM',
    'PHONE_CALL',
    'MANUAL_MANAGER',
    'MARKETER',
    'REFERRAL',
    'ORGANIC',
    'UNSPECIFIED'
  )),
  medium TEXT NOT NULL DEFAULT 'paid_social',
  meta_page_id TEXT,
  meta_ad_account_id TEXT,
  campaign_id TEXT,
  adset_id TEXT,
  ad_id TEXT,
  form_id TEXT,
  leadgen_id TEXT,
  utm_source TEXT,
  utm_medium TEXT,
  utm_campaign TEXT,
  utm_content TEXT,
  utm_term TEXT,
  is_first_touch BOOLEAN NOT NULL DEFAULT FALSE,
  masked_contact_preview TEXT,
  external_created_at TIMESTAMPTZ,
  crm_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_lt_source_external_id UNIQUE (external_source, external_lead_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_lt_project_received
  ON public.mkt_lead_touchpoints (project_id, crm_received_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_lt_crm_lead
  ON public.mkt_lead_touchpoints (crm_lead_id)
  WHERE crm_lead_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mkt_lt_campaign
  ON public.mkt_lead_touchpoints (project_id, campaign_id, adset_id, ad_id);

-- Immutability guard: primary attribution fields of a touchpoint cannot be overwritten or deleted
CREATE OR REPLACE FUNCTION public.fn_mkt_lead_touchpoints_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'mkt_lead_touchpoints is append-only: DELETE is prohibited';
  END IF;
  IF OLD.project_id IS DISTINCT FROM NEW.project_id
     OR OLD.external_source IS DISTINCT FROM NEW.external_source
     OR OLD.external_lead_id IS DISTINCT FROM NEW.external_lead_id
     OR OLD.source_code IS DISTINCT FROM NEW.source_code
     OR OLD.campaign_id IS DISTINCT FROM NEW.campaign_id
     OR OLD.adset_id IS DISTINCT FROM NEW.adset_id
     OR OLD.ad_id IS DISTINCT FROM NEW.ad_id
     OR OLD.form_id IS DISTINCT FROM NEW.form_id
     OR OLD.leadgen_id IS DISTINCT FROM NEW.leadgen_id
     OR OLD.is_first_touch IS DISTINCT FROM NEW.is_first_touch THEN
    RAISE EXCEPTION 'mkt_lead_touchpoints attribution history is immutable';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_mkt_lead_touchpoints_immutable ON public.mkt_lead_touchpoints;
CREATE TRIGGER trg_mkt_lead_touchpoints_immutable
  BEFORE UPDATE OR DELETE ON public.mkt_lead_touchpoints
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_mkt_lead_touchpoints_immutable();

ALTER TABLE public.mkt_lead_touchpoints ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_lead_touchpoints FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_lead_touchpoints FROM authenticated;
  END IF;
END $$;


-- === src/db/migrations/088_mkt_deal_attributions.sql ===
-- M04.1 Draft Migration: Deal Attribution Schema Foundation (Zero Double-Counting)
-- IMPORTANT: Tested in isolated PGlite ONLY. NOT applied to Production DB.

CREATE TABLE IF NOT EXISTS public.mkt_deal_attributions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  origin_project_id BIGINT NOT NULL,
  deal_id BIGINT NOT NULL,
  contact_id BIGINT,
  crm_lead_id BIGINT,
  attribution_model TEXT NOT NULL CHECK (attribution_model IN ('FIRST_TOUCH', 'LAST_PAID_TOUCH')),
  model_version TEXT NOT NULL DEFAULT '1.0.0',
  attribution_window_days INTEGER NOT NULL DEFAULT 90 CHECK (attribution_window_days BETWEEN 1 AND 365),
  touchpoint_id UUID NOT NULL REFERENCES public.mkt_lead_touchpoints(id) ON DELETE RESTRICT,
  source_code TEXT NOT NULL,
  campaign_id TEXT,
  adset_id TEXT,
  ad_id TEXT,
  is_cross_project BOOLEAN GENERATED ALWAYS AS (project_id <> origin_project_id) STORED,
  calculated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_da_deal_model UNIQUE (deal_id, attribution_model)
);

CREATE INDEX IF NOT EXISTS idx_mkt_da_project_model
  ON public.mkt_deal_attributions (project_id, attribution_model, calculated_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_da_campaign
  ON public.mkt_deal_attributions (project_id, campaign_id, ad_id);

-- Cross-project integrity guard: origin_project_id MUST match touchpoint.project_id
CREATE OR REPLACE FUNCTION public.fn_mkt_deal_attributions_check_origin()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  tp_project_id BIGINT;
BEGIN
  SELECT project_id INTO tp_project_id
  FROM public.mkt_lead_touchpoints
  WHERE id = NEW.touchpoint_id;

  IF tp_project_id IS NULL THEN
    RAISE EXCEPTION 'Referenced touchpoint % does not exist', NEW.touchpoint_id;
  END IF;

  IF NEW.origin_project_id IS DISTINCT FROM tp_project_id THEN
    RAISE EXCEPTION 'Cross-project integrity violation: origin_project_id (%) must match touchpoint.project_id (%)',
      NEW.origin_project_id, tp_project_id;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_mkt_deal_attributions_check_origin ON public.mkt_deal_attributions;
CREATE TRIGGER trg_mkt_deal_attributions_check_origin
  BEFORE INSERT OR UPDATE ON public.mkt_deal_attributions
  FOR EACH ROW
  EXECUTE FUNCTION public.fn_mkt_deal_attributions_check_origin();

ALTER TABLE public.mkt_deal_attributions ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    REVOKE ALL ON TABLE public.mkt_deal_attributions FROM anon;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
    REVOKE ALL ON TABLE public.mkt_deal_attributions FROM authenticated;
  END IF;
END $$;


-- === src/db/migrations/089_mkt_lead_persistent_recovery.sql ===
-- M04.3 Draft Migration: Persistent Lead Processing Attempts, Recovery Checkpoints & RLS Hardening
-- IMPORTANT: For isolated Marketing Sandbox PostgreSQL (Supabase) ONLY.
-- NEVER apply to Production TOZON CRM or POPUTKI.ONLINE databases.

-- 1. Normalized append-only attempt & error history per queue event
CREATE TABLE IF NOT EXISTS public.mkt_lead_processing_attempts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  queue_event_id UUID NOT NULL REFERENCES public.mkt_lead_ingest_queue(id) ON DELETE CASCADE,
  project_id BIGINT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  worker_id TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN (
    'COMPLETED',
    'RETRY_SCHEDULED',
    'DEAD_LETTER',
    'STALE_LEASE_RECOVERED',
    'MANUAL_REPLAY'
  )),
  error_code TEXT,
  error_message TEXT,
  duration_ms INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_lpa_event_attempt
  ON public.mkt_lead_processing_attempts (queue_event_id, attempt_number DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_lpa_project_outcome
  ON public.mkt_lead_processing_attempts (project_id, outcome, created_at DESC);

-- 2. Persistent Recovery Sync checkpoints & distributed lease lock (resolves M04.2B tech debt)
CREATE TABLE IF NOT EXISTS public.mkt_lead_recovery_checkpoints (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id BIGINT NOT NULL,
  meta_page_id TEXT NOT NULL,
  meta_form_id TEXT NOT NULL,
  last_synced_lead_created_at TIMESTAMPTZ,
  last_sync_started_at TIMESTAMPTZ,
  last_sync_completed_at TIMESTAMPTZ,
  locked_by TEXT,
  lease_expires_at TIMESTAMPTZ,
  last_status TEXT NOT NULL DEFAULT 'IDLE' CHECK (last_status IN (
    'IDLE',
    'RUNNING',
    'SUCCEEDED',
    'FAILED'
  )),
  last_error_code TEXT,
  last_error_message TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_lrc_project_page_form UNIQUE (project_id, meta_page_id, meta_form_id)
);

CREATE INDEX IF NOT EXISTS idx_mkt_lrc_lease
  ON public.mkt_lead_recovery_checkpoints (lease_expires_at)
  WHERE locked_by IS NOT NULL;

-- 3. Strict Row Level Security & Least-Privilege Grants across ALL M04 queue/binding/recovery tables
ALTER TABLE public.mkt_lead_channel_bindings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_lead_channel_bindings FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_lead_ingest_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_lead_ingest_queue FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_lead_touchpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_lead_touchpoints FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_lead_processing_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_lead_processing_attempts FORCE ROW LEVEL SECURITY;

ALTER TABLE public.mkt_lead_recovery_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mkt_lead_recovery_checkpoints FORCE ROW LEVEL SECURITY;

-- Explicitly revoke all privileges from PUBLIC, anon, and authenticated (no direct client access)
REVOKE ALL ON TABLE public.mkt_lead_channel_bindings FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_lead_ingest_queue FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_lead_touchpoints FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_lead_processing_attempts FROM PUBLIC;
REVOKE ALL ON TABLE public.mkt_lead_recovery_checkpoints FROM PUBLIC;

DO $$
DECLARE
  tbl TEXT;
BEGIN
  IF to_regclass('public.mkt_deal_attributions') IS NOT NULL THEN
    ALTER TABLE public.mkt_deal_attributions ENABLE ROW LEVEL SECURITY;
    ALTER TABLE public.mkt_deal_attributions FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE public.mkt_deal_attributions FROM PUBLIC;
  END IF;

  FOREACH tbl IN ARRAY ARRAY[
    'mkt_lead_channel_bindings',
    'mkt_lead_ingest_queue',
    'mkt_lead_touchpoints',
    'mkt_deal_attributions',
    'mkt_lead_processing_attempts',
    'mkt_lead_recovery_checkpoints'
  ]
  LOOP
    IF to_regclass(format('public.%I', tbl)) IS NOT NULL THEN
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
      END IF;
      IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
      END IF;
    END IF;
  END LOOP;
END $$;

