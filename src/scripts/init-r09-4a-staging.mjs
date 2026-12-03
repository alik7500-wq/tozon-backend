/**
 * R09.4A.1: Idempotent PostgreSQL + PostgREST staging schema initializer.
 *
 * Applies:
 *   1. Roles (`anon`, `authenticated`, `service_role`)
 *   2. Real PostgreSQL pre-060 base tables + `038_create_user_notifications.sql`
 *   3. Full migration chain `060` through `082` in exact order
 *   4. PostgREST schema cache reload (`NOTIFY pgrst, 'reload schema'`) + readiness wait
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import postgres from 'postgres';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const migrationsDir = path.resolve(__dirname, '../db/migrations');

const PRODUCTION_PROJECT_REF = 'yeslzrrcwgcqfxhgbrqk';
const dbUrl = process.env.TEST_DATABASE_URL || 'postgres://postgres:tozon_r09_4a_test_password@127.0.0.1:55432/tozon_staging_test';
const pgrstUrl = (process.env.TEST_SUPABASE_URL || 'http://127.0.0.1:55433').replace(/\/$/, '');
const pgrstSecret = process.env.PGRST_JWT_SECRET || 'tozon_r09_4a_staging_jwt_secret_at_least_32_chars';

if (dbUrl.includes(PRODUCTION_PROJECT_REF) || pgrstUrl.includes(PRODUCTION_PROJECT_REF)) {
  console.error('FATAL_PRODUCTION_REFERENCE_DETECTED');
  process.exit(2);
}

const sql = postgres(dbUrl, { max: 1, connection: { statement_timeout: 30000 } });

try {
  // 1. Roles
  await sql.unsafe(`
    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN BYPASSRLS; END IF;
      ALTER ROLE service_role WITH BYPASSRLS;
    END $$;
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
  `);

  // 2. Real PostgreSQL pre-060 base tables (matching production schema required by 060-082)
  await sql.unsafe(`
    CREATE TABLE IF NOT EXISTS public.users (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT UNIQUE,
      password_hash TEXT,
      role TEXT NOT NULL DEFAULT 'SALES_MANAGER',
      permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
      is_active INTEGER NOT NULL DEFAULT 1,
      is_sales_rep BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE public.users ADD COLUMN IF NOT EXISTS permissions JSONB NOT NULL DEFAULT '[]'::jsonb;

    CREATE TABLE IF NOT EXISTS public.projects (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT,
      developer_name TEXT,
      address TEXT,
      description TEXT,
      currency TEXT NOT NULL DEFAULT 'TJS',
      archived_at TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.buildings (
      id BIGSERIAL PRIMARY KEY,
      project_id BIGINT NOT NULL REFERENCES public.projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.sections (
      id BIGSERIAL PRIMARY KEY,
      building_id BIGINT NOT NULL REFERENCES public.buildings(id) ON DELETE CASCADE,
      name TEXT NOT NULL DEFAULT 'Секция 1',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.floors (
      id BIGSERIAL PRIMARY KEY,
      section_id BIGINT NOT NULL REFERENCES public.sections(id) ON DELETE CASCADE,
      floor_number INTEGER NOT NULL DEFAULT 1,
      name TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.units (
      id BIGSERIAL PRIMARY KEY,
      building_id BIGINT REFERENCES public.buildings(id) ON DELETE CASCADE,
      floor_id BIGINT REFERENCES public.floors(id) ON DELETE SET NULL,
      unit_number TEXT NOT NULL,
      unit_kind TEXT NOT NULL DEFAULT 'APARTMENT',
      floor INTEGER DEFAULT 1,
      rooms INTEGER DEFAULT 1,
      area_sqm NUMERIC(10,2) DEFAULT 50.00,
      area_m2_x100 INTEGER DEFAULT 5000,
      price_per_m2_minor BIGINT DEFAULT 1000000,
      status TEXT NOT NULL DEFAULT 'AVAILABLE',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    ALTER TABLE public.units ADD COLUMN IF NOT EXISTS floor_id BIGINT REFERENCES public.floors(id) ON DELETE SET NULL;
    ALTER TABLE public.units ADD COLUMN IF NOT EXISTS unit_kind TEXT NOT NULL DEFAULT 'APARTMENT';
    ALTER TABLE public.units ADD COLUMN IF NOT EXISTS area_m2_x100 INTEGER DEFAULT 5000;
    ALTER TABLE public.units ADD COLUMN IF NOT EXISTS price_per_m2_minor BIGINT DEFAULT 1000000;

    CREATE TABLE IF NOT EXISTS public.leads (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      phone TEXT,
      secondary_phone TEXT,
      passport_series TEXT,
      passport_number TEXT,
      inn TEXT,
      source TEXT DEFAULT 'PHONE',
      status TEXT NOT NULL DEFAULT 'NEW',
      responsible_user_id BIGINT REFERENCES public.users(id),
      interested_project_id BIGINT REFERENCES public.projects(id),
      budget_min_minor BIGINT,
      budget_max_minor BIGINT,
      notes TEXT,
      lost_reason TEXT,
      lost_reason_code TEXT,
      assigned_at TIMESTAMPTZ,
      reassignment_reason TEXT,
      created_at TEXT NOT NULL DEFAULT NOW()::TEXT,
      updated_at TEXT NOT NULL DEFAULT NOW()::TEXT,
      archived_at TEXT
    );
    ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS lost_reason TEXT;
    ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS lost_reason_code TEXT;
    ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS passport_series TEXT;
    ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS passport_number TEXT;
    ALTER TABLE public.leads ADD COLUMN IF NOT EXISTS inn TEXT;

    CREATE TABLE IF NOT EXISTS public.deals (
      id BIGSERIAL PRIMARY KEY,
      contract_number TEXT UNIQUE,
      lead_id BIGINT NOT NULL REFERENCES public.leads(id),
      unit_id BIGINT NOT NULL REFERENCES public.units(id),
      responsible_user_id BIGINT NOT NULL REFERENCES public.users(id),
      status TEXT NOT NULL DEFAULT 'DRAFT',
      payment_type TEXT NOT NULL DEFAULT 'FULL',
      currency TEXT NOT NULL DEFAULT 'TJS',
      base_price_minor BIGINT NOT NULL DEFAULT 0,
      discount_minor BIGINT NOT NULL DEFAULT 0,
      final_price_minor BIGINT NOT NULL DEFAULT 0,
      down_payment_minor BIGINT NOT NULL DEFAULT 0,
      installment_months INTEGER DEFAULT 0,
      deal_date TEXT NOT NULL DEFAULT CURRENT_DATE::TEXT,
      signed_at TEXT,
      cancelled_at TEXT,
      cancellation_reason TEXT,
      created_at TEXT NOT NULL DEFAULT NOW()::TEXT,
      updated_at TEXT NOT NULL DEFAULT NOW()::TEXT
    );
    ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS cancelled_at TEXT;
    ALTER TABLE public.deals ADD COLUMN IF NOT EXISTS cancellation_reason TEXT;

    CREATE TABLE IF NOT EXISTS public.deal_payment_schedules (
      id BIGSERIAL PRIMARY KEY,
      deal_id BIGINT NOT NULL REFERENCES public.deals(id) ON DELETE CASCADE,
      payment_number INTEGER NOT NULL DEFAULT 1,
      due_date TEXT NOT NULL,
      amount_minor BIGINT NOT NULL DEFAULT 0,
      paid_amount_minor BIGINT NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'UPCOMING',
      created_at TEXT NOT NULL DEFAULT NOW()::TEXT,
      updated_at TEXT NOT NULL DEFAULT NOW()::TEXT
    );

    CREATE TABLE IF NOT EXISTS public.payments (
      id BIGSERIAL PRIMARY KEY,
      deal_id BIGINT REFERENCES public.deals(id) ON DELETE CASCADE,
      amount_minor BIGINT NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'TJS',
      status TEXT NOT NULL DEFAULT 'POSTED',
      payment_date TEXT NOT NULL DEFAULT CURRENT_DATE::TEXT,
      created_at TEXT NOT NULL DEFAULT NOW()::TEXT
    );

    CREATE TABLE IF NOT EXISTS public.tasks (
      id BIGSERIAL PRIMARY KEY,
      lead_id BIGINT REFERENCES public.leads(id),
      deal_id BIGINT,
      assigned_user_id BIGINT,
      created_by BIGINT,
      type TEXT NOT NULL DEFAULT 'CALL',
      priority TEXT DEFAULT 'NORMAL',
      title TEXT NOT NULL,
      description TEXT,
      due_at TIMESTAMPTZ,
      due_date TEXT,
      due_date_only BOOLEAN DEFAULT FALSE,
      timezone TEXT DEFAULT 'Asia/Dushanbe',
      status TEXT NOT NULL DEFAULT 'OPEN',
      completed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      idempotency_key VARCHAR(255)
    );
    ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ;
    ALTER TABLE public.tasks ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS public.lead_notes (
      id BIGSERIAL PRIMARY KEY,
      lead_id BIGINT NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
      body TEXT NOT NULL,
      author_user_id BIGINT REFERENCES public.users(id),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.lead_assignment_history (
      id BIGSERIAL PRIMARY KEY,
      lead_id BIGINT NOT NULL REFERENCES public.leads(id) ON DELETE CASCADE,
      from_user_id BIGINT REFERENCES public.users(id),
      to_user_id BIGINT REFERENCES public.users(id),
      assigned_by_user_id BIGINT REFERENCES public.users(id),
      assignment_type VARCHAR(50) NOT NULL DEFAULT 'MANUAL',
      reason TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.lead_distribution_settings (
      id BIGSERIAL PRIMARY KEY,
      enabled BOOLEAN NOT NULL DEFAULT FALSE,
      algorithm VARCHAR(50) NOT NULL DEFAULT 'LEAST_LOADED',
      max_open_leads_per_rep INTEGER NOT NULL DEFAULT 25,
      excluded_user_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      working_hours_only BOOLEAN NOT NULL DEFAULT TRUE,
      auto_reassign_on_stagnant BOOLEAN NOT NULL DEFAULT FALSE,
      updated_by_user_id BIGINT,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    INSERT INTO public.lead_distribution_settings (id, enabled)
    VALUES (1, FALSE) ON CONFLICT (id) DO NOTHING;
    SELECT setval(pg_get_serial_sequence('public.lead_distribution_settings', 'id'), COALESCE((SELECT MAX(id) FROM public.lead_distribution_settings), 1), true);

    CREATE TABLE IF NOT EXISTS public.dictionaries (
      id BIGSERIAL PRIMARY KEY,
      type TEXT NOT NULL,
      name TEXT NOT NULL,
      code TEXT,
      color TEXT DEFAULT '#64748b',
      icon TEXT,
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS public.crm_user_presence (
      user_id BIGINT PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
      current_section TEXT,
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_logout_at TIMESTAMPTZ
    );

    CREATE TABLE IF NOT EXISTS public.crm_activity_events (
      id BIGSERIAL PRIMARY KEY,
      user_id BIGINT REFERENCES public.users(id) ON DELETE SET NULL,
      actor_name TEXT,
      actor_role TEXT,
      kind TEXT,
      resource TEXT,
      entity_id TEXT,
      summary TEXT,
      http_method TEXT,
      http_status INTEGER,
      outcome TEXT,
      changed_fields JSONB,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    GRANT ALL ON public.dictionaries, public.crm_user_presence, public.crm_activity_events TO service_role;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO service_role;

    CREATE TABLE IF NOT EXISTS public._r09_4a_applied_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  // 3. Apply 038, 043, 046, 047, 050, 051, 052 + all 060..082 migrations in exact order
  const pre060Set = new Set([
    '038_create_user_notifications.sql',
    '043_lead_status_history.sql',
    '046_sales_rep_and_warehouse_role.sql',
    '047_leads_pool_sla_and_assignment.sql',
    '050_lead_interested_units.sql',
    '051_lead_distribution_settings.sql',
    '052_harden_tasks_rls_and_multi_instance_safety.sql'
  ]);
  const allSql = readdirSync(migrationsDir).filter((f) => f.endsWith('.sql')).sort();
  const targetMigrations = allSql.filter((f) => {
    if (pre060Set.has(f)) return true;
    const m = /^(\d{3})_/.exec(f);
    if (!m) return false;
    const num = Number(m[1]);
    return num >= 60 && num <= 82;
  });

  const applied = [];
  for (const file of targetMigrations) {
    const [{ exists }] = await sql`SELECT EXISTS(SELECT 1 FROM public._r09_4a_applied_migrations WHERE name = ${file}) AS exists`;
    if (!exists) {
      const content = readFileSync(path.join(migrationsDir, file), 'utf8');
      await sql.unsafe(content);
      await sql`INSERT INTO public._r09_4a_applied_migrations (name) VALUES (${file})`;
      applied.push(file);
    }
  }

  // Ensure service_role has full access to all tables/sequences for PostgREST
  await sql.unsafe(`
    GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
    GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
  `);

  // 4. Reload PostgREST schema cache and wait until /rest/v1/ responds
  await sql`NOTIFY pgrst, 'reload schema'`;

  const serviceJwt = jwt.sign({ role: 'service_role' }, pgrstSecret, { expiresIn: '2h' });
  let pgrstReady = false;
  for (let i = 0; i < 20; i += 1) {
    try {
      const res = await fetch(`${pgrstUrl}/rest/v1/projects?limit=1`, {
        headers: { apikey: serviceJwt, Authorization: `Bearer ${serviceJwt}` }
      });
      if (res.ok) {
        pgrstReady = true;
        break;
      }
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!pgrstReady) {
    throw new Error(`PostgREST gateway at ${pgrstUrl}/rest/v1/ did not become ready in time`);
  }

  console.log(JSON.stringify({
    status: 'READY',
    appliedCount: applied.length,
    totalTrackedMigrations: targetMigrations.length,
    migrations: targetMigrations
  }, null, 2));
} finally {
  await sql.end({ timeout: 5 }).catch(() => {});
}
