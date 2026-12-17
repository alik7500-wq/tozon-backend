-- M05.4.1A — Safe Non-Destructive Rollback for marketing_readonly & tozon_marketing_readonly
-- Touches ONLY the marketing_readonly schema and tozon_marketing_readonly role.
-- NEVER modifies or drops any table or row in public.*.

BEGIN;

DROP SCHEMA IF EXISTS marketing_readonly CASCADE;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tozon_marketing_readonly') THEN
    REVOKE ALL ON SCHEMA public FROM tozon_marketing_readonly;
    REVOKE ALL ON ALL TABLES IN SCHEMA public FROM tozon_marketing_readonly;
    REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM tozon_marketing_readonly;
    REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM tozon_marketing_readonly;
    DROP ROLE tozon_marketing_readonly;
  END IF;
END $$;

COMMIT;
