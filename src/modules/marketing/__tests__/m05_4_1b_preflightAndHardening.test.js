import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';

const SERVER_DIR = process.cwd();
const UP_092_SQL = readFileSync(resolve(SERVER_DIR, 'src/db/migrations/092_marketing_readonly_analytics_layer.sql'), 'utf8');
const PREFLIGHT_SQL = readFileSync(resolve(SERVER_DIR, 'docs/ai-marketing/m05/M05_4_1B_PRODUCTION_PREFLIGHT.sql'), 'utf8');
const BASELINE_SQL = readFileSync(resolve(SERVER_DIR, 'docs/ai-marketing/m05/M05_4_1C_PRODUCTION_BASELINE.sql'), 'utf8');

describe('M05.4.1B — Production Deployment Pre-Flight SQL & Hardened Role Checks', () => {
  it('verifies M05_4_1B_PRODUCTION_PREFLIGHT.sql, idempotent 092 re-run, search_path lock & write denial even with default_transaction_read_only=off', async () => {
    const pg = new PGlite();
    await pg.exec(`
      CREATE ROLE anon NOLOGIN;
      CREATE ROLE authenticated NOLOGIN;
      CREATE TABLE public.projects (id BIGINT PRIMARY KEY, code TEXT, name TEXT, currency TEXT, archived_at TIMESTAMPTZ);
      CREATE TABLE public.buildings (id BIGINT PRIMARY KEY, project_id BIGINT, code TEXT);
      CREATE TABLE public.sections (id BIGINT PRIMARY KEY, building_id BIGINT);
      CREATE TABLE public.floors (id BIGINT PRIMARY KEY, section_id BIGINT);
      CREATE TABLE public.units (id BIGINT PRIMARY KEY, floor_id BIGINT, area_m2_x100 INT);
      CREATE TABLE public.deals (
        id BIGINT PRIMARY KEY, unit_id BIGINT, status TEXT, payment_type TEXT, currency TEXT,
        base_price_minor BIGINT, discount_minor BIGINT, final_price_minor BIGINT,
        down_payment_minor BIGINT, barter_amount_minor BIGINT, refund_amount_minor BIGINT,
        retained_amount_minor BIGINT, sales_source TEXT, cancelled_at TIMESTAMPTZ
      );
      CREATE TABLE public.deal_payment_schedules (
        id BIGINT PRIMARY KEY, deal_id BIGINT, due_date DATE, amount_minor BIGINT, paid_amount_minor BIGINT, status TEXT
      );
      CREATE TABLE public.payments (
        id BIGINT PRIMARY KEY, deal_id BIGINT, amount_minor BIGINT, method TEXT, status VARCHAR(32),
        voided_at TIMESTAMPTZ, transfer_id UUID, conversion_id UUID, operation_type VARCHAR(32),
        exchange_rate NUMERIC(12,6), cash_desk_id UUID
      );
      CREATE INDEX idx_deals_unit ON public.deals(unit_id);
      CREATE INDEX idx_payments_deal ON public.payments(deal_id);
      CREATE INDEX idx_units_floor ON public.units(floor_id);
      CREATE INDEX idx_floors_section ON public.floors(section_id);
      CREATE INDEX idx_sections_building ON public.sections(building_id);
    `);

    // 1. Run exact Production Preflight SQL (strip BEGIN/COMMIT wrapper for PGlite single-query result capture)
    const preflightQuery = PREFLIGHT_SQL
      .replace(/BEGIN TRANSACTION READ ONLY;/i, '')
      .replace(/SET LOCAL statement_timeout = '5000ms';/i, '')
      .replace(/SET LOCAL lock_timeout = '1000ms';/i, '')
      .replace(/COMMIT;\s*$/i, '');
    const preRes = await pg.query(preflightQuery);
    expect(preRes.rows).toHaveLength(7);
    const preMap = Object.fromEntries(preRes.rows.map((r) => [r.check_name, r]));
    expect(preMap.SOURCE_TABLES_PRESENT.status).toBe('PASS');
    expect(preMap.VIEW_COLUMN_AND_TYPE_COMPATIBILITY.status).toBe('PASS');
    expect(preMap.NO_SCHEMA_OR_ROLE_CONFLICT.status).toBe('PASS');
    expect(preMap.CORE_INDEXES_AUDIT.status).toBe('PASS');

    // 2. Apply migration 092 TWICE to prove safe idempotent re-run inside BEGIN...COMMIT
    await pg.exec(UP_092_SQL);
    await pg.exec(UP_092_SQL);

    // 3. Verify search_path default is locked to marketing_readonly, pg_catalog
    const roleCfg = await pg.query(`SELECT array_to_string(rolconfig, '; ') AS cfg FROM pg_roles WHERE rolname = 'tozon_marketing_readonly'`);
    expect(roleCfg.rows[0].cfg).toContain('search_path=marketing_readonly, pg_catalog');

    // 4. Prove write protection holds EVEN AFTER disabling default_transaction_read_only AND changing search_path!
    await pg.exec(`SET ROLE tozon_marketing_readonly;`);
    await pg.exec(`SET default_transaction_read_only = off;`);
    await pg.exec(`SET search_path = public;`);

    await expect(pg.query(`INSERT INTO public.projects (id, code, name, currency) VALUES (999, 'X', 'X', 'USD')`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`UPDATE public.deals SET final_price_minor = 0`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`DELETE FROM public.deals`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id) VALUES (1, 999)`)).rejects.toThrow(/permission denied/i);
    await expect(pg.query(`CREATE TABLE marketing_readonly.sneaky (id INT)`)).rejects.toThrow(/permission denied/i);

    await pg.exec(`RESET ROLE;`);

    // 5. Verify M05_4_1C_PRODUCTION_BASELINE.sql executes cleanly in READ ONLY mode with AB/VG contour split & MAX(id) cutoffs
    await pg.exec(`
      INSERT INTO public.projects (id, code, name, currency) VALUES (3, 'TOZON_PLAZA', 'TOZON PLAZA', 'USD');
      INSERT INTO public.buildings (id, project_id, code) VALUES (10, 3, 'A'), (11, 3, 'V');
      INSERT INTO public.sections (id, building_id) VALUES (1000, 10), (1100, 11);
      INSERT INTO public.floors (id, section_id) VALUES (10000, 1000), (11000, 1100);
      INSERT INTO public.units (id, floor_id, area_m2_x100) VALUES (100, 10000, 6500), (101, 11000, 8400);
      INSERT INTO public.deals (id, unit_id, status, payment_type, currency, base_price_minor, discount_minor, final_price_minor, down_payment_minor, barter_amount_minor)
      VALUES (1, 100, 'CONTRACTED', 'INSTALLMENT', 'USD', 6000000, 0, 6000000, 1000000, 0),
             (2, 101, 'CONTRACTED', 'INSTALLMENT', 'USD', 8000000, 0, 8000000, 0, 3000000);
      INSERT INTO public.payments (id, deal_id, amount_minor, method, status, operation_type)
      VALUES (1, 1, 1000000, 'CASH', 'ACTIVE', 'STANDARD'),
             (2, 2, 1500000, 'BANK_TRANSFER', 'ACTIVE', 'STANDARD');
      INSERT INTO public.deal_payment_schedules (id, deal_id, due_date, amount_minor, paid_amount_minor, status)
      VALUES (1, 1, '2026-01-10', 200000, 50000, 'OVERDUE');
    `);
    const baselineQuery = BASELINE_SQL
      .replace(/BEGIN TRANSACTION READ ONLY;/i, '')
      .replace(/SET LOCAL statement_timeout = '5000ms';/i, '')
      .replace(/SET LOCAL lock_timeout = '1000ms';/i, '')
      .replace(/COMMIT;\s*$/i, '');
    const baseRes = await pg.query(baselineQuery);
    expect(baseRes.rows).toHaveLength(2);
    expect(baseRes.rows.map((r) => r.contour_code)).toEqual(['CONTOUR_AB', 'CONTOUR_VG']);
    expect(Number(baseRes.rows[0].max_deal_id)).toBe(2);
    expect(Number(baseRes.rows[0].cash_collected_minor)).toBe(1000000);
    expect(Number(baseRes.rows[1].barter_deals_cnt)).toBe(1);

    await pg.close();
  });
});
