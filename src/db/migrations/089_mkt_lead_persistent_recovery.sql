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
