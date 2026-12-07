-- Read-only post-migration verification. Run in isolation first.
-- An absent object intentionally raises an error. No business rows are read.
BEGIN READ ONLY;
SET LOCAL lock_timeout = '2s';
SET LOCAL statement_timeout = '10s';

WITH obj AS (
  SELECT 'public.manual_notification_history'::regclass AS journal,
         'public.manual_notification_history_id_seq'::regclass AS seq,
         'public.guard_manual_notification_history()'::regprocedure AS guard
)
SELECT c.relrowsecurity AS rls_enabled,
       NOT EXISTS (SELECT 1 FROM pg_policy WHERE polrelid = obj.journal) AS no_rls_policies,
       EXISTS (
         SELECT 1 FROM pg_trigger
          WHERE tgrelid = obj.journal AND tgfoid = obj.guard
            AND tgname = 'guard_manual_notification_history' AND tgenabled IN ('O','A')
            AND (tgtype & 7) = 7
       ) AS before_insert_guard,
       EXISTS (
         SELECT 1 FROM pg_index
          WHERE indrelid = obj.journal
            AND indexrelid = 'public.manual_notification_one_confirmation'::regclass
            AND indisunique AND indisvalid AND indpred IS NOT NULL
       ) AS unique_confirmation_index,
       EXISTS (
         SELECT 1 FROM pg_constraint
          WHERE conrelid = obj.journal AND contype = 'u' AND convalidated
            AND pg_get_constraintdef(oid) = 'UNIQUE (operation_id)'
       ) AS unique_operation,
       NOT p.prosecdef AS guard_security_invoker
  FROM obj JOIN pg_class c ON c.oid = obj.journal
           JOIN pg_proc p ON p.oid = obj.guard;

-- Expected for anon/authenticated: every privilege below is false.
-- Expected for service_role: journal_read, journal_insert, sequence_usage,
-- sequence_read, and bypass_rls are true. Review any extra rights.
SELECT rolname,
       has_table_privilege(oid,'public.manual_notification_history','SELECT') AS journal_read,
       has_table_privilege(oid,'public.manual_notification_history','INSERT') AS journal_insert,
       has_table_privilege(oid,'public.manual_notification_history',
                           'UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') AS journal_extra,
       has_any_column_privilege(oid,'public.manual_notification_history',
                                'SELECT,INSERT,UPDATE,REFERENCES') AS journal_column_access,
       has_sequence_privilege(oid,'public.manual_notification_history_id_seq','USAGE') AS sequence_usage,
       has_sequence_privilege(oid,'public.manual_notification_history_id_seq','SELECT') AS sequence_read,
       has_sequence_privilege(oid,'public.manual_notification_history_id_seq','UPDATE') AS sequence_update,
       has_function_privilege(oid,'public.guard_manual_notification_history()','EXECUTE') AS guard_execute,
       rolbypassrls AS bypass_rls
  FROM pg_roles
 WHERE rolname IN ('anon','authenticated','service_role')
 ORDER BY rolname;

-- Expected: validated FKs to projects, leads, deals, users, journal and sms_events.
-- Check defs for allowed channel/language, phone/text, status and parent combinations.
SELECT conname, contype, convalidated, pg_get_constraintdef(oid) AS definition
  FROM pg_constraint
 WHERE conrelid = 'public.manual_notification_history'::regclass
 ORDER BY contype, conname;

ROLLBACK;
