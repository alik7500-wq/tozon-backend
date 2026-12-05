BEGIN;
CREATE FUNCTION tozon_internal.guard_imported_crm_history() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $guard$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.source_import_batch_id IS NOT NULL THEN RAISE EXCEPTION 'IMPORTED_CRM_HISTORY_READ_ONLY';END IF;
  RETURN OLD;
 ELSIF TG_OP='UPDATE' THEN
  IF NEW.source_import_batch_id IS DISTINCT FROM OLD.source_import_batch_id THEN RAISE EXCEPTION 'IMPORT_SOURCE_IMMUTABLE';END IF;
  IF OLD.source_import_batch_id IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'IMPORTED_CRM_HISTORY_READ_ONLY';END IF;
 ELSE
  PERFORM tozon_internal.is_verified_cash_import(to_jsonb(NEW));
 END IF;
 RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION tozon_internal.guard_imported_crm_history() FROM PUBLIC,anon,authenticated,service_role;
DO $tables$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['deal_audit_logs','deal_source_history','lead_assignment_history','lead_interested_units','lead_notes','lead_status_history','unit_status_history'] LOOP
  EXECUTE format('ALTER TABLE public.%I ADD COLUMN source_import_batch_id uuid REFERENCES tozon_import.batches(id) ON DELETE RESTRICT',t);
  EXECUTE format('CREATE TRIGGER aa_imported_crm_history_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION tozon_internal.guard_imported_crm_history()',t);
 END LOOP;
END $tables$;
COMMIT;
