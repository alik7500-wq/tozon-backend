BEGIN;
CREATE FUNCTION tozon_internal.guard_imported_cost_history() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $guard$
BEGIN
 IF TG_OP='DELETE' THEN
  IF OLD.source_import_batch_id IS NOT NULL THEN RAISE EXCEPTION 'IMPORTED_COST_HISTORY_READ_ONLY';END IF;
  RETURN OLD;
 ELSIF TG_OP='UPDATE' THEN
  IF NEW.source_import_batch_id IS DISTINCT FROM OLD.source_import_batch_id THEN RAISE EXCEPTION 'IMPORT_SOURCE_IMMUTABLE';END IF;
  IF OLD.source_import_batch_id IS NOT NULL AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN RAISE EXCEPTION 'IMPORTED_COST_HISTORY_READ_ONLY';END IF;
 ELSE
  PERFORM tozon_internal.is_verified_cash_import(to_jsonb(NEW));
 END IF;
 RETURN NEW;
END $guard$;
REVOKE ALL ON FUNCTION tozon_internal.guard_imported_cost_history() FROM PUBLIC,anon,authenticated,service_role;
DO $tables$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['cost_building_bases','cost_expense_allocations','cost_material_usages','cost_material_payment_links','cost_audit','cost_material_audit'] LOOP
  EXECUTE format('ALTER TABLE public.%I ADD COLUMN source_import_batch_id uuid REFERENCES tozon_import.batches(id) ON DELETE RESTRICT',t);
  EXECUTE format('CREATE TRIGGER aa_imported_cost_source_guard BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION tozon_internal.guard_imported_cost_history()',t);
 END LOOP;
END $tables$;
-- Polymorphic audit IDs are live links; snapshots retain original identities.
-- A missing historical entity is evidence, never a fabricated new expense.
ALTER TABLE public.cost_audit ADD COLUMN source_entity_id integer;
ALTER TABLE public.cost_audit ALTER COLUMN entity_id DROP NOT NULL;
ALTER TABLE public.cost_audit ADD CONSTRAINT cost_audit_live_or_source_entity CHECK(
 entity_id IS NOT NULL OR (source_import_batch_id IS NOT NULL AND source_entity_id IS NOT NULL)
);
ALTER TABLE public.cost_audit ADD CONSTRAINT cost_audit_source_requires_import CHECK(source_entity_id IS NULL OR source_import_batch_id IS NOT NULL);
ALTER TABLE public.cost_material_audit ADD COLUMN source_entity_id uuid;
ALTER TABLE public.cost_material_audit ADD CONSTRAINT cost_material_audit_source_requires_import CHECK(source_entity_id IS NULL OR source_import_batch_id IS NOT NULL);
COMMIT;
