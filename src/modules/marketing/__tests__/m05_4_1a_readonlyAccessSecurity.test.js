import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  ALLOWED_READONLY_QUERIES,
  ProductionFinancialReadOnlyAdapter,
  validateProductionReadOnlyDbUrl,
} from '../analytics/productionFinancialReadOnly.adapter.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const UP_092_SQL = readFileSync(resolve(MIGRATIONS_DIR, '092_marketing_readonly_analytics_layer.sql'), 'utf8');
const VERIFY_092_SQL = readFileSync(resolve(MIGRATIONS_DIR, '092_marketing_readonly_analytics_layer.verify.sql'), 'utf8');
const DOWN_092_SQL = readFileSync(resolve(MIGRATIONS_DIR, '092_marketing_readonly_analytics_layer.down.sql'), 'utf8');

async function seedMinimalConfirmedCrmSchema(pg) {
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;

    CREATE TABLE public.users (
      id BIGSERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      password_hash TEXT NOT NULL
    );
    INSERT INTO public.users (username, password_hash) VALUES ('admin', '$2b$10$secret_hash_value');

    CREATE TABLE public.buyers (
      id BIGSERIAL PRIMARY KEY,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      passport TEXT NOT NULL
    );
    INSERT INTO public.buyers (full_name, phone, passport) VALUES ('Тест Покупатель', '+992927000001', 'A1234567');

    CREATE TABLE public.projects (
      id BIGINT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      archived_at TIMESTAMPTZ
    );
    INSERT INTO public.projects (id, name, code, currency, archived_at) VALUES
      (3, 'TOZON PLAZA', 'TOZON_PLAZA', 'USD', NULL),
      (99, 'UNAUTHORIZED ЖК', 'UNAUTH_JK', 'USD', NULL),
      (777, 'POPUTKI.ONLINE', 'POPUTKI', 'TJS', NULL);

    CREATE TABLE public.buildings (
      id BIGINT PRIMARY KEY,
      project_id BIGINT NOT NULL REFERENCES public.projects(id),
      code TEXT NOT NULL
    );
    INSERT INTO public.buildings (id, project_id, code) VALUES
      (10, 3, 'A'),
      (11, 3, 'V'),
      (990, 99, 'A'),
      (7770, 777, 'A');

    CREATE TABLE public.sections (
      id BIGINT PRIMARY KEY,
      building_id BIGINT NOT NULL REFERENCES public.buildings(id),
      code TEXT NOT NULL
    );
    INSERT INTO public.sections (id, building_id, code) VALUES
      (1000, 10, 'S1'),
      (1100, 11, 'S1'),
      (9900, 990, 'S1'),
      (77700, 7770, 'S1');

    CREATE TABLE public.floors (
      id BIGINT PRIMARY KEY,
      section_id BIGINT NOT NULL REFERENCES public.sections(id),
      floor_number INT NOT NULL DEFAULT 1
    );
    INSERT INTO public.floors (id, section_id, floor_number) VALUES
      (10000, 1000, 1),
      (11000, 1100, 2),
      (99000, 9900, 1),
      (777000, 77700, 1);

    CREATE TABLE public.units (
      id BIGINT PRIMARY KEY,
      floor_id BIGINT NOT NULL REFERENCES public.floors(id),
      unit_number TEXT NOT NULL,
      area_m2_x100 INT NOT NULL DEFAULT 6500
    );
    INSERT INTO public.units (id, floor_id, unit_number, area_m2_x100) VALUES
      (100, 10000, 'A-101', 6500),
      (101, 11000, 'V-201', 8400),
      (9900, 99000, 'U-1', 5000),
      (77700, 777000, 'P-1', 4000);

    CREATE TABLE public.deals (
      id BIGINT PRIMARY KEY,
      unit_id BIGINT NOT NULL REFERENCES public.units(id),
      status TEXT NOT NULL,
      payment_type TEXT NOT NULL DEFAULT 'INSTALLMENT',
      currency TEXT NOT NULL DEFAULT 'USD',
      base_price_minor BIGINT NOT NULL DEFAULT 0,
      discount_minor BIGINT NOT NULL DEFAULT 0,
      final_price_minor BIGINT NOT NULL DEFAULT 0,
      down_payment_minor BIGINT NOT NULL DEFAULT 0,
      barter_amount_minor BIGINT NOT NULL DEFAULT 0,
      refund_amount_minor BIGINT NOT NULL DEFAULT 0,
      retained_amount_minor BIGINT NOT NULL DEFAULT 0,
      sales_source TEXT,
      cancelled_at TIMESTAMPTZ
    );
    INSERT INTO public.deals (id, unit_id, status, payment_type, currency, base_price_minor, discount_minor, final_price_minor, down_payment_minor, barter_amount_minor, sales_source) VALUES
      (1, 100, 'CONTRACTED', 'INSTALLMENT', 'USD', 6000000, 200000, 5800000, 1000000, 0, 'FACEBOOK_LEAD_ADS'),
      (2, 101, 'CONTRACTED', 'INSTALLMENT', 'USD', 8000000, 0, 8000000, 0, 3000000, 'DIRECT'),
      (3, 100, 'CANCELLED', 'FULL_PAYMENT', 'USD', 5000000, 0, 5000000, 0, 0, 'FACEBOOK_LEAD_ADS'),
      (99, 9900, 'CONTRACTED', 'FULL_PAYMENT', 'USD', 9000000, 0, 9000000, 9000000, 0, 'FACEBOOK_LEAD_ADS'),
      (777, 77700, 'CONTRACTED', 'FULL_PAYMENT', 'TJS', 1000000, 0, 1000000, 1000000, 0, 'DIRECT');

    CREATE TABLE public.deal_payment_schedules (
      id BIGINT PRIMARY KEY,
      deal_id BIGINT NOT NULL REFERENCES public.deals(id),
      due_date DATE NOT NULL,
      amount_minor BIGINT NOT NULL,
      paid_amount_minor BIGINT NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'PENDING'
    );
    INSERT INTO public.deal_payment_schedules (id, deal_id, due_date, amount_minor, paid_amount_minor, status) VALUES
      (1, 1, '2026-01-15', 200000, 50000, 'OVERDUE'),
      (2, 1, '2027-06-15', 4600000, 0, 'PENDING'),
      (99, 99, '2026-01-15', 9000000, 0, 'OVERDUE');

    CREATE TABLE public.payments (
      id BIGINT PRIMARY KEY,
      deal_id BIGINT NOT NULL REFERENCES public.deals(id),
      amount_minor BIGINT NOT NULL,
      payment_date DATE NOT NULL,
      method TEXT NOT NULL DEFAULT 'CASH',
      status VARCHAR(32) NOT NULL DEFAULT 'ACTIVE',
      voided_at TIMESTAMPTZ,
      transfer_id UUID,
      conversion_id UUID,
      operation_type VARCHAR(32) DEFAULT 'STANDARD',
      exchange_rate NUMERIC(12,6),
      cash_desk_id UUID
    );
    INSERT INTO public.payments (id, deal_id, amount_minor, payment_date, method, status, transfer_id, operation_type, exchange_rate) VALUES
      (1, 1, 1000000, '2026-11-10', 'CASH', 'ACTIVE', NULL, 'STANDARD', 10.700000),
      (2, 1, 500000, '2026-11-11', 'CASH', 'VOIDED', NULL, 'STANDARD', 10.700000),
      (3, 1, 900000, '2026-11-12', 'BANK_TRANSFER', 'ACTIVE', '11111111-1111-1111-1111-111111111111', 'INTERNAL_CASH_TRANSFER', 10.700000),
      (4, 2, 1500000, '2026-11-15', 'BANK_TRANSFER', 'ACTIVE', NULL, 'STANDARD', 10.750000),
      (99, 99, 9000000, '2026-11-15', 'CASH', 'ACTIVE', NULL, 'STANDARD', 10.700000);

    -- Add a SECURITY DEFINER function in public to confirm tozon_marketing_readonly has ZERO execute privileges on it
    CREATE OR REPLACE FUNCTION public.internal_secret_rpc() RETURNS TEXT
    LANGUAGE sql SECURITY DEFINER AS $$ SELECT 'TOP_SECRET'; $$;
    REVOKE ALL ON FUNCTION public.internal_secret_rpc() FROM PUBLIC;
  `);
}

describe('M05.4.1A — Secure Production Read-Only Access (SQL Layer, Security Matrix & Adapter)', () => {
  it('1. enforces all 11 mandatory security assertions in isolated PGlite under SET ROLE tozon_marketing_readonly + passes verify.sql & clean rollback', async () => {
    const pg = new PGlite();
    await seedMinimalConfirmedCrmSchema(pg);

    // Apply 092 analytical layer and authorize ONLY project 3 (TOZON PLAZA)
    await pg.exec(UP_092_SQL);
    await pg.exec(`INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id, is_active) VALUES (1, 3, TRUE);`);

    // Verify automated security audit SQL returns 7/7 PASS
    const verifyRes = await pg.query(VERIFY_092_SQL);
    expect(verifyRes.rows).toHaveLength(7);
    for (const row of verifyRes.rows) {
      expect(row.status, `Verify check ${row.check_name} failed: ${row.details}`).toBe('PASS');
    }

    // Switch into actual dedicated readonly role!
    await pg.exec(`SET ROLE tozon_marketing_readonly;`);

    // (1) SELECT allowed views -> PASS, zero PII, AB vs VG separated, unauthorized projects & POPUTKI excluded!
    const contours = await pg.query(`SELECT * FROM marketing_readonly.v_projects_and_contours ORDER BY contour_code`);
    expect(contours.rows.map((r) => ({ pid: Number(r.project_id), contour: r.contour_code }))).toEqual([
      { pid: 3, contour: 'CONTOUR_AB' },
      { pid: 3, contour: 'CONTOUR_VG' },
    ]);

    const cash = await pg.query(`SELECT * FROM marketing_readonly.v_cash_collected_summary ORDER BY contour_code, payment_method`);
    expect(cash.rows).toHaveLength(3);
    const abCash = cash.rows.find((r) => r.contour_code === 'CONTOUR_AB' && r.payment_method === 'CASH');
    const abTransfer = cash.rows.find((r) => r.contour_code === 'CONTOUR_AB' && r.payment_method === 'BANK_TRANSFER');
    const vgTransfer = cash.rows.find((r) => r.contour_code === 'CONTOUR_VG' && r.payment_method === 'BANK_TRANSFER');
    // Contour AB: only payment #1 (1,000,000); VOIDED #2 (500,000) & INTERNAL_TRANSFER #3 (900,000) excluded!
    expect(Number(abCash.cash_collected_minor)).toBe(1000000);
    expect(Number(abCash.voided_payments_minor)).toBe(500000);
    expect(Number(abTransfer.cash_collected_minor)).toBe(0);
    expect(Number(abTransfer.excluded_internal_transfer_minor)).toBe(900000);
    // Contour VG: payment #4 (1,500,000)
    expect(Number(vgTransfer.cash_collected_minor)).toBe(1500000);

    const attr = await pg.query(`SELECT * FROM marketing_readonly.v_fx_and_attribution_summary ORDER BY attribution_channel_group`);
    expect(attr.rows.every((r) => Number(r.project_id) === 3)).toBe(true);
    expect(attr.rows.every((r) => r.roi_status === 'N/A_MISSING_VERIFIED_COST_DATA')).toBe(true);

    // (9) Unauthorized projects (99) & POPUTKI (777) -> DENIED (0 rows)
    const unauth = await pg.query(`SELECT * FROM marketing_readonly.v_commercial_deals_summary WHERE project_id IN (99, 777)`);
    expect(unauth.rows).toHaveLength(0);

    // (2) SELECT source tables -> DENIED
    await expect(pg.query(`SELECT * FROM public.deals`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`SELECT * FROM public.payments`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`SELECT * FROM marketing_readonly.allowed_projects`)).rejects.toThrow(/permission denied/i);

    // (10) Buyer PII -> DENIED
    await expect(pg.query(`SELECT full_name, phone, passport FROM public.buyers`)).rejects.toThrow(/permission denied/i);

    // (11) Secrets & SECURITY DEFINER RPC -> DENIED
    await expect(pg.query(`SELECT password_hash FROM public.users`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`SELECT public.internal_secret_rpc()`)).rejects.toThrow(/permission denied/i);

    // (3)-(6) INSERT / UPDATE / DELETE / TRUNCATE -> DENIED
    await expect(pg.query(`INSERT INTO public.projects (id, name, code) VALUES (555, 'Hack', 'HACK')`)).rejects.toThrow(/permission denied|read-only/i);
    await expect(pg.query(`UPDATE public.deals SET final_price_minor = 0 WHERE id = 1`)).rejects.toThrow(/permission denied|read-only/i);
    await expect(pg.query(`DELETE FROM public.deals WHERE id = 1`)).rejects.toThrow(/permission denied|read-only/i);
    await expect(pg.query(`TRUNCATE public.deals`)).rejects.toThrow(/permission denied|read-only/i);

    // (7) DDL -> DENIED
    await expect(pg.query(`CREATE TABLE marketing_readonly.evil (id INT)`)).rejects.toThrow(/permission denied|read-only/i);
    await expect(pg.query(`DROP VIEW marketing_readonly.v_projects_and_contours`)).rejects.toThrow(/must be owner|permission denied|read-only/i);

    // (8) Privilege escalation -> DENIED
    await expect(pg.query(`GRANT SELECT ON public.deals TO tozon_marketing_readonly`)).rejects.toThrow(/permission denied|no privileges/i);

    // Reset role and verify clean non-destructive rollback preserves public.* data 100%
    await pg.exec(`RESET ROLE;`);
    await pg.exec(DOWN_092_SQL);
    const schemaAfter = await pg.query(`SELECT nspname FROM pg_namespace WHERE nspname = 'marketing_readonly'`);
    expect(schemaAfter.rows).toHaveLength(0);
    const dealsIntact = await pg.query(`SELECT COUNT(*)::int AS cnt FROM public.deals`);
    expect(dealsIntact.rows[0].cnt).toBe(5);

    await pg.close();
  });

  it('2. verifies ProductionFinancialReadOnlyAdapter fail-closed defaults, role/project guards, allowlist, rate limit & outage handling', async () => {
    // Disabled by default
    const disabledAdapter = new ProductionFinancialReadOnlyAdapter({ env: {} });
    expect(disabledAdapter.getAdapterInfo().enabled).toBe(false);
    await expect(
      disabledAdapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', { projectId: 3 }),
    ).rejects.toMatchObject({ code: 'PRODUCTION_READONLY_ADAPTER_DISABLED', statusCode: 503 });

    // Rejects postgres / service_role / wrong project / POPUTKI
    expect(() =>
      validateProductionReadOnlyDbUrl('postgresql://postgres.yeslzrrcwgcqfxhgbrqk:pw@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require'),
    ).toThrow(/tozon_marketing_readonly/i);
    expect(() =>
      validateProductionReadOnlyDbUrl('postgresql://service_role.yeslzrrcwgcqfxhgbrqk:pw@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require'),
    ).toThrow(/tozon_marketing_readonly/i);
    expect(() =>
      validateProductionReadOnlyDbUrl('postgresql://tozon_marketing_readonly.wrongref:pw@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require'),
    ).toThrow(/fail-closed/i);
    expect(() =>
      validateProductionReadOnlyDbUrl('postgresql://tozon_marketing_readonly.poputki:pw@aws-1-eu-central-1.pooler.supabase.com:5432/poputki?sslmode=require'),
    ).toThrow(/заблокировано/i);

    // Validated adapter executes inside BEGIN TRANSACTION READ ONLY, blocks arbitrary SQL & enforces rate limit
    const executedSql = [];
    const mockClient = {
      async query(sql, params) {
        executedSql.push(sql.trim());
        if (sql.includes('v_projects_and_contours')) {
          return { rows: [{ project_id: params[0], contour_code: 'CONTOUR_AB' }] };
        }
        return { rows: [] };
      },
    };
    const adapter = new ProductionFinancialReadOnlyAdapter({
      env: {
        MARKETING_PROD_FINANCE_ADAPTER_ENABLED: 'true',
        MARKETING_PROD_READONLY_DATABASE_URL:
          'postgresql://tozon_marketing_readonly.yeslzrrcwgcqfxhgbrqk:SuperSecret123@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require',
      },
      clientFactory: async () => mockClient,
      maxQueriesPerMinute: 2,
    });

    const okRes = await adapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', {
      projectId: 3,
      allowedProjectIds: [3],
    });
    expect(okRes.rowCount).toBe(1);
    expect(executedSql[0]).toBe('BEGIN TRANSACTION READ ONLY');
    expect(executedSql[1]).toContain('statement_timeout');

    // Arbitrary SQL / unknown queryKey -> 403
    await expect(
      adapter.executeAllowlistedQuery('SELECT * FROM public.buyers', { projectId: 3, allowedProjectIds: [3] }),
    ).rejects.toMatchObject({ code: 'MARKETING_READONLY_QUERY_FORBIDDEN', statusCode: 403 });

    // Unauthorized projectId -> 403
    await expect(
      adapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', { projectId: 99, allowedProjectIds: [3] }),
    ).rejects.toMatchObject({ code: 'MARKETING_PROJECT_FORBIDDEN', statusCode: 403 });

    // Rate limit (max 2/min -> 3rd query throws 429)
    await adapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', { projectId: 3, allowedProjectIds: [3] });
    await expect(
      adapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', { projectId: 3, allowedProjectIds: [3] }),
    ).rejects.toMatchObject({ code: 'MARKETING_READONLY_RATE_LIMITED', statusCode: 429 });

    // Outage handling scrubs secret URI from error message
    const failingAdapter = new ProductionFinancialReadOnlyAdapter({
      env: {
        MARKETING_PROD_FINANCE_ADAPTER_ENABLED: 'true',
        MARKETING_PROD_READONLY_DATABASE_URL:
          'postgresql://tozon_marketing_readonly.yeslzrrcwgcqfxhgbrqk:SuperSecret123@aws-1-eu-central-1.pooler.supabase.com:5432/postgres?sslmode=require',
      },
      clientFactory: async () => ({
        async query() {
          throw new Error('connect ETIMEDOUT postgresql://tozon_marketing_readonly.yeslzrrcwgcqfxhgbrqk:SuperSecret123@host');
        },
      }),
    });
    try {
      await failingAdapter.executeAllowlistedQuery('PROJECTS_AND_CONTOURS', { projectId: 3 });
      throw new Error('Expected error');
    } catch (err) {
      expect(err.code).toBe('PRODUCTION_READONLY_UNAVAILABLE');
      expect(err.statusCode).toBe(503);
      expect(err.message).not.toContain('SuperSecret123');
    }

    expect(Object.keys(ALLOWED_READONLY_QUERIES)).toHaveLength(6);
  });
});
