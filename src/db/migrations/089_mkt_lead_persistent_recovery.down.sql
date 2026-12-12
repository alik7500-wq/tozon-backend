-- M04.3 Rollback Migration for 089_mkt_lead_persistent_recovery.sql
DROP TABLE IF EXISTS public.mkt_lead_recovery_checkpoints;
DROP TABLE IF EXISTS public.mkt_lead_processing_attempts;
