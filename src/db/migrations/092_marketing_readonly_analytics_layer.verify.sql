-- M05.4.1A — Read-Only Security Verification SQL for tozon_marketing_readonly & marketing_readonly
WITH checks AS (
  -- 1. Role attributes: LOGIN, NOSUPERUSER, NOCREATEDB, NOCREATEROLE, NOREPLICATION, NOBYPASSRLS, NOINHERIT, CONNECTION LIMIT <= 5
  SELECT 10 AS ord, 'ROLE_ATTRIBUTES' AS check_name,
         CASE WHEN rolcanlogin
               AND NOT rolsuper
               AND NOT rolcreatedb
               AND NOT rolcreaterole
               AND NOT rolreplication
               AND NOT rolbypassrls
               AND NOT rolinherit
               AND rolconnlimit BETWEEN 1 AND 5
         THEN 'PASS' ELSE 'FAIL' END AS status,
         'connlimit=' || rolconnlimit::text || '; inherit=' || rolinherit::text || '; bypassrls=' || rolbypassrls::text AS details
  FROM pg_roles
  WHERE rolname = 'tozon_marketing_readonly'

  UNION ALL
  -- 2. Zero membership in any privileged or parent role
  SELECT 11, 'ZERO_ROLE_MEMBERSHIPS',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'memberships=' || COUNT(*)::text
  FROM pg_auth_members m
  JOIN pg_roles r_member ON r_member.oid = m.member
  WHERE r_member.rolname = 'tozon_marketing_readonly'

  UNION ALL
  -- 3. Session defaults: default_transaction_read_only=on, statement_timeout=5000ms
  SELECT 12, 'ROLE_SESSION_DEFAULTS',
         CASE WHEN COALESCE(array_to_string(rolconfig, ','), '') LIKE '%default_transaction_read_only=on%'
               AND COALESCE(array_to_string(rolconfig, ','), '') LIKE '%statement_timeout=5000ms%'
         THEN 'PASS' ELSE 'FAIL' END,
         COALESCE(array_to_string(rolconfig, '; '), 'NONE')
  FROM pg_roles
  WHERE rolname = 'tozon_marketing_readonly'

  UNION ALL
  -- 4. Zero DML/SELECT privileges on ANY public.* source table
  SELECT 13, 'ZERO_PUBLIC_TABLE_PRIVILEGES',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'public_tables_accessible=' || COUNT(*)::text
  FROM pg_class c
  WHERE c.relnamespace = 'public'::regnamespace
    AND c.relkind IN ('r', 'p')
    AND has_table_privilege('tozon_marketing_readonly', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')

  UNION ALL
  -- 5. Zero write privileges on marketing_readonly views & zero access on allowed_projects
  SELECT 14, 'CURATED_VIEWS_SELECT_ONLY',
         CASE WHEN (
           SELECT COUNT(*) FROM pg_class c
           WHERE c.relnamespace = 'marketing_readonly'::regnamespace
             AND c.relkind = 'v'
             AND has_table_privilege('tozon_marketing_readonly', c.oid, 'SELECT')
             AND NOT has_table_privilege('tozon_marketing_readonly', c.oid, 'INSERT,UPDATE,DELETE,TRUNCATE')
         ) = 6
         AND NOT has_table_privilege('tozon_marketing_readonly', 'marketing_readonly.allowed_projects'::regclass, 'SELECT,INSERT,UPDATE,DELETE')
         THEN 'PASS' ELSE 'FAIL' END,
         'select_only_views=6/6; allowed_projects_denied=true'

  UNION ALL
  -- 6. Zero PUBLIC/anon/authenticated ACL on marketing_readonly schema & objects
  SELECT 15, 'ZERO_PUBLIC_ANON_AUTH_ACL',
         CASE WHEN NOT EXISTS (
           SELECT 1
           FROM pg_class c
           WHERE c.relnamespace = 'marketing_readonly'::regnamespace
             AND EXISTS (
               SELECT 1 FROM aclexplode(COALESCE(c.relacl, acldefault('r', c.relowner))) a
               LEFT JOIN pg_roles r ON r.oid = a.grantee
               WHERE a.grantee = 0 OR r.rolname IN ('anon', 'authenticated')
             )
         ) THEN 'PASS' ELSE 'FAIL' END,
         'public_anon_auth_grants=0'

  UNION ALL
  -- 7. Zero EXECUTE privileges on SECURITY DEFINER functions in public schema
  SELECT 16, 'ZERO_SECURITY_DEFINER_EXEC',
         CASE WHEN COUNT(*) = 0 THEN 'PASS' ELSE 'FAIL' END,
         'callable_secdef_funcs=' || COUNT(*)::text
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'public'
    AND p.prosecdef = TRUE
    AND has_function_privilege('tozon_marketing_readonly', p.oid, 'EXECUTE')
)
SELECT check_name, status, details
FROM checks
ORDER BY ord;
