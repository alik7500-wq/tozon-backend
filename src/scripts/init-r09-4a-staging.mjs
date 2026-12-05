/**
 * R09.4F.1: Unified PostgreSQL 17.6 + PostgREST Staging Schema Initializer.
 *
 * Reconstructs the production pre-060 schema from verified read-only snapshots:
 *   1. Roles (`anon`, `authenticated`, `service_role` with BYPASSRLS), schemas (`public`, `buyer_internal`, `tozon_internal`), `pgcrypto`
 *   2. Exact `tozon_internal.customer_pko_counter` structure (`id smallint PK CHECK (id=1)`, `last_number bigint NOT NULL CHECK (last_number>=94)`, owner `postgres`, RLS on, FORCE RLS off, privileges `postgres` only, initial synthetic seed `94`)
 *   3. `112` `public` base tables from `TOZON_R09_4E_Production_Catalog_2026-12-04.json` (types, NOT NULL, DEFAULT, PK/UNIQUE/CHECK/FK, indexes, RLS, policies, ACL)
 *   4. `121` functions (`public`, `buyer_internal`, `tozon_internal`) and `40` triggers from `TOZON_R09_4E_Production_Functions_Triggers_2026-12-05.json` (exact owners, SECURITY DEFINER, search_path, ACL, enabled state; guard triggers NOT disabled)
 *   5. Canonical `crm_roles` seed + migration chain `060` through `082` in exact order
 *   6. PostgREST schema cache reload (`NOTIFY pgrst, 'reload schema'`) + readiness wait
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const serverDir = path.resolve(__dirname, '../..');
const migrationsDir = path.resolve(__dirname, '../db/migrations');
const docsDir = path.resolve(serverDir, 'docs/crm-sales');

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';
const dbUrl = process.env.TEST_DATABASE_URL || 'postgres://postgres:tozon_r09_4a_test_password@127.0.0.1:55432/tozon_staging_test';
const pgrstUrl = (process.env.TEST_SUPABASE_URL || 'http://127.0.0.1:55433').replace(/\/$/, '');
const pgrstSecret = process.env.PGRST_JWT_SECRET || 'tozon_r09_4a_staging_jwt_secret_at_least_32_chars';

if (dbUrl.includes(PRODUCTION_PROJECT_REF) || pgrstUrl.includes(PRODUCTION_PROJECT_REF)) {
  console.error('FATAL_PRODUCTION_REFERENCE_DETECTED');
  process.exit(2);
}

const cat = JSON.parse(readFileSync(path.join(docsDir, 'TOZON_R09_4E_Production_Catalog_2026-12-04.json'), 'utf8'));
const fnt = JSON.parse(readFileSync(path.join(docsDir, 'TOZON_R09_4E_Production_Functions_Triggers_2026-12-05.json'), 'utf8'));
const sec = cat.sections;

const sql = postgres(dbUrl, { max: 1, connection: { statement_timeout: 30000 } });

function mapColType(c) {
  if (c.data_type === 'ARRAY') return `${c.udt_name.replace(/^_/, '')}[]`;
  if (c.data_type === 'USER-DEFINED') return c.udt_name;
  return c.data_type;
}

try {
  // 1. Roles, extensions, schemas, and exact tozon_internal.customer_pko_counter
  await sql.unsafe(`
    CREATE EXTENSION IF NOT EXISTS pgcrypto;
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      ALTER ROLE service_role WITH BYPASSRLS;
    END $$;

    CREATE SCHEMA IF NOT EXISTS buyer_internal;
    CREATE SCHEMA IF NOT EXISTS tozon_internal;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT USAGE ON SCHEMA buyer_internal, tozon_internal TO service_role;

    CREATE TABLE IF NOT EXISTS tozon_internal.customer_pko_counter (
      id smallint PRIMARY KEY CHECK (id = 1),
      last_number bigint NOT NULL CHECK (last_number >= 94)
    );
    ALTER TABLE tozon_internal.customer_pko_counter OWNER TO postgres;
    ALTER TABLE tozon_internal.customer_pko_counter ENABLE ROW LEVEL SECURITY;
    ALTER TABLE tozon_internal.customer_pko_counter NO FORCE ROW LEVEL SECURITY;
    REVOKE ALL ON TABLE tozon_internal.customer_pko_counter FROM PUBLIC, anon, authenticated, service_role;
    GRANT ALL ON TABLE tozon_internal.customer_pko_counter TO postgres;
    INSERT INTO tozon_internal.customer_pko_counter (id, last_number)
    VALUES (1, 94)
    ON CONFLICT (id) DO NOTHING;

    CREATE TABLE IF NOT EXISTS public._r09_4a_applied_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // Check if base production tables were already initialized
  const [{ exists: baseAlreadyInit }] = await sql`
    SELECT EXISTS (
      SELECT 1 FROM information_schema.tables
      WHERE table_schema = 'public' AND table_name = 'leads'
    ) AS exists
  `;

  let functionsRestored = 0;
  let triggersRestored = 0;

  if (!baseAlreadyInit) {
    // 2. Restore all 112 public base tables from production catalog
    const baseTables = new Set(sec.rls.map((r) => r.table_name));
    const colsByT = {};
    for (const c of sec.columns) {
      if (baseTables.has(c.table_name)) (colsByT[c.table_name] ||= []).push(c);
    }
    const consByT = {};
    for (const c of sec.constraints) {
      if (baseTables.has(c.table_name)) (consByT[c.table_name] ||= []).push(c);
    }
    const idxByT = {};
    for (const i of sec.indexes) {
      if (baseTables.has(i.tablename)) (idxByT[i.tablename] ||= []).push(i);
    }
    const rlsByT = Object.fromEntries(sec.rls.map((r) => [r.table_name, r]));
    const polByT = {};
    for (const p of sec.policies) {
      if (baseTables.has(p.tablename)) (polByT[p.tablename] ||= []).push(p);
    }
    const privByT = Object.fromEntries(sec.effective_table_privileges.map((r) => [r.table_name, r]));

    const rlsSeqSet = new Set(sec.rls.map((r) => r.table_name));
    const tableNames = Object.keys(colsByT).sort();
    const fkDeferred = [];
    for (const t of tableNames) {
      const cols = colsByT[t].sort((a, b) => a.ordinal_position - b.ordinal_position);
      for (const c of cols) {
        const m = c.column_default?.match(/nextval\('([^']+)'::regclass\)/);
        if (m) await sql.unsafe(`CREATE SEQUENCE IF NOT EXISTS ${m[1]};`);
      }
      const colDefs = cols.map((c) => {
        const parts = [`"${c.column_name}"`, mapColType(c)];
        if (c.is_nullable === 'NO') parts.push('NOT NULL');
        if (c.column_default !== null && c.column_default !== undefined) {
          parts.push(`DEFAULT ${c.column_default}`);
        } else if (
          c.column_name === 'id'
          && (c.data_type === 'integer' || c.data_type === 'bigint')
          && rlsSeqSet.has(`${t}_id_seq`)
        ) {
          parts.push('GENERATED BY DEFAULT AS IDENTITY');
        }
        return '  ' + parts.join(' ');
      });
      const cons = consByT[t] || [];
      for (const con of cons) {
        if (con.contype === 'f') {
          const refMatch = con.definition.match(/REFERENCES\s+(?:public\.)?([a-zA-Z0-9_]+)/);
          if (refMatch && colsByT[refMatch[1]]) {
            fkDeferred.push(`ALTER TABLE public.${t} ADD CONSTRAINT "${con.conname}" ${con.definition};`);
          }
          continue;
        }
        colDefs.push(`  CONSTRAINT "${con.conname}" ${con.definition}`);
      }
      await sql.unsafe(`CREATE TABLE IF NOT EXISTS public.${t} (\n${colDefs.join(',\n')}\n);`);

      const conNames = new Set(cons.map((c) => c.conname));
      for (const ix of idxByT[t] || []) {
        if (conNames.has(ix.indexname)) continue;
        await sql.unsafe(`${ix.indexdef};`);
      }

      const rls = rlsByT[t];
      if (rls?.relrowsecurity) await sql.unsafe(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
      for (const pol of polByT[t] || []) {
        const roles = pol.roles.replace(/^\{|\}$/g, '');
        const usingClause = pol.qual ? ` USING (${pol.qual})` : '';
        const checkClause = pol.with_check ? ` WITH CHECK (${pol.with_check})` : '';
        await sql.unsafe(`CREATE POLICY "${pol.policyname}" ON public.${t} AS ${pol.permissive} FOR ${pol.cmd} TO ${roles}${usingClause}${checkClause};`);
      }

      const priv = privByT[t];
      await sql.unsafe(`REVOKE ALL ON public.${t} FROM PUBLIC, anon, authenticated;`);
      if (priv) {
        if (priv.anon_select) await sql.unsafe(`GRANT SELECT ON public.${t} TO anon;`);
        if (priv.anon_insert) await sql.unsafe(`GRANT INSERT ON public.${t} TO anon;`);
        if (priv.anon_update) await sql.unsafe(`GRANT UPDATE ON public.${t} TO anon;`);
        if (priv.anon_delete) await sql.unsafe(`GRANT DELETE ON public.${t} TO anon;`);
        if (priv.authenticated_select) await sql.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${t} TO authenticated;`);
        if (priv.service_role_any_dml) await sql.unsafe(`GRANT ALL ON public.${t} TO service_role;`);
      }
    }

    for (const r of sec.rls) {
      if (r.table_name.endsWith('_seq') && !colsByT[r.table_name]) {
        await sql.unsafe(`CREATE SEQUENCE IF NOT EXISTS public."${r.table_name}";`);
      }
    }
    for (const fkSql of fkDeferred) {
      await sql.unsafe(fkSql);
    }
    await sql.unsafe('GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;');

    // 3. Restore all 121 production functions (public, buyer_internal, tozon_internal)
    let pendingFns = [...fnt.functions];
    for (let pass = 0; pass < 3 && pendingFns.length > 0; pass += 1) {
      const nextPending = [];
      for (const f of pendingFns) {
        try {
          await sql.unsafe(f.definition);
          const sig = `${f.schema_name}."${f.proname}"(${f.identity_args})`;
          if (f.owner === 'postgres') {
            await sql.unsafe(`ALTER FUNCTION ${sig} OWNER TO postgres;`);
          }
          await sql.unsafe(`REVOKE ALL ON FUNCTION ${sig} FROM PUBLIC, anon, authenticated, service_role;`);
          const aclStr = (f.acl || '').replace(/^\{|\}$/g, '');
          if (aclStr) {
            for (const entry of aclStr.split(',')) {
              const [granteeRaw] = entry.split('=');
              const grantee = granteeRaw === '' ? 'PUBLIC' : granteeRaw;
              if (['PUBLIC', 'postgres', 'anon', 'authenticated', 'service_role'].includes(grantee)) {
                await sql.unsafe(`GRANT EXECUTE ON FUNCTION ${sig} TO ${grantee};`);
              }
            }
          }
          functionsRestored += 1;
        } catch (err) {
          if (pass < 2) nextPending.push(f);
          else throw new Error(`Function restore failed (${f.schema_name}.${f.proname}): ${err.message}`);
        }
      }
      pendingFns = nextPending;
    }

    // 4. Restore all 40 production triggers with exact enabled state (guard triggers NOT disabled)
    for (const tr of fnt.triggers) {
      await sql.unsafe(tr.definition);
      if (tr.enabled === 'D') {
        await sql.unsafe(`ALTER TABLE ${tr.schema_name}."${tr.table_name}" DISABLE TRIGGER "${tr.trigger_name}";`);
      } else if (tr.enabled === 'A') {
        await sql.unsafe(`ALTER TABLE ${tr.schema_name}."${tr.table_name}" ENABLE ALWAYS TRIGGER "${tr.trigger_name}";`);
      } else if (tr.enabled === 'R') {
        await sql.unsafe(`ALTER TABLE ${tr.schema_name}."${tr.table_name}" ENABLE REPLICA TRIGGER "${tr.trigger_name}";`);
      }
      triggersRestored += 1;
    }

    // 5. Canonical crm_roles reference rows (required by users_role_fkey)
    await sql.unsafe(`
      INSERT INTO public.crm_roles (code, name, is_system)
      VALUES
        ('ADMIN', 'Admin', true),
        ('DIRECTOR', 'Director', true),
        ('SALES_MANAGER', 'Sales Manager', true),
        ('SALES_REP', 'Sales Rep', true),
        ('FINANCE_MANAGER', 'Finance Manager', true),
        ('WAREHOUSE_MANAGER', 'Warehouse Manager', true)
      ON CONFLICT (code) DO NOTHING;
    `);
  }

  // 6. Apply migrations 060..082 in exact order
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => /^(06[0-9]|07[0-9]|08[0-2])_.*\.sql$/.test(f))
    .sort();

  const alreadyRows = await sql`SELECT name FROM public._r09_4a_applied_migrations`;
  const alreadySet = new Set(alreadyRows.map((r) => r.name));
  const appliedNow = [];

  for (const file of migrationFiles) {
    if (alreadySet.has(file)) continue;
    const raw = readFileSync(path.join(migrationsDir, file), 'utf8');
    await sql.unsafe(raw);
    await sql`INSERT INTO public._r09_4a_applied_migrations (name) VALUES (${file}) ON CONFLICT (name) DO NOTHING`;
    appliedNow.push(file);
  }

  // 7. Reload PostgREST schema cache and wait until PostgREST responds
  await sql`NOTIFY pgrst, 'reload schema'`;

  const serviceToken = jwt.sign(
    { role: 'service_role', iss: 'postgrest' },
    pgrstSecret,
    { expiresIn: '1h' }
  );

  let pgrstReady = false;
  for (let i = 0; i < 30; i += 1) {
    try {
      const r = await fetch(`${pgrstUrl}/rest/v1/crm_outbox_settings?select=id&limit=1`, {
        headers: { apikey: serviceToken, Authorization: `Bearer ${serviceToken}` }
      });
      if (r.ok) {
        pgrstReady = true;
        break;
      }
    } catch {
      // retry
    }
    await new Promise((res) => setTimeout(res, 500));
  }

  if (!pgrstReady) {
    throw new Error('POSTGREST_SCHEMA_NOT_READY');
  }

  const [{ version: pgVersion }] = await sql`SHOW server_version`;

  console.log(JSON.stringify({
    status: 'READY',
    postgresVersion: pgVersion,
    baseAlreadyInitialized: baseAlreadyInit,
    functionsRestored,
    triggersRestored,
    appliedCount: appliedNow.length,
    totalTrackedMigrations: migrationFiles.length,
    migrations: migrationFiles
  }, null, 2));
} finally {
  await sql.end({ timeout: 5 });
}
