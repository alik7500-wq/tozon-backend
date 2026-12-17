-- R11-A2. Requires a supported platform path authorized to alter supabase_admin defaults.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $r11$
DECLARE
  object_kind text;
BEGIN
  IF NOT pg_has_role(current_user, 'supabase_admin', 'MEMBER') THEN
    RAISE EXCEPTION 'R11: use the supported Supabase platform path for managed role defaults';
  END IF;
  ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin
    REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
  FOREACH object_kind IN ARRAY ARRAY['TABLES', 'FUNCTIONS', 'SEQUENCES'] LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public REVOKE ALL ON %s FROM PUBLIC, anon, authenticated',
      object_kind);
  END LOOP;
END
$r11$;
COMMIT;
