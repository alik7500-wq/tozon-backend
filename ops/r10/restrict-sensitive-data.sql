-- Apply only after the verified backup and the server-only access canary.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';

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

  FOREACH target IN ARRAY protected_routines LOOP
    routine := ('public.' || target)::regprocedure;
    IF NOT has_function_privilege('service_role', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'Check server EXECUTE first: %', routine;
    END IF;
    EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO service_role', routine);
    EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC, anon, authenticated', routine);
    IF has_function_privilege('anon', routine, 'EXECUTE')
      OR has_function_privilege('authenticated', routine, 'EXECUTE') THEN
      RAISE EXCEPTION 'Indirect client EXECUTE remains on %', routine;
    END IF;
  END LOOP;
END
$r10$;
COMMIT;
