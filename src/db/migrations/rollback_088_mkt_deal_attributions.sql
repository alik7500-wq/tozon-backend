-- Rollback M04.1 Migration 088 (PGlite / Sandbox ONLY)
DROP TRIGGER IF EXISTS trg_mkt_deal_attributions_check_origin ON public.mkt_deal_attributions;
DROP FUNCTION IF EXISTS public.fn_mkt_deal_attributions_check_origin();
DROP TABLE IF EXISTS public.mkt_deal_attributions;
