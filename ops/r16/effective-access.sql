-- Read-only. Run on the isolated schema before and after the staged SQL.
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

WITH targets(name) AS (
  VALUES ('users'),('leads'),('lead_notes'),('deals'),('deal_audit_logs'),('deal_payment_schedules'),
    ('payments'),('expenses'),('cash_transfers'),('identity_documents'),('passport_ai_audit_logs'),
    ('finance_audit_backups'),('buildings'),('dictionaries'),('floors'),('layout_types'),
    ('map_hotspots'),('panorama_360'),('panorama_hotspots'),('project_media'),('projects'),
    ('scene_3d'),('scene_3d_entities'),('sections'),('tours_360'),('units'),('visual_maps'),
    ('unit_status_history')
)
SELECT t.name, c.oid IS NOT NULL AS present, c.relrowsecurity AS rls, r.role,
       has_table_privilege(r.role,c.oid,'SELECT') AS read,
       has_table_privilege(r.role,c.oid,'INSERT') AS insert,
       has_table_privilege(r.role,c.oid,'UPDATE') AS update,
       has_table_privilege(r.role,c.oid,'DELETE') AS delete,
       has_table_privilege(r.role,c.oid,'TRUNCATE,REFERENCES,TRIGGER') AS other,
       has_any_column_privilege(r.role,c.oid,'SELECT,INSERT,UPDATE,REFERENCES') AS column_access,
       EXISTS (SELECT FROM aclexplode(c.relacl) a WHERE a.grantee=0) AS public_grant
FROM targets t
LEFT JOIN pg_class c ON c.relnamespace='public'::regnamespace AND c.relname=t.name
CROSS JOIN (VALUES ('anon'),('authenticated'),('service_role')) r(role)
ORDER BY t.name,r.role;

SELECT p.oid::regprocedure AS signature,
       EXISTS (SELECT FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a
               WHERE a.grantee=0 AND a.privilege_type='EXECUTE') AS public_execute,
       has_function_privilege('anon',p.oid,'EXECUTE') AS anon_execute,
       has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_execute,
       has_function_privilege('service_role',p.oid,'EXECUTE') AS server_execute,
       p.prosecdef AS security_definer
FROM pg_proc p
WHERE p.pronamespace='public'::regnamespace AND p.prokind='f'
  AND p.proname IN ('create_atomic_expense','create_atomic_payment','create_income_payment_atomic',
                    'fn_log_unit_status_change','update_deal_atomic','void_income_payment_atomic')
ORDER BY p.proname,p.oid;

-- Direct and nested views based on the protected tables. Review any client access.
WITH RECURSIVE referenced(oid) AS (
  SELECT c.oid FROM pg_class c WHERE c.relnamespace='public'::regnamespace
    AND c.relname IN ('users','leads','lead_notes','deals','deal_audit_logs','deal_payment_schedules',
      'payments','expenses','cash_transfers','identity_documents','passport_ai_audit_logs','finance_audit_backups',
      'buildings','dictionaries','floors','layout_types','map_hotspots','panorama_360','panorama_hotspots',
      'project_media','projects','scene_3d','scene_3d_entities','sections','tours_360','units','visual_maps','unit_status_history')
  UNION
  SELECT x.ev_class
  FROM referenced r JOIN pg_depend d ON d.refobjid=r.oid AND d.refclassid='pg_class'::regclass
    JOIN pg_rewrite x ON d.classid='pg_rewrite'::regclass AND d.objid=x.oid
)
SELECT c.oid::regclass AS dependent_view, c.reloptions,
       has_any_column_privilege('anon',c.oid,'SELECT,INSERT,UPDATE') OR
         has_table_privilege('anon',c.oid,'DELETE') AS anon_access,
       has_any_column_privilege('authenticated',c.oid,'SELECT,INSERT,UPDATE') OR
         has_table_privilege('authenticated',c.oid,'DELETE') AS authenticated_access
FROM referenced r JOIN pg_class c USING (oid)
WHERE c.relkind IN ('v','m')
ORDER BY c.oid;

-- Known linked objects, constraint actions and row triggers. No application
-- rows are fetched here. Procedural and dynamic SQL also require source review.
SELECT conrelid::regclass AS child, confrelid::regclass AS parent, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype='f' AND
  (conrelid IN ('public.identity_documents'::regclass,'public.unit_status_history'::regclass)
   OR confrelid IN ('public.projects'::regclass,'public.units'::regclass))
ORDER BY conrelid,confrelid,conname;
SELECT tgrelid::regclass AS source_table,tgenabled,tgfoid::regprocedure AS trigger_function
FROM pg_trigger
WHERE NOT tgisinternal AND tgrelid IN ('public.projects'::regclass,'public.units'::regclass)
ORDER BY tgrelid,tgname;
ROLLBACK;
