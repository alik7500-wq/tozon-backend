-- Rollback M04.1 Migration 087 (PGlite / Sandbox ONLY)
DROP TRIGGER IF EXISTS trg_mkt_lead_touchpoints_immutable ON public.mkt_lead_touchpoints;
DROP FUNCTION IF EXISTS public.fn_mkt_lead_touchpoints_immutable();
DROP TABLE IF EXISTS public.mkt_lead_touchpoints;
