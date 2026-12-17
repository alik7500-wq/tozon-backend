-- Apply only after the verified backup and the server-only access canary.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $r10$
DECLARE
  relation regclass;
  routine regprocedure;
  column_list text;
  protected_tables text[] := ARRAY[
    'users', 'leads', 'lead_notes', 'deals', 'deal_audit_logs', 'deal_payment_schedules',
    'payments', 'expenses', 'cash_transfers', 'identity_documents',
    'passport_ai_audit_logs', 'finance_audit_backups'
  ];
  protected_routines text[] := ARRAY[
    'create_atomic_expense(uuid,bigint,varchar,date,varchar,varchar,text,integer,varchar,numeric,numeric,numeric,varchar)',
    'create_atomic_payment(integer,integer,integer,date,text,text,text,uuid,integer,text,text,text,numeric,numeric,numeric)',
    'create_income_payment_atomic(jsonb)',
    'fn_log_unit_status_change()',
    'update_deal_atomic(bigint,bigint,jsonb,jsonb,jsonb)',
    'void_income_payment_atomic(integer,integer,text)'
  ];
  target text;
  routine_names text[] := ARRAY[
    'create_atomic_expense', 'create_atomic_payment', 'create_income_payment_atomic',
    'fn_log_unit_status_change', 'update_deal_atomic', 'void_income_payment_atomic'
  ];
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls) THEN
    RAISE EXCEPTION 'service_role must have BYPASSRLS before applying R10';
  END IF;

  FOREACH target IN ARRAY protected_tables LOOP
    relation := ('public.' || target)::regclass;
    IF NOT (has_table_privilege('service_role', relation, 'SELECT')
        AND has_table_privilege('service_role', relation, 'INSERT')
        AND has_table_privilege('service_role', relation, 'UPDATE')
        AND has_table_privilege('service_role', relation, 'DELETE')) THEN
      RAISE EXCEPTION 'Check server permissions first: %', relation;
    END IF;
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
      FROM pg_attribute WHERE attrelid = relation AND attnum > 0 AND NOT attisdropped;
    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated', relation);
    EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE %s FROM PUBLIC, anon, authenticated', column_list, relation);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);
    IF EXISTS (
      SELECT FROM unnest(ARRAY['anon','authenticated']) AS client(role)
      WHERE has_table_privilege(client.role, relation, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege(client.role, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
    ) THEN
      RAISE EXCEPTION 'Indirect client privilege remains on %', relation;
    END IF;
    IF NOT (has_table_privilege('service_role', relation, 'SELECT')
        AND has_table_privilege('service_role', relation, 'INSERT')
        AND has_table_privilege('service_role', relation, 'UPDATE')
        AND has_table_privilege('service_role', relation, 'DELETE')) THEN
      RAISE EXCEPTION 'Server depended on a revoked grant on %', relation;
    END IF;
  END LOOP;

  -- FK actions and row triggers run even when the caller cannot modify their
  -- target table. Preserve the transitional read path for inventory, but
  -- close writes on both source tables before the full R11 restriction.
  FOREACH target IN ARRAY ARRAY['projects', 'units'] LOOP
    relation := ('public.' || target)::regclass;
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
      FROM pg_attribute WHERE attrelid = relation AND attnum > 0 AND NOT attisdropped;
    EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER ON TABLE %s FROM PUBLIC, anon, authenticated', relation);
    EXECUTE format('REVOKE INSERT (%s), UPDATE (%s) ON TABLE %s FROM PUBLIC, anon, authenticated', column_list, column_list, relation);
    IF EXISTS (
      SELECT FROM unnest(ARRAY['anon', 'authenticated']) AS client(role)
      WHERE has_table_privilege(client.role, relation, 'INSERT,UPDATE,DELETE,TRUNCATE,TRIGGER')
         OR has_any_column_privilege(client.role, relation, 'INSERT,UPDATE')
    ) THEN
      RAISE EXCEPTION 'Indirect client write remains on %', relation;
    END IF;
  END LOOP;

  -- All six audited signatures must exist. Process every overload of those
  -- names so a surviving signature cannot retain a client grant.
  FOREACH target IN ARRAY protected_routines LOOP
    PERFORM ('public.' || target)::regprocedure;
  END LOOP;
  FOR routine IN
    SELECT p.oid::regprocedure FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.prokind = 'f'
      AND p.proname = ANY(routine_names)
    ORDER BY p.oid
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', routine);
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', routine);
    IF has_function_privilege('anon', routine, 'EXECUTE')
      OR has_function_privilege('authenticated', routine, 'EXECUTE')
      OR NOT has_function_privilege('service_role', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected effective EXECUTE on %', routine;
    END IF;
  END LOOP;
END
$r10$;
COMMIT;
