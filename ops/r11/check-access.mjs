import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { checkAccess } from '../r10/check-access.mjs';

const first = await readFile(new URL('./stop-default-client-grants.sql', import.meta.url), 'utf8');
const managed = await readFile(new URL('./stop-managed-default-client-grants.sql', import.meta.url), 'utf8');
const last = await readFile(new URL('./restrict-remaining-tables.sql', import.meta.url), 'utf8');
export const tables = [
  'buildings', 'dictionaries', 'floors', 'layout_types', 'map_hotspots', 'panorama_360',
  'panorama_hotspots', 'project_media', 'projects', 'scene_3d', 'scene_3d_entities',
  'sections', 'tours_360', 'units', 'visual_maps'
];

export const remainingFixtureSql = tables.filter(name => !['units','projects'].includes(name)).map(name => `
  CREATE TABLE public.${name}(id integer PRIMARY KEY);
  GRANT ALL ON public.${name} TO anon, authenticated, service_role;
`).join('');

export async function checkR11(db) {
  await checkAccess(db);
  await db.exec(`
    CREATE ROLE supabase_admin;
    GRANT CREATE ON SCHEMA public TO supabase_admin;
    ${remainingFixtureSql}
    ${['postgres', 'supabase_admin'].map(role => ['TABLES', 'FUNCTIONS', 'SEQUENCES'].map(kind => `
      ALTER DEFAULT PRIVILEGES FOR ROLE ${role} IN SCHEMA public
      GRANT ALL ON ${kind} TO anon, authenticated, service_role;
    `).join('')).join('')}
    CREATE FUNCTION public.preexisting_rpc() RETURNS integer LANGUAGE sql AS 'SELECT 1';
  `);
  await db.exec(first);
  await db.exec(first);
  await db.exec(managed);
  await db.exec(managed);
  for (const role of ['postgres', 'supabase_admin']) {
    await db.exec(`
      SET ROLE ${role};
      CREATE TABLE public.future_${role}(id integer);
      CREATE SEQUENCE public.seq_${role};
      CREATE FUNCTION public.rpc_${role}() RETURNS integer LANGUAGE sql AS 'SELECT 1';
      RESET ROLE;
    `);
    for (const client of ['anon', 'authenticated']) {
      const { rows: [acl] } = await db.query(`SELECT
        has_table_privilege($1, $2, 'SELECT,INSERT,UPDATE,DELETE') AS tbl,
        has_sequence_privilege($1, $3, 'SELECT,UPDATE,USAGE') AS seq,
        has_function_privilege($1, $4, 'EXECUTE') AS rpc,
        has_function_privilege($1, 'public.preexisting_rpc()', 'EXECUTE') AS existing
      `, [client, `public.future_${role}`, `public.seq_${role}`, `public.rpc_${role}()`]);
      assert.deepEqual(acl, {tbl:false, seq:false, rpc:false, existing:true});
    }
    assert.equal((await db.query(
      "SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS server",
      [`public.rpc_${role}()`]
    )).rows[0].server, true);
  }
  await db.exec(last);
  await db.exec(last);
  const { rows: [{ count }] } = await db.query(
    "SELECT count(*)::int AS count FROM pg_class WHERE relnamespace='public'::regnamespace AND relrowsecurity"
  );
  assert.equal(count, 28); // 27 audited tables plus unit_status_history
  for (const client of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${client}`);
    for (const name of [...tables, 'unit_status_history']) {
      const column = name === 'unit_status_history' ? 'unit_id' : 'id';
      await assert.rejects(db.query(`SELECT ${column} FROM public.${name} WHERE false`), {code:'42501'});
      await assert.rejects(db.query(`INSERT INTO public.${name} (${column}) VALUES (99)`), {code:'42501'});
      await assert.rejects(db.query(`UPDATE public.${name} SET ${column}=99 WHERE false`), {code:'42501'});
      await assert.rejects(db.query(`DELETE FROM public.${name} WHERE false`), {code:'42501'});
    }
    await db.exec('RESET ROLE');
  }
  await db.exec('SET ROLE service_role');
  await db.query('SELECT id FROM public.units');
  await db.exec('RESET ROLE');
}
