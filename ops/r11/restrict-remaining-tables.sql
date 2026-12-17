-- R11-C. Depends on R10, verified server route compatibility and 3D cutover.
BEGIN;
SET LOCAL lock_timeout = '3s';
SET LOCAL statement_timeout = '30s';
SET LOCAL search_path = pg_catalog;

DO $r11$
DECLARE
  relation regclass;
  column_list text;
  object_name text;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'service_role' AND rolbypassrls) THEN
    RAISE EXCEPTION 'R11: service_role must have BYPASSRLS';
  END IF;

  FOREACH object_name IN ARRAY ARRAY[
    'buildings', 'dictionaries', 'floors', 'layout_types', 'map_hotspots',
    'panorama_360', 'panorama_hotspots', 'project_media', 'projects',
    'scene_3d', 'scene_3d_entities', 'sections', 'tours_360', 'units', 'visual_maps',
    'unit_status_history' -- defense in depth, outside the 27 audited tables
  ] LOOP
    relation := ('public.' || object_name)::regclass;
    SELECT string_agg(quote_ident(attname), ', ' ORDER BY attnum) INTO column_list
      FROM pg_attribute WHERE attrelid = relation AND attnum > 0 AND NOT attisdropped;
    IF EXISTS (SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) privilege
      WHERE NOT has_table_privilege('service_role', relation, privilege)) THEN
      RAISE EXCEPTION 'R11: missing server privilege on %', relation;
    END IF;

    EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE %s FROM PUBLIC, anon, authenticated', relation);
    EXECUTE format('REVOKE ALL PRIVILEGES (%s) ON TABLE %s FROM PUBLIC, anon, authenticated', column_list, relation);
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', relation);

    IF EXISTS (
      SELECT FROM unnest(ARRAY['anon','authenticated']) AS client(role)
      WHERE has_table_privilege(client.role, relation, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
         OR has_any_column_privilege(client.role, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
    ) THEN
      RAISE EXCEPTION 'R11: indirect client privilege on %', relation;
    END IF;
    IF EXISTS (SELECT FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE']) privilege
      WHERE NOT has_table_privilege('service_role', relation, privilege)) THEN
      RAISE EXCEPTION 'R11: server depended on a revoked grant on %', relation;
    END IF;
  END LOOP;
END
$r11$;
COMMIT;
