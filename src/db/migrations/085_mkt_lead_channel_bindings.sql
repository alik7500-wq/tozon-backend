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
