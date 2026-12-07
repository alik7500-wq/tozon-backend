DO $$
DECLARE r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['anon','authenticated'] LOOP
    IF has_table_privilege(r,'public.manual_notification_history','SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER') OR
       has_any_column_privilege(r,'public.manual_notification_history','SELECT,INSERT,UPDATE,REFERENCES') OR
       has_sequence_privilege(r,'public.manual_notification_history_id_seq','USAGE,SELECT,UPDATE') OR
       has_function_privilege(r,'public.guard_manual_notification_history()','EXECUTE') THEN
      RAISE EXCEPTION 'Unexpected journal privilege for %', r;
    END IF;
  END LOOP;
  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid='public.manual_notification_history'::regclass)
     OR NOT has_table_privilege('service_role','public.manual_notification_history','SELECT')
     OR NOT has_table_privilege('service_role','public.manual_notification_history','INSERT')
     OR has_table_privilege('service_role','public.manual_notification_history','UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
     OR NOT has_sequence_privilege('service_role','public.manual_notification_history_id_seq','USAGE')
     OR NOT has_sequence_privilege('service_role','public.manual_notification_history_id_seq','SELECT')
     OR has_sequence_privilege('service_role','public.manual_notification_history_id_seq','UPDATE')
     OR has_function_privilege('service_role','public.guard_manual_notification_history()','EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected service_role journal privileges';
  END IF;
  IF (SELECT sum(amount) FROM public.payments) IS DISTINCT FROM 125.25
     OR (SELECT status FROM public.sms_events WHERE id=21) IS DISTINCT FROM 'AWAITING_CONFIRMATION' THEN
    RAISE EXCEPTION 'Unexpected mutation during migration';
  END IF;
END $$;
