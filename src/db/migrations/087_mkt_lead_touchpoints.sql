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
