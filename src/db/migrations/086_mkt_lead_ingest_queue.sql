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
