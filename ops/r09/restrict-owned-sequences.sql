SET LOCAL lock_timeout='5s'; SET LOCAL statement_timeout='30s';
DO $security$
DECLARE item record;
BEGIN
 FOR item IN
  SELECT DISTINCT n.nspname,s.relname,s.oid FROM pg_class s
  JOIN pg_namespace n ON n.oid=s.relnamespace
  JOIN pg_depend d ON d.objid=s.oid AND d.deptype IN ('a','i')
  JOIN pg_class t ON t.oid=d.refobjid
  JOIN pg_namespace tn ON tn.oid=t.relnamespace
  WHERE s.relkind='S' AND n.nspname='public' AND tn.nspname='public'
  AND t.relname = ANY(ARRAY[
   'users','leads','lead_notes','deals','deal_audit_logs','deal_payment_schedules',
   'payments','expenses','cash_transfers','identity_documents','passport_ai_audit_logs','finance_audit_backups',
   'buildings','dictionaries','floors','layout_types','map_hotspots','panorama_360','panorama_hotspots','project_media',
   'projects','scene_3d','scene_3d_entities','sections','tours_360','units','visual_maps',
   'contacts','lead_communications','lead_stage_history','user_project_access','crm_event_outbox',
   'crm_outbox_settings','crm_automation_rules','crm_automation_executions','crm_instagram_send_operations',
   'call_ai_analyses','call_ai_settings','contact_merge_audit','tasks','sales_plans','user_notifications',
   'lead_assignment_history','lead_distribution_settings'])
 LOOP
  EXECUTE format('GRANT USAGE, SELECT ON SEQUENCE %I.%I TO service_role',item.nspname,item.relname);
  EXECUTE format('REVOKE ALL ON SEQUENCE %I.%I FROM PUBLIC, anon, authenticated',item.nspname,item.relname);
  IF has_sequence_privilege('anon',item.oid,'USAGE,SELECT,UPDATE')
   OR has_sequence_privilege('authenticated',item.oid,'USAGE,SELECT,UPDATE')
   OR NOT has_sequence_privilege('service_role',item.oid,'USAGE')
  THEN RAISE EXCEPTION 'Sequence privilege verification failed: %',item.relname; END IF;
 END LOOP;
END $security$;