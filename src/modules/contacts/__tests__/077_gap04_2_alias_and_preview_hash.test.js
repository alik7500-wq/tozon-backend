import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createContactsService } from '../contacts.service.js';

function createPgliteAdapter(db) {
  return {
    from(table) {
      const state = { table, cols: '*', filters: [], orderCol: null, orderAsc: true, limitVal: null, singleMode: null, countMode: false, headOnly: false };
      const builder = {
        select(cols = '*', opts = {}) { state.cols = cols; if (opts.count) state.countMode = true; if (opts.head) state.headOnly = true; return builder; },
        eq(col, val) { state.filters.push({ op: '=', col, val }); return builder; },
        neq(col, val) { state.filters.push({ op: '<>', col, val }); return builder; },
        in(col, vals) { state.filters.push({ op: 'IN', col, val: vals }); return builder; },
        order(col, { ascending = true } = {}) { state.orderCol = col; state.orderAsc = ascending; return builder; },
        limit(n) { state.limitVal = n; return builder; },
        maybeSingle() { state.singleMode = 'maybe'; return builder; },
        async then(resolve) {
          try {
            const params = [];
            const whereParts = [];
            for (const f of state.filters) {
              if (f.op === 'IN') {
                if (!f.val || f.val.length === 0) return resolve({ data: [], error: null, count: 0 });
                params.push(f.val);
                whereParts.push(`${f.col} = ANY($${params.length})`);
              } else {
                params.push(f.val);
                whereParts.push(`${f.col} ${f.op} $${params.length}`);
              }
            }
            const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
            const orderSql = state.orderCol ? `ORDER BY ${state.orderCol} ${state.orderAsc ? 'ASC' : 'DESC'}` : '';
            const limitSql = state.limitVal ? `LIMIT ${Number(state.limitVal)}` : '';

            if (state.headOnly && state.countMode) {
              const res = await db.query(`SELECT COUNT(*)::int AS c FROM public.${state.table} ${whereSql}`, params);
              return resolve({ data: null, count: res.rows[0].c, error: null });
            }

            const res = await db.query(`SELECT * FROM public.${state.table} ${whereSql} ${orderSql} ${limitSql}`, params);
            const rows = res.rows;
            if (state.table === 'leads' && state.cols.includes('projects!interested_project_id')) {
              for (const row of rows) {
                row.projects = row.interested_project_id
                  ? (await db.query(`SELECT name FROM public.projects WHERE id = $1`, [row.interested_project_id])).rows[0] || null
                  : null;
                row.deals = state.cols.includes('deals(')
                  ? (await db.query(`SELECT id, status, contract_number FROM public.deals WHERE lead_id = $1`, [row.id])).rows
                  : [];
              }
            }
            if (state.singleMode === 'maybe') return resolve({ data: rows[0] || null, error: null });
            return resolve({ data: rows, error: null });
          } catch (error) {
            return resolve({ data: null, error });
          }
        }
      };
      return builder;
    },
    async rpc(fnName, params) {
      if (fnName === 'fn_compute_contact_merge_preview_hash') {
        const res = await db.query(
          `SELECT public.fn_compute_contact_merge_preview_hash($1, $2) AS res`,
          [params.p_primary_contact_id, params.p_source_contact_id]
        );
        return { data: res.rows[0].res, error: null };
      }
      if (fnName === 'fn_resolve_active_contact') {
        const res = await db.query(
          `SELECT row_to_json(c.*) AS res FROM public.fn_resolve_active_contact($1, $2, $3, $4) AS c`,
          [params.p_organization_id, params.p_normalized_phone, params.p_instagram_account_id, params.p_external_contact_id]
        );
        return { data: res.rows[0]?.res || null, error: null };
      }
      if (fnName === 'fn_resolve_or_create_active_contact_result') {
        const res = await db.query(
          `SELECT public.fn_resolve_or_create_active_contact_result($1, $2, $3, $4, $5, $6, $7) AS res`,
          [
            params.p_organization_id, params.p_full_name, params.p_phone, params.p_normalized_phone,
            params.p_instagram_account_id, params.p_external_contact_id, params.p_source_code
          ]
        );
        return { data: res.rows[0].res, error: null };
      }
      if (fnName === 'fn_resolve_or_create_active_contact') {
        const res = await db.query(
          `SELECT row_to_json(c.*) AS res FROM public.fn_resolve_or_create_active_contact($1, $2, $3, $4, $5, $6, $7) AS c`,
          [
            params.p_organization_id, params.p_full_name, params.p_phone, params.p_normalized_phone,
            params.p_instagram_account_id, params.p_external_contact_id, params.p_source_code
          ]
        );
        return { data: res.rows[0]?.res || null, error: null };
      }
      const res = await db.query(
        `SELECT public.${fnName}($1, $2, $3, $4, $5, $6, $7, $8) AS res`,
        [
          params.p_primary_contact_id, params.p_source_contact_id, params.p_actor_user_id,
          params.p_expected_primary_version, params.p_expected_source_version,
          params.p_idempotency_key, params.p_confirm, params.p_expected_preview_hash ?? null
        ]
      );
      return { data: res.rows[0].res, error: null };
    }
  };
}

describe('GAP-04.2: Intake Alias Integration, Idempotency Auth & Full Preview Hash (077)', () => {
  let db;
  let service;
  const adminUser = { id: 1, role: 'ADMIN', all_projects_access: true };

  beforeAll(async () => {
    db = new PGlite();
    await db.exec(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN CREATE ROLE anon NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN CREATE ROLE service_role NOLOGIN; END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

      CREATE TABLE public.users (
        id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL DEFAULT 'u@tozon.crm',
        role TEXT NOT NULL DEFAULT 'SALES_MANAGER', is_active INT NOT NULL DEFAULT 1,
        is_sales_rep BOOLEAN NOT NULL DEFAULT TRUE
      );
      CREATE TABLE public.projects (id BIGSERIAL PRIMARY KEY, name TEXT NOT NULL);
      CREATE TABLE public.leads (
        id BIGSERIAL PRIMARY KEY, full_name TEXT NOT NULL, phone TEXT, secondary_phone TEXT,
        source TEXT DEFAULT 'DIRECT', status TEXT NOT NULL DEFAULT 'NEW',
        responsible_user_id BIGINT REFERENCES public.users(id),
        interested_project_id BIGINT REFERENCES public.projects(id),
        notes TEXT, created_at TEXT NOT NULL DEFAULT NOW()::TEXT, updated_at TEXT NOT NULL DEFAULT NOW()::TEXT,
        archived_at TEXT
      );
      CREATE TABLE public.deals (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL REFERENCES public.leads(id),
        unit_id BIGINT NOT NULL DEFAULT 1, responsible_user_id BIGINT NOT NULL DEFAULT 1,
        contract_number TEXT, status TEXT NOT NULL DEFAULT 'DRAFT'
      );
      CREATE TABLE public.payments (
        id BIGSERIAL PRIMARY KEY, deal_id BIGINT NOT NULL REFERENCES public.deals(id),
        amount_minor BIGINT NOT NULL, status TEXT NOT NULL DEFAULT 'POSTED'
      );
      CREATE TABLE public.tasks (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT REFERENCES public.leads(id), deal_id BIGINT,
        assigned_user_id BIGINT, created_by BIGINT, type TEXT NOT NULL DEFAULT 'CALL',
        priority TEXT DEFAULT 'NORMAL', title TEXT NOT NULL, due_date TEXT, status TEXT NOT NULL DEFAULT 'OPEN'
      );
      CREATE TABLE public.lead_assignment_history (
        id BIGSERIAL PRIMARY KEY, lead_id BIGINT NOT NULL, from_user_id BIGINT, to_user_id BIGINT,
        assigned_by_user_id BIGINT, assignment_type VARCHAR(50) DEFAULT 'MANUAL', reason TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE TABLE public.lead_distribution_settings (
        id BIGSERIAL PRIMARY KEY, enabled BOOLEAN NOT NULL DEFAULT FALSE, algorithm VARCHAR(50) DEFAULT 'LEAST_LOADED',
        max_open_leads_per_rep INT DEFAULT 25
      );
    `);

    await db.exec(readFileSync('src/db/migrations/060_crm_sales_completion_foundation.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/066_user_project_access.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/067_instagram_send_idempotency.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/075_gap04_contact_merge.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/076_gap04_1_contact_merge_hardening.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/077_gap04_2_alias_and_preview_hash.sql', 'utf8'));
    await db.exec(readFileSync('src/db/migrations/078_gap04_3_mandatory_preview_and_safe_intake.sql', 'utf8'));

    await db.exec(`
      INSERT INTO public.users (id, name, role, all_projects_access) VALUES
        (1, 'Админ', 'ADMIN', TRUE),
        (2, 'Временный Админ', 'ADMIN', TRUE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon'), (20, 'Plaza');
    `);

    service = createContactsService({ dbProvider: () => createPgliteAdapter(db) });
  }, 40000);

  it('1. Intake resolves MERGED alias chain to ACTIVE contact without duplicate, keeping IG accounts & project leads separate', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, organization_id, full_name, phone, normalized_phone, instagram_account_id, external_contact_id) VALUES
        (10, 1, 'Contact A', '+992911000010', '992911000010', 'ig_acc_1', 'shared_ext_id'),
        (11, 1, 'Contact B', '+992911000011', '992911000011', NULL, NULL),
        (12, 1, 'Contact C', '+992911000012', '992911000012', NULL, NULL);
      INSERT INTO public.leads (id, full_name, interested_project_id, contact_id, status, stage, responsible_user_id) VALUES
        (100, 'Lead P10', 10, 10, 'WON', 'SIGNED', 1);
      INSERT INTO public.deals (id, lead_id, contract_number, status) VALUES (500, 100, 'D-500', 'SIGNED');
      INSERT INTO public.lead_assignment_history (lead_id, to_user_id, assigned_by_user_id) VALUES (100, 1, 1);
      INSERT INTO public.crm_instagram_send_operations (
        actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, external_message_id, lease_expires_at
      ) VALUES (1, 'ig_acc_1', 'shared_ext_id', 'ig_k_10', 'h10', 'Hi', 'CONFIRMED', 'ext_10', NOW() + INTERVAL '1 hour');
    `);

    // Merge C -> B, then B -> A
    const p11_12 = await service.previewMerge(adminUser, { primary_contact_id: 11, source_contact_id: 12 });
    await service.executeMerge(adminUser, {
      primary_contact_id: 11, source_contact_id: 12,
      expected_primary_version: 1, expected_source_version: 1,
      expected_preview_hash: p11_12.preview_hash,
      idempotency_key: 'm_11_12', confirm: true
    });
    const p10_11 = await service.previewMerge(adminUser, { primary_contact_id: 10, source_contact_id: 11 });
    await service.executeMerge(adminUser, {
      primary_contact_id: 10, source_contact_id: 11,
      expected_primary_version: 1, expected_source_version: 2,
      expected_preview_hash: p10_11.preview_hash,
      idempotency_key: 'm_10_11', confirm: true
    });

    // New intake with C's old phone -> resolves to A (10), zero new contact created
    const countBefore = (await db.query(`SELECT COUNT(*)::int AS c FROM public.contacts`)).rows[0].c;
    const resolvedByOldPhone = await service.resolveOrCreateActiveContact({
      organization_id: 1,
      full_name: 'Contact C Repeat',
      phone: '+992911000012',
      source_code: 'WEBHOOK'
    });
    expect(resolvedByOldPhone.id).toBe(10);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.contacts`)).rows[0].c).toBe(countBefore);

    // Same external_contact_id on DIFFERENT Instagram account (ig_acc_2) creates a separate contact, never confusing ig_acc_1!
    const otherIgAccountContact = await service.resolveOrCreateActiveContact({
      organization_id: 1,
      full_name: 'Other IG Account User',
      instagram_account_id: 'ig_acc_2',
      external_contact_id: 'shared_ext_id',
      source_code: 'INSTAGRAM'
    });
    expect(otherIgAccountContact.id).not.toBe(10);
    expect(otherIgAccountContact.instagram_account_id).toBe('ig_acc_2');

    // SIGNED deal, assignment history, and IG CONFIRMED op untouched
    expect((await db.query(`SELECT status FROM public.deals WHERE id = 500`)).rows[0].status).toBe('SIGNED');
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.lead_assignment_history WHERE lead_id = 100`)).rows[0].c).toBe(1);
    expect((await db.query(`SELECT status FROM public.crm_instagram_send_operations WHERE idempotency_key = 'ig_k_10'`)).rows[0].status).toBe('CONFIRMED');
  });

  it('2. Blocks idempotent replay when actor is deactivated or role downgraded (knowledge of idempotency_key grants zero access)', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (20, 'Auth A', '+992922000020', '992922000020'),
        (21, 'Auth B', '+992922000020', '992922000020');
    `);

    const tempAdmin = { id: 2, role: 'ADMIN', all_projects_access: true };
    const p20_21 = await service.previewMerge(tempAdmin, { primary_contact_id: 20, source_contact_id: 21 });
    const res = await service.executeMerge(tempAdmin, {
      primary_contact_id: 20, source_contact_id: 21,
      expected_primary_version: 1, expected_source_version: 1,
      expected_preview_hash: p20_21.preview_hash,
      idempotency_key: 'idem_auth_check_20_21', confirm: true
    });
    expect(res.status).toBe('MERGED');

    // Deactivate actor 2 in DB -> retry with SAME idempotency_key must fail 403 FORBIDDEN!
    await db.exec(`UPDATE public.users SET is_active = 0 WHERE id = 2;`);
    await expect(
      service.executeMerge(tempAdmin, {
        primary_contact_id: 20, source_contact_id: 21,
        expected_primary_version: 1, expected_source_version: 1,
        expected_preview_hash: p20_21.preview_hash,
        idempotency_key: 'idem_auth_check_20_21', confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 403, code: 'FORBIDDEN' });
  });

  it('3. Rejects merge with 409 STALE_PREVIEW when linked leads or project change after preview even if contact version is unchanged', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (30, 'Hash A', '+992933000030', '992933000030'),
        (31, 'Hash B', '+992933000030', '992933000030');
      INSERT INTO public.leads (id, full_name, interested_project_id, contact_id) VALUES
        (301, 'Hash Lead 1', 10, 31);
    `);

    const preview = await service.previewMerge(adminUser, { primary_contact_id: 30, source_contact_id: 31 });
    expect(preview.preview_hash).toBeTruthy();

    // Mutate lead's project AFTER preview without changing contacts.version!
    await db.exec(`UPDATE public.leads SET interested_project_id = 20 WHERE id = 301;`);

    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 30,
        source_contact_id: 31,
        expected_primary_version: preview.expected_primary_version,
        expected_source_version: preview.expected_source_version,
        expected_preview_hash: preview.preview_hash,
        idempotency_key: 'hash_stale_30_31',
        confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'STALE_PREVIEW' });

    // Source contact 31 remains ACTIVE
    expect((await db.query(`SELECT status FROM public.contacts WHERE id = 31`)).rows[0].status).toBe('ACTIVE');
  });
});
