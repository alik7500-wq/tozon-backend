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
