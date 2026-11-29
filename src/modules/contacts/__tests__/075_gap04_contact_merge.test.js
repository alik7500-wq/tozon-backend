import { describe, it, expect, beforeAll } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
import { createContactsService } from '../contacts.service.js';

/**
 * Minimal Supabase-like query adapter over PGlite for ContactsService integration tests.
 */
function createPgliteAdapter(db) {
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
            const params = [];
            const whereParts = [];
            for (const f of state.filters) {
              if (f.op === 'IN') {
                if (!f.val || f.val.length === 0) {
                  return resolve({ data: [], error: null, count: 0 });
                }
                params.push(f.val);
                whereParts.push(`${f.col} = ANY($${params.length})`);
              } else {
                params.push(f.val);
                whereParts.push(`${f.col} ${f.op} $${params.length}`);
              }
            }
            if (state.orExpr) {
              const parts = state.orExpr.split(',').map((p) => {
                if (p.startsWith('id.eq.')) {
                  params.push(Number(p.slice(6)));
                  return `id = $${params.length}`;
                }
                const m = p.match(/^([a-z_]+)\.ilike\.(.+)$/);
                if (m) {
                  params.push(m[2]);
                  return `${m[1]} ILIKE $${params.length}`;
                }
                return 'TRUE';
              });
              whereParts.push(`(${parts.join(' OR ')})`);
            }

            const whereSql = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';
            const orderSql = state.orderCol ? `ORDER BY ${state.orderCol} ${state.orderAsc ? 'ASC' : 'DESC'}` : '';
            const limitSql = state.limitVal ? `LIMIT ${Number(state.limitVal)}` : '';

            if (state.headOnly && state.countMode) {
              const res = await db.query(`SELECT COUNT(*)::int AS c FROM public.${state.table} ${whereSql}`, params);
              return resolve({ data: null, count: res.rows[0].c, error: null });
            }

            const res = await db.query(`SELECT * FROM public.${state.table} ${whereSql} ${orderSql} ${limitSql}`, params);
            let rows = res.rows;

            if (state.table === 'leads' && state.cols.includes('projects!interested_project_id')) {
              for (const row of rows) {
                if (row.interested_project_id) {
                  const pRes = await db.query(`SELECT name FROM public.projects WHERE id = $1`, [row.interested_project_id]);
                  row.projects = pRes.rows[0] || null;
                } else {
                  row.projects = null;
                }
                if (state.cols.includes('deals(')) {
                  const dRes = await db.query(`SELECT id, status, contract_number FROM public.deals WHERE lead_id = $1`, [row.id]);
                  row.deals = dRes.rows;
                }
              }
            }

            if (state.singleMode === 'maybe') {
              return resolve({ data: rows[0] || null, error: null });
            }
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

describe('GAP-04: Contact Duplicate Search, Preview & Atomic Merge (075)', () => {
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
        (2, 'Менеджер А', 'SALES_MANAGER', FALSE),
        (3, 'Директор Проект 1', 'DIRECTOR', FALSE);
      INSERT INTO public.projects (id, name) VALUES (10, 'Somon Residence'), (20, 'Tozon Plaza');
      INSERT INTO public.user_project_access (user_id, project_id, can_view) VALUES (3, 10, TRUE);
    `);

    const adapter = createPgliteAdapter(db);
    service = createContactsService({ dbProvider: () => adapter });
  }, 40000);

  it('1. Same name for different people is hint-only (no auto-merge) and contacts stay separate', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (101, 'Алишер Каримов', '+992900000001', '992900000001'),
        (102, 'Алишер Каримов', '+992900000002', '992900000002');
    `);

    const dups = await service.findDuplicates(adminUser, 101);
    expect(dups.candidates).toHaveLength(1);
    expect(dups.candidates[0].contact.id).toBe(102);
    expect(dups.candidates[0].reasons).toEqual(['SIMILAR_NAME']);
    expect(dups.candidates[0].hint_only).toBe(true);
    expect(dups.candidates[0].confidence).toBe('LOW');

    // Both remain ACTIVE
    const active = (await db.query(`SELECT id, status FROM public.contacts WHERE id IN (101, 102) ORDER BY id`)).rows;
    expect(active).toEqual([
      { id: 101, status: 'ACTIVE' },
      { id: 102, status: 'ACTIVE' }
    ]);
  });

  it('2. Merges phone-less IG contact into phone contact across different projects, preserving SIGNED deal & IG ops', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (201, 'Рустам Сафаров', '+992927770011', '992927770011');
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone, instagram_account_id, external_contact_id) VALUES
        (202, 'Rustam IG', NULL, NULL, 'ig_acc_1', 'ig_user_777');

      INSERT INTO public.leads (id, full_name, phone, status, stage, responsible_user_id, interested_project_id, contact_id) VALUES
        (1001, 'Рустам Сафаров', '+992927770011', 'WON', 'SIGNED', 2, 10, 201),
        (1002, 'Rustam IG', NULL, 'IN_PROGRESS', 'QUALIFIED', 2, 20, 202);

      INSERT INTO public.deals (id, lead_id, contract_number, status) VALUES (501, 1001, 'D-501', 'SIGNED');
      INSERT INTO public.payments (id, deal_id, amount_minor, status) VALUES (601, 501, 500000, 'POSTED');
      INSERT INTO public.lead_assignment_history (lead_id, to_user_id, assigned_by_user_id) VALUES (1002, 2, 1);
      INSERT INTO public.lead_communications (lead_id, contact_id, channel, direction, event_type) VALUES
        (1002, 202, 'INSTAGRAM', 'INBOUND', 'MESSAGE_RECEIVED');
      INSERT INTO public.crm_instagram_send_operations (
        actor_user_id, account_id, contact_id, idempotency_key, request_hash, normalized_text, status, external_message_id, lease_expires_at
      ) VALUES (1, 'ig_acc_1', 'ig_user_777', 'ig_k_501', 'h1', 'Здравствуйте', 'UNKNOWN', 'ext_501', NOW() + INTERVAL '1 hour');
    `);

    const preview = await service.previewMerge(adminUser, { primary_contact_id: 201, source_contact_id: 202 });
    expect(preview.linked_leads).toHaveLength(2);
    expect(preview.linked_leads.find((l) => l.id === 1001).has_signed_deal).toBe(true);
    expect(preview.linked_leads.find((l) => l.id === 1002).project_id).toBe(20);

    // Requires explicit confirm=true
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 201,
        source_contact_id: 202,
        expected_primary_version: preview.expected_primary_version,
        expected_source_version: preview.expected_source_version,
        idempotency_key: 'merge_201_202_1',
        confirm: false
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    const res = await service.executeMerge(adminUser, {
      primary_contact_id: 201,
      source_contact_id: 202,
      expected_primary_version: preview.expected_primary_version,
      expected_source_version: preview.expected_source_version,
      expected_preview_hash: preview.preview_hash,
      idempotency_key: 'merge_201_202_1',
      confirm: true
    });

    expect(res.status).toBe('MERGED');
    expect(res.moved_leads_count).toBe(1);
    expect(res.moved_communications_count).toBe(1);

    // Primary gained IG identity; source kept as MERGED alias
    const primary = (await db.query(`SELECT status, phone, instagram_account_id, external_contact_id, version FROM public.contacts WHERE id = 201`)).rows[0];
    expect(primary).toMatchObject({
      status: 'ACTIVE',
      phone: '+992927770011',
      instagram_account_id: 'ig_acc_1',
      external_contact_id: 'ig_user_777',
      version: 2
    });
    const source = (await db.query(`SELECT status, merged_into_contact_id FROM public.contacts WHERE id = 202`)).rows[0];
    expect(source).toEqual({ status: 'MERGED', merged_into_contact_id: 201 });

    // Both leads preserved with separate projects/stages/owners, SIGNED deal & payment untouched, IG UNKNOWN preserved, 0 outbox events
    const leads = (await db.query(`SELECT id, contact_id, interested_project_id, stage, status, responsible_user_id FROM public.leads WHERE id IN (1001, 1002) ORDER BY id`)).rows;
    expect(leads).toEqual([
      { id: 1001, contact_id: 201, interested_project_id: 10, stage: 'SIGNED', status: 'WON', responsible_user_id: 2 },
      { id: 1002, contact_id: 201, interested_project_id: 20, stage: 'QUALIFIED', status: 'IN_PROGRESS', responsible_user_id: 2 }
    ]);
    expect((await db.query(`SELECT status FROM public.deals WHERE id = 501`)).rows[0].status).toBe('SIGNED');
    expect((await db.query(`SELECT status FROM public.crm_instagram_send_operations WHERE idempotency_key = 'ig_k_501'`)).rows[0].status).toBe('UNKNOWN');
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.crm_event_outbox`)).rows[0].c).toBe(0);

    // Idempotent retry returns ALREADY_MERGED without duplicate mutation
    const replay = await service.executeMerge(adminUser, {
      primary_contact_id: 201,
      source_contact_id: 202,
      expected_primary_version: preview.expected_primary_version,
      expected_source_version: preview.expected_source_version,
      expected_preview_hash: preview.preview_hash,
      idempotency_key: 'merge_201_202_1',
      confirm: true
    });
    expect(replay.status).toBe('ALREADY_MERGED');
    expect(replay.idempotent_replay).toBe(true);
  });

  it('3. Preserves conflicting Instagram identities without overwriting primary', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, instagram_account_id, external_contact_id) VALUES
        (301, 'IG Primary', 'ig_acc_1', 'ig_ext_A'),
        (302, 'IG Source', 'ig_acc_1', 'ig_ext_B');
    `);

    const preview = await service.previewMerge(adminUser, { primary_contact_id: 301, source_contact_id: 302 });
    expect(preview.conflicting_fields.some((f) => f.field === 'instagram_identity')).toBe(true);

    const res = await service.executeMerge(adminUser, {
      primary_contact_id: 301,
      source_contact_id: 302,
      expected_primary_version: 1,
      expected_source_version: 1,
      expected_preview_hash: preview.preview_hash,
      idempotency_key: 'merge_301_302_ig',
      confirm: true
    });
    expect(res.merged_fields.instagram_conflict_preserved).toBe(true);
    expect((await db.query(`SELECT external_contact_id FROM public.contacts WHERE id = 301`)).rows[0].external_contact_id).toBe('ig_ext_A');
    expect((await db.query(`SELECT external_contact_id, status FROM public.contacts WHERE id = 302`)).rows[0]).toEqual({
      external_contact_id: 'ig_ext_B',
      status: 'MERGED'
    });
  });

  it('4. Concurrent opposite-direction merges & stale preview return clean conflicts without deadlock', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (401, 'Конкурент 1', '+992900004001', '992900004001'),
        (402, 'Конкурент 2', '+992900004001', '992900004001'),
        (403, 'Устаревший', '+992900004003', '992900004003');
    `);

    const p401_402 = await service.previewMerge(adminUser, { primary_contact_id: 401, source_contact_id: 402 });
    const p402_401 = await service.previewMerge(adminUser, { primary_contact_id: 402, source_contact_id: 401 });
    const [rA, rB] = await Promise.allSettled([
      service.executeMerge(adminUser, {
        primary_contact_id: 401,
        source_contact_id: 402,
        expected_primary_version: 1,
        expected_source_version: 1,
        expected_preview_hash: p401_402.preview_hash,
        idempotency_key: 'conc_401_402',
        confirm: true
      }),
      service.executeMerge(adminUser, {
        primary_contact_id: 402,
        source_contact_id: 401,
        expected_primary_version: 1,
        expected_source_version: 1,
        expected_preview_hash: p402_401.preview_hash,
        idempotency_key: 'conc_402_401',
        confirm: true
      })
    ]);

    const fulfilled = [rA, rB].filter((r) => r.status === 'fulfilled');
    const rejected = [rA, rB].filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect(rejected[0].reason.statusCode).toBe(409);

    // Stale preview check
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 403,
        source_contact_id: 401,
        expected_primary_version: 1,
        expected_source_version: 1, // 401 is already version 2 / or MERGED
        expected_preview_hash: 'stale_hash',
        idempotency_key: 'stale_403',
        confirm: true
      })
    ).rejects.toMatchObject({ statusCode: 409 });
  });

  it('5. Enforces RBAC (SALES_MANAGER forbidden), project scope isolation, and locked anon/authenticated RPC', async () => {
    const salesUser = { id: 2, role: 'SALES_MANAGER', all_projects_access: false, allowed_project_ids: [10] };
    await expect(service.listContacts(salesUser, {})).rejects.toMatchObject({ statusCode: 403 });
    await expect(service.findDuplicates(salesUser, 201)).rejects.toMatchObject({ statusCode: 403 });

    // Restricted DIRECTOR (only project 10) cannot preview/merge contact 201 because it now also has lead 1002 in project 20
    const scopedDirector = { id: 3, role: 'DIRECTOR', all_projects_access: false, allowed_project_ids: [10] };
    await expect(
      service.previewMerge(scopedDirector, { primary_contact_id: 201, source_contact_id: 101 })
    ).rejects.toMatchObject({ statusCode: 403 });

    const anonPriv = (await db.query(
      `SELECT has_function_privilege('anon', 'public.fn_merge_contacts_atomic(bigint,bigint,bigint,integer,integer,text,boolean,text)', 'EXECUTE') AS p`
    )).rows[0].p;
    const authPriv = (await db.query(
      `SELECT has_function_privilege('authenticated', 'public.fn_merge_contacts_atomic(bigint,bigint,bigint,integer,integer,text,boolean,text)', 'EXECUTE') AS p`
    )).rows[0].p;
    expect(anonPriv).toBe(false);
    expect(authPriv).toBe(false);
  });

  it('6. Mid-operation DB failure rolls back entire merge transaction atomically', async () => {
    await db.exec(`
      INSERT INTO public.contacts (id, full_name, phone, normalized_phone) VALUES
        (501, 'Rollback Primary', '+992900005001', '992900005001'),
        (502, 'Rollback Source', '+992900005001', '992900005001');
      INSERT INTO public.leads (id, full_name, contact_id) VALUES (5001, 'Rollback Lead', 502);
      INSERT INTO public.lead_communications (id, lead_id, contact_id, channel, direction, event_type) VALUES
        (5101, 5001, 502, 'PHONE', 'INBOUND', 'CALL_ATTEMPT');

      CREATE OR REPLACE FUNCTION public.fn_fail_mid_merge() RETURNS TRIGGER LANGUAGE plpgsql AS $$
      BEGIN
        IF NEW.id = 5101 AND NEW.contact_id = 501 THEN
          RAISE EXCEPTION 'SIMULATED_MID_MERGE_FAILURE';
        END IF;
        RETURN NEW;
      END;
      $$;
      CREATE TRIGGER trg_fail_mid_merge
        BEFORE UPDATE ON public.lead_communications
        FOR EACH ROW EXECUTE FUNCTION public.fn_fail_mid_merge();
    `);

    const p501_502 = await service.previewMerge(adminUser, { primary_contact_id: 501, source_contact_id: 502 });
    await expect(
      service.executeMerge(adminUser, {
        primary_contact_id: 501,
        source_contact_id: 502,
        expected_primary_version: 1,
        expected_source_version: 1,
        expected_preview_hash: p501_502.preview_hash,
        idempotency_key: 'rollback_501_502',
        confirm: true
      })
    ).rejects.toThrow(/SIMULATED_MID_MERGE_FAILURE/);

    // Verify complete rollback: 502 still ACTIVE, lead 5001 still on 502, no audit row for rollback_501_502
    expect((await db.query(`SELECT status, version FROM public.contacts WHERE id = 502`)).rows[0]).toEqual({ status: 'ACTIVE', version: 1 });
    expect((await db.query(`SELECT contact_id FROM public.leads WHERE id = 5001`)).rows[0].contact_id).toBe(502);
    expect((await db.query(`SELECT COUNT(*)::int AS c FROM public.contact_merge_audit WHERE idempotency_key = 'rollback_501_502'`)).rows[0].c).toBe(0);

    await db.exec(`DROP TRIGGER IF EXISTS trg_fail_mid_merge ON public.lead_communications;`);
  });
});
