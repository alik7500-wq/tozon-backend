-- M04.4A Draft Migration: Isolated Marketing Sandbox CRM Intake Tables & Binding Audit Log
-- IMPORTANT: For isolated Marketing Sandbox PostgreSQL (sxhbruwgjaeoritzpmkh) / local PGlite ONLY.
-- NEVER apply to Production TOZON CRM (yeslzrrcwgcqfxhgbrqk) or POPUTKI.ONLINE.

-- 1. Isolated Sandbox Contacts (canonical phone_e164 uniqueness for active contacts)
CREATE TABLE IF NOT EXISTS public.mkt_sandbox_contacts (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  phone_e164 TEXT NOT NULL,
  full_name TEXT,
  email TEXT,
  preferred_language TEXT CHECK (preferred_language IS NULL OR preferred_language IN ('ru', 'tg', 'en')),
  is_archived BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_sc_active_phone
  ON public.mkt_sandbox_contacts (phone_e164)
  WHERE is_archived = FALSE;

-- 2. Isolated Sandbox Sales Managers (project-scoped Round-Robin pool, synthetic codes only)
CREATE TABLE IF NOT EXISTS public.mkt_sandbox_managers (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  manager_code TEXT NOT NULL,
  display_name TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_assigned_at TIMESTAMPTZ,
  assigned_count INTEGER NOT NULL DEFAULT 0 CHECK (assigned_count >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_sm_project_code UNIQUE (project_id, manager_code)
);

CREATE INDEX IF NOT EXISTS idx_mkt_sm_round_robin
  ON public.mkt_sandbox_managers (project_id, last_assigned_at ASC NULLS FIRST, id ASC)
  WHERE is_active = TRUE;

-- 3. Isolated Sandbox CRM Leads (first/last touch attribution, SLA, project-scoped dedup)
CREATE TABLE IF NOT EXISTS public.mkt_sandbox_leads (
  id BIGSERIAL PRIMARY KEY,
  organization_id BIGINT NOT NULL DEFAULT 1,
  project_id BIGINT NOT NULL,
  contact_id BIGINT REFERENCES public.mkt_sandbox_contacts(id) ON DELETE RESTRICT,
  assigned_manager_id BIGINT REFERENCES public.mkt_sandbox_managers(id) ON DELETE SET NULL,
  source_code TEXT NOT NULL CHECK (source_code IN (
    'FACEBOOK_LEAD_ADS',
    'INSTAGRAM_LEAD_ADS',
    'WEBSITE',
    'WHATSAPP',
    'TELEGRAM',
    'OTHER'
  )),
  stage TEXT NOT NULL DEFAULT 'NEW' CHECK (stage IN (
    'NEW',
    'CONTACTED',
    'QUALIFIED',
    'RESERVED',
    'SIGNED',
    'LOST'
  )),
  intake_status TEXT NOT NULL DEFAULT 'ASSIGNED' CHECK (intake_status IN (
    'ASSIGNED',
    'UNASSIGNED_NO_MANAGER',
    'NEEDS_REVIEW',
    'HOLD_AMBIGUOUS_CONTACT'
  )),
  review_reason TEXT,
  first_external_lead_id TEXT NOT NULL,
  last_external_lead_id TEXT NOT NULL,
  first_page_id TEXT,
  first_form_id TEXT,
  first_campaign_id TEXT,
  first_adset_id TEXT,
  first_ad_id TEXT,
  last_page_id TEXT,
  last_form_id TEXT,
  last_campaign_id TEXT,
  last_adset_id TEXT,
  last_ad_id TEXT,
  touchpoint_count INTEGER NOT NULL DEFAULT 1 CHECK (touchpoint_count >= 1),
  interested_rooms TEXT,
  budget_text TEXT,
  payment_method TEXT,
  down_payment_text TEXT,
  payment_term_text TEXT,
  extra_answers_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  assigned_at TIMESTAMPTZ,
  sla_first_contact_minutes INTEGER NOT NULL DEFAULT 15 CHECK (sla_first_contact_minutes BETWEEN 1 AND 1440),
  sla_due_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_mkt_sl_project_first_ext UNIQUE (project_id, first_external_lead_id)
);

-- DB-level protection against concurrent duplicate active leads for the same contact in the same project
-- (same contact CAN have separate active leads across DIFFERENT projects!)
CREATE UNIQUE INDEX IF NOT EXISTS uq_mkt_sl_active_contact_project
  ON public.mkt_sandbox_leads (project_id, contact_id)
  WHERE contact_id IS NOT NULL AND stage NOT IN ('SIGNED', 'LOST');

CREATE INDEX IF NOT EXISTS idx_mkt_sl_project_status_received
  ON public.mkt_sandbox_leads (project_id, intake_status, received_at DESC);

CREATE INDEX IF NOT EXISTS idx_mkt_sl_manager_assigned
  ON public.mkt_sandbox_leads (assigned_manager_id, received_at DESC)
  WHERE assigned_manager_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_mkt_sl_first_campaign
  ON public.mkt_sandbox_leads (project_id, first_campaign_id, first_adset_id, first_ad_id);

-- 4. Binding Change Audit Log (M04.4A §2)
CREATE TABLE IF NOT EXISTS public.mkt_lead_binding_audit_log (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  binding_id UUID NOT NULL REFERENCES public.mkt_lead_channel_bindings(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('CREATED', 'UPDATED', 'ACTIVATED', 'DEACTIVATED')),
  actor_id BIGINT,
  changes_json JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_mkt_lbal_binding_created
  ON public.mkt_lead_binding_audit_log (binding_id, created_at DESC);

-- 5. Strict Row-Level Security & Least-Privilege Grants (zero anon/authenticated/PUBLIC access)
DO $$
DECLARE
  tbl TEXT;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'mkt_sandbox_contacts',
    'mkt_sandbox_managers',
    'mkt_sandbox_leads',
    'mkt_lead_binding_audit_log'
  ]
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', tbl);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM anon', tbl);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM authenticated', tbl);
    END IF;
  END LOOP;
END $$;
