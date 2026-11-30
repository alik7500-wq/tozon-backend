-- =============================================================================
-- Migration 079: GAP-03 CRM Automation Rules Execution Reason & Hardening
-- Description:
--   1. Adds reason column to public.crm_automation_executions so EXECUTED,
--      SKIPPED, and FAILED rows carry clear structured diagnostic reasons.
--   2. Re-asserts RLS & service_role-only privileges on crm_automation_rules
--      and crm_automation_executions.
-- =============================================================================

BEGIN;

ALTER TABLE public.crm_automation_executions
    ADD COLUMN IF NOT EXISTS reason TEXT;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY['crm_automation_rules', 'crm_automation_executions']
    LOOP
        IF to_regclass('public.' || tbl) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', tbl);
            EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated;', tbl);
            EXECUTE format('GRANT ALL ON public.%I TO service_role, postgres;', tbl);
        END IF;
    END LOOP;
END $$;

COMMIT;
