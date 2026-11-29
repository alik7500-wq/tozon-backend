import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createContactsService } from '../contacts.service.js';

function createPgliteAdapter(db, { failLeadsRead = false } = {}) {
  return {
    from(table) {
      const state = {
        table,
        cols: '*',
        filters: [],
        orExpr: null,
        orderCol: null,
        orderAsc: true,
        limitVal: null,
        singleMode: null,
        countMode: false,
        headOnly: false
      };

      const builder = {
        select(cols = '*', opts = {}) {
          state.cols = cols;
          if (opts.count) state.countMode = true;
          if (opts.head) state.headOnly = true;
          return builder;
        },
        eq(col, val) {
          state.filters.push({ op: '=', col, val });
          return builder;
        },
        neq(col, val) {
          state.filters.push({ op: '<>', col, val });
          return builder;
        },
        in(col, vals) {
          state.filters.push({ op: 'IN', col, val: vals });
          return builder;
        },
        or(expr) {
          state.orExpr = expr;
          return builder;
        },
        order(col, { ascending = true } = {}) {
          state.orderCol = col;
          state.orderAsc = ascending;
          return builder;
        },
        limit(n) {
          state.limitVal = n;
          return builder;
        },
        maybeSingle() {
          state.singleMode = 'maybe';
          return builder;
        },
        async then(resolve) {
          try {
            if (failLeadsRead && state.table === 'leads') {
              return resolve({ data: null, error: new Error('SIMULATED_LEADS_READ_FAILURE') });
            }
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
          [
            params.p_organization_id,
            params.p_normalized_phone,
            params.p_instagram_account_id,
            params.p_external_contact_id
          ]
        );
        return { data: res.rows[0]?.res || null, error: null };
      }
      const res = await db.query(
        `SELECT public.${fnName}($1, $2, $3, $4, $5, $6, $7, $8) AS res`,
        [
          params.p_primary_contact_id,
          params.p_source_contact_id,
          params.p_actor_user_id,
          params.p_expected_primary_version,
          params.p_expected_source_version,
          params.p_idempotency_key,
          params.p_confirm,
          params.p_expected_preview_hash ?? null
        ]
      );
      return { data: res.rows[0].res, error: null };
    }
  };
}

describe('GAP-04.1: Scope Fail-Closed, Concurrent Idempotency & Alias Chain Resolution (076)', () => {
  let db;
  let service;
  const adminUser = { id: 1, role: 'ADMIN', all_projects_access: true };
  const scopedDirector = { id: 3, role: 'DIRECTOR', all_projects_access: false, allowed_project_ids: [10] };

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
        (3, 'Директор Проект 10', 'DIRECTOR', FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon'), (20, 'Plaza');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (3, 10, TRUE);
    `);

    service = createContactsService({ dbProvider: () => createPgliteAdapter(db) });
  }, 40000);

  it('1. Fail-closed on leads read error & hides unlinked contacts from restricted users', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (10, 'Unlinked Contact', '+992900000010', '992900000010'),
        (11, 'Project 10 Contact', '+992900000011', '992900000011'),
        (12, 'Project 10 Dup', '+992900000011', '992900000011');
      INSERT INTO public.leads (id, full_name, interested_project_id, contact_id) VALUES
        (101, 'Lead P10 A', 10, 11),
        (102, 'Lead P10 B', 10, 12);
    `);

    // Failing leads read must throw 500 instead of returning contacts as unlinked
    const failingService = createContactsService({
      dbProvider: () => createPgliteAdapter(db, { failLeadsRead: true })
    });
    await expect(failingService.listContacts(scopedDirector, {})).rejects.toMatchObject({ statusCode: 500 });
    await expect(failingService.findDuplicates(scopedDirector, 11)).rejects.toMatchObject({ statusCode: 500 });

    // Restricted director sees project-10 contacts (11, 12), NOT unlinked contact (10)
    const visible = await service.listContacts(scopedDirector, {});
    expect(visible.map((c) => c.id)).not.toContain(10);
    expect(visible.map((c) => c.id)).toContain(11);

    // Restricted director cannot preview unlinked contact (10)
    await expect(
      service.previewMerge(scopedDirector, { primary_contact_id: 11, source_contact_id: 10 })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('2. Rejects cross-organization merge and in-TX revoked access without partial changes', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, organization_id, full_name, phone, normalized_phone) VALUES
        (20, 1, 'Org 1', '+992900000020', '992900000020'),
        (21, 2, 'Org 2', '+992900000020', '992900000020');
    `);

    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 20,
        source_contact_id: 21,
        expected_primary_version: 1,
        expected_source_version: 1,
        expected_preview_hash: 'org_mismatch_hash',
        idempotency_key: 'org_mismatch_20_21',
        confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'ORGANIZATION_MISMATCH' });

    // Revoke director's project 10 access in DB right before merge (while JS user object still has allowed_project_ids: [10])
    await db.exec(`DELETE FROM public.user_project_access WHERE user_id = 3 AND project_id = 10;`);
    await expect(
      service.executeMerge(scopedDirector, {
        primary_contact_id: 11,
        source_contact_id: 12,
        expected_primary_version: 1,
        expected_source_version: 1,
        expected_preview_hash: 'revoked_hash',
        idempotency_key: 'revoked_3_11_12',
        confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    // Zero partial changes
    expect((await db.query(`SELECT status FROM public.contacts WHERE id = 12`)).rows[0].status).toBe('ACTIVE');
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.contact_merge_audit WHERE idempotency_key = 'revoked_3_11_12'`)).rows[0].c).toBe(0);

    // Restore access for subsequent checks
    await db.exec(`INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (3, 10, TRUE);`);
  });

  it('3. Concurrent identical idempotency_key produces 1 effect & replay (no 23505/500); same key for different pair returns 409', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (30, 'Idem A', '+992900000030', '992900000030'),
        (31, 'Idem B', '+992900000030', '992900000030'),
        (32, 'Idem C', '+992900000032', '992900000032');
    `);

    const p30_31 = await service.previewMerge(adminUser, { primary_contact_id: 30, source_contact_id: 31 });
    const payload = {
      primary_contact_id: 30,
      source_contact_id: 31,
      expected_primary_version: 1,
      expected_source_version: 1,
      expected_preview_hash: p30_31.preview_hash,
      idempotency_key: 'idem_concurrent_30_31',
      confirm: true
    };

    const [r1, r2] = await Promise.all([
      service.executeMerge(adminUser, payload),
      service.executeMerge(adminUser, payload)
    ]);

    expect([r1.status, r2.status].sort()).toEqual(['ALREADY_MERGED', 'MERGED']);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.contact_merge_audit WHERE idempotency_key = 'idem_concurrent_30_31'`)).rows[0].c).toBe(1);

    // Same idempotency key for a different pair -> 409 IDEMPOTENCY_CONFLICT
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 30,
        source_contact_id: 32,
        expected_primary_version: 2,
        expected_source_version: 1,
        expected_preview_hash: 'diff_pair_hash',
        idempotency_key: 'idem_concurrent_30_31',
        confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 409, code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('4. Resolves MERGED alias chain (C -> B -> A) by old phone and account-scoped IG without duplicating or touching IG send ops', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, organization_id, full_name, phone, normalized_phone, instagram_account_id, external_contact_id) VALUES
        (40, 1, 'Contact A', '+992911111140', '992911111140', 'ig_acc_1', 'ig_ext_40'),
        (41, 1, 'Contact B', '+992911111141', '992911111141', 'ig_acc_1', 'ig_ext_41'),
        (42, 1, 'Contact C', '+992911111142', '992911111142', 'ig_acc_1', 'ig_ext_42');
      INSERT INTO public.crm_instagram_send_operations (
        actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, external_message_id, lease_expires_at
      ) VALUES (1, 'ig_acc_1', 'ig_ext_42', 'ig_chain_k1', 'h42', 'Test', 'UNKNOWN', 'ext_42', NOW() + INTERVAL '1 hour');
    `);

    // Merge C (42) into B (41), then B (41) into A (40)
    const p41_42 = await service.previewMerge(adminUser, { primary_contact_id: 41, source_contact_id: 42 });
    await service.executeMerge(adminUser, {
      primary_contact_id: 41,
      source_contact_id: 42,
      expected_primary_version: 1,
      expected_source_version: 1,
      expected_preview_hash: p41_42.preview_hash,
      idempotency_key: 'chain_41_42',
      confirm: true
    });
    const p40_41 = await service.previewMerge(adminUser, { primary_contact_id: 40, source_contact_id: 41 });
    await service.executeMerge(adminUser, {
      primary_contact_id: 40,
      source_contact_id: 41,
      expected_primary_version: 1,
      expected_source_version: 2,
      expected_preview_hash: p40_41.preview_hash,
      idempotency_key: 'chain_40_41',
      confirm: true
    });

    // Resolve by C's old phone -> returns A (40)
    const byPhone = await service.resolveActiveContact({ organization_id: 1, normalized_phone: '992911111142' });
    expect(byPhone?.id).toBe(40);
    expect(byPhone?.status).toBe('ACTIVE');

    // Resolve by C's old Instagram identity on ig_acc_1 -> returns A (40)
    const byIg = await service.resolveActiveContact({
      organization_id: 1,
      instagram_account_id: 'ig_acc_1',
      external_contact_id: 'ig_ext_42'
    });
    expect(byIg?.id).toBe(40);

    // Different Instagram account ig_acc_2 must NOT resolve to ig_acc_1's contact!
    const wrongAcc = await service.resolveActiveContact({
      organization_id: 1,
      instagram_account_id: 'ig_acc_2',
      external_contact_id: 'ig_ext_42'
    });
    expect(wrongAcc).toBeNull();

    // IG UNKNOWN operation untouched & fn_resolve_active_contact locked for anon/authenticated
    expect((await db.query(`SELECT status FROM public.crm_instagram_send_operations WHERE idempotency_key = 'ig_chain_k1'`)).rows[0].status).toBe('UNKNOWN');
    expect((await db.query(`SELECT has_function_privilege('anon', 'public.fn_resolve_active_contact(bigint,text,text,text)', 'EXECUTE') AS p`)).rows[0].p).toBe(false);
    expect((await db.query(`SELECT has_function_privilege('authenticated', 'public.fn_resolve_active_contact(bigint,text,text,text)', 'EXECUTE') AS p`)).rows[0].p).toBe(false);
  });
});
