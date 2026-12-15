-- Rollback for 091_mkt_financial_analytics_foundation.sql (Sandbox / PGlite ONLY)
DROP TABLE IF EXISTS public.mkt_analytics_test_exclusions CASCADE;
DROP TABLE IF EXISTS public.mkt_financial_source_overrides CASCADE;
DROP TABLE IF EXISTS public.mkt_fx_rate_snapshots CASCADE;
