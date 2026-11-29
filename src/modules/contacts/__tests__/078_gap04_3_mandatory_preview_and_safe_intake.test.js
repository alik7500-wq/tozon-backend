import { describe, it, expect, beforeAll, vi } from 'vitest';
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

describe('GAP-04.3: Mandatory Preview Hash, Safe Intake Linking & AMBIGUOUS Phone Guard (078)', () => {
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
      INSERT INTO public.users (id, name, role, all_projects_access) VALUES (1, 'Админ', 'ADMIN', TRUE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon');
    `);

    service = createContactsService({ dbProvider: () => createPgliteAdapter(db) });
  }, 40000);

  it('1. Rejects merge without expected_preview_hash or with empty hash (API & SQL) and rejects changed hash on replay', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (10, 'Hash Req A', '+992900000010', '992900000010'),
        (11, 'Hash Req B', '+992900000010', '992900000010');
    `);

    // API rejects missing or whitespace-only expected_preview_hash
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 10, source_contact_id: 11,
        expected_primary_version: 1, expected_source_version: 1,
        idempotency_key: 'no_hash_1', confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'PREVIEW_HASH_REQUIRED' });

    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 10, source_contact_id: 11,
        expected_primary_version: 1, expected_source_version: 1,
        expected_preview_hash: '   ', idempotency_key: 'no_hash_2', confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 400, code: 'PREVIEW_HASH_REQUIRED' });

    // SQL directly also rejects NULL/empty expected_preview_hash
    const sqlRes = (await db.query(
      `SELECT public.fn_merge_contacts_atomic(10, 11, 1, 1, 1, 'sql_no_hash', TRUE, NULL) AS res`
    )).rows[0].res;
    expect(sqlRes.success).toBe(false);
    expect(sqlRes.error_code).toBe('PREVIEW_HASH_REQUIRED');

    // Valid merge with real preview_hash
    const preview = await service.previewMerge(adminUser, { primary_contact_id: 10, source_contact_id: 11 });
    const merged = await service.executeMerge(adminUser, {
      primary_contact_id: 10, source_contact_id: 11,
      expected_primary_version: preview.expected_primary_version,
      expected_source_version: preview.expected_source_version,
      expected_preview_hash: preview.preview_hash,
      idempotency_key: 'hash_strict_10_11', confirm: true
    });
    expect(merged.status).toBe('MERGED');

    // Replay with SAME idempotency_key, SAME pair & versions, but DIFFERENT expected_preview_hash -> 409 IDEMPOTENCY_CONFLICT!
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 10, source_contact_id: 11,
        expected_primary_version: preview.expected_primary_version,
        expected_source_version: preview.expected_source_version,
        expected_preview_hash: 'deadbeef000000000000000000000000',
        idempotency_key: 'hash_strict_10_11', confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('2. Concurrent calls for same phone serialize without duplicate contacts, and AMBIGUOUS phone never picks arbitrarily', async () => {
    const [c1, c2] = await Promise.all([
      service.resolveOrCreateActiveContactResult({
        organization_id: 1, full_name: 'Concurrent A', phone: '+992911223344', source_code: 'WEBHOOK'
      }),
      service.resolveOrCreateActiveContactResult({
        organization_id: 1, full_name: 'Concurrent B', phone: '+992911223344', source_code: 'WEBHOOK'
      })
    ]);
    expect(c1.contact.id).toBe(c2.contact.id);
    const createdRows = (await db.query(
      `SELECT id FROM public.contacts WHERE organization_id = 1 AND normalized_phone = '992911223344' AND status = 'ACTIVE'`
    )).rows;
    expect(createdRows).toHaveLength(1);

    // Different organization (org 2) with SAME normalized_phone gets its own isolated contact
    const org2 = await service.resolveOrCreateActiveContactResult({
      organization_id: 2, full_name: 'Org 2 Client', phone: '+992911223344', source_code: 'WEBHOOK'
    });
    expect(org2.contact.id).not.toBe(c1.contact.id);
    expect(Number(org2.contact.organization_id)).toBe(2);

    // Insert second ACTIVE contact with same phone in org 1 -> AMBIGUOUS!
    await db.exec(`
      INSERT INTO public.contacts (id, organization_id, full_name, phone, normalized_phone, status) VALUES
        (901, 1, 'Same Phone Person 1', '+992955555555', '992955555555', 'ACTIVE'),
        (902, 1, 'Same Phone Person 2', '+992955555555', '992955555555', 'ACTIVE');
    `);

    const ambigRes = await service.resolveOrCreateActiveContactResult({
      organization_id: 1, full_name: 'Incoming', phone: '+992955555555'
    });
    expect(ambigRes.status).toBe('AMBIGUOUS');
    expect(ambigRes.candidate_ids).toEqual([901, 902]);
    expect(ambigRes.contact).toBeNull();

    await expect(
      service.resolveOrCreateActiveContact({ organization_id: 1, full_name: 'Incoming', phone: '+992955555555' })
    ).rejects.toMatchObject({ statusCode: 409, code: 'CONTACT_AMBIGUOUS' });
  });
});
