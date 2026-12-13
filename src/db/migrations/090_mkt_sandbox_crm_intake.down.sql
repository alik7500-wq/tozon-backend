-- M04.4A Rollback Migration for 090_mkt_sandbox_crm_intake.sql
DROP TABLE IF EXISTS public.mkt_lead_binding_audit_log;
DROP TABLE IF EXISTS public.mkt_sandbox_leads;
DROP TABLE IF EXISTS public.mkt_sandbox_managers;
DROP TABLE IF EXISTS public.mkt_sandbox_contacts;
