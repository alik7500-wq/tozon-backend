-- R11-A. Apply after validating creator roles, the restore point and a staging rollout.
-- Existing objects are unaffected. Future RPCs require explicit EXECUTE.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

DO $r11$
DECLARE
  object_kind text;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_default_acl a
    JOIN pg_roles r ON r.oid = a.defaclrole
    CROSS JOIN LATERAL aclexplode(a.defaclacl) x
    WHERE a.defaclnamespace = 'public'::regnamespace
      AND a.defaclobjtype IN ('r', 'f', 'S')
      AND (x.grantee = 0 OR pg_get_userbyid(x.grantee) IN ('anon', 'authenticated'))
      AND r.rolname NOT IN ('postgres', 'supabase_admin')
  ) THEN
    RAISE EXCEPTION 'R11: unexpected creator with public client defaults; review plan';
  END IF;

  -- PostgreSQL's PUBLIC EXECUTE is global for a role; a schema-local revoke cannot remove it.
  ALTER DEFAULT PRIVILEGES FOR ROLE postgres REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC, anon, authenticated;
  FOREACH object_kind IN ARRAY ARRAY['TABLES', 'FUNCTIONS', 'SEQUENCES'] LOOP
    EXECUTE format('ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON %s FROM PUBLIC, anon, authenticated',
      object_kind);
  END LOOP;
END
$r11$;
COMMIT;
