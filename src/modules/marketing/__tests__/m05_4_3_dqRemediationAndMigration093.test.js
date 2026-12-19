import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import {
  ATTRIBUTION_SUBSOURCES,
  decomposeContractScheduleCashAccounting,
  resolveMarketingAttributionSubsource,
  evaluateBarterLedger,
  evaluateResettlementLedger,
  evaluateVerifiedCostAndRoi,
} from '../analytics/financialRemediationModels.service.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const UP_092_SQL = readFileSync(resolve(MIGRATIONS_DIR, '092_marketing_readonly_analytics_layer.sql'), 'utf8');
const UP_093_SQL = readFileSync(resolve(MIGRATIONS_DIR, '093_marketing_readonly_dq_remediation.sql'), 'utf8');
const VERIFY_093_SQL = readFileSync(resolve(MIGRATIONS_DIR, '093_marketing_readonly_dq_remediation.verify.sql'), 'utf8');
const DOWN_093_SQL = readFileSync(resolve(MIGRATIONS_DIR, '093_marketing_readonly_dq_remediation.down.sql'), 'utf8');

async function seedCrmWithDqAnomalies(pg) {
  await pg.exec(`
    CREATE ROLE anon NOLOGIN;
    CREATE ROLE authenticated NOLOGIN;

    CREATE TABLE public.projects (
      id BIGINT PRIMARY KEY,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'USD',
      archived_at TIMESTAMPTZ
    );
    INSERT INTO public.projects (id, name, code, currency, archived_at) VALUES
      (3, 'TOZON PLAZA AB', 'TOZON_AB', 'USD', NULL),
      (4, 'TOZON PLAZA VG', 'TOZON_VG', 'USD', NULL);

    CREATE TABLE public.buildings (
      id BIGINT PRIMARY KEY,
      project_id BIGINT NOT NULL REFERENCES public.projects(id),
      code TEXT NOT NULL
    );
    INSERT INTO public.buildings (id, project_id, code) VALUES
      (10, 3, 'A'),
      (20, 4, 'V');

    CREATE TABLE public.sections (
      id BIGINT PRIMARY KEY,
      building_id BIGINT NOT NULL REFERENCES public.buildings(id),
      code TEXT NOT NULL
    );
    INSERT INTO public.sections (id, building_id, code) VALUES
      (100, 10, 'S1'),
      (200, 20, 'S1');

    CREATE TABLE public.floors (
      id BIGINT PRIMARY KEY,
      section_id BIGINT NOT NULL REFERENCES public.sections(id),
      floor_number INT NOT NULL DEFAULT 1
    );
    INSERT INTO public.floors (id, section_id, floor_number) VALUES
      (1000, 100, 1),
      (2000, 200, 1);

    CREATE TABLE public.units (
      id BIGINT PRIMARY KEY,
      floor_id BIGINT NOT NULL REFERENCES public.floors(id),
      unit_number TEXT NOT NULL,
      area_m2_x100 INT NOT NULL
    );
    -- Project 3: unit 101 SIGNED (65.00 m2), unit 102 RESERVED (70.00 m2), unit 103 UNSOLD (90.00 m2)
    -- Project 4: unit 201 SIGNED (84.00 m2), unit 202 UNSOLD (100.00 m2)
    INSERT INTO public.units (id, floor_id, unit_number, area_m2_x100) VALUES
      (101, 1000, 'A-101', 6500),
      (102, 1000, 'A-102', 7000),
      (103, 1000, 'A-103', 9000),
      (201, 2000, 'V-201', 8400),
      (202, 2000, 'V-202', 10000);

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
      sales_source TEXT DEFAULT 'DIRECT',
      signed_at TIMESTAMPTZ,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    INSERT INTO public.deals (id, unit_id, status, payment_type, currency, base_price_minor, final_price_minor, down_payment_minor, barter_amount_minor, signed_at) VALUES
      (1, 101, 'SIGNED',   'INSTALLMENT',    'USD', 10000000, 10000000, 2000000, 1000000, NOW()),
      (2, 102, 'RESERVED', 'FULL',           'USD',  5000000,  5000000,       0,       0, NULL),
      (3, 201, 'SIGNED',   'INSTALLMENT',    'USD',  8000000,  8000000,  500000,       0, NOW()),
      (4, 101, 'CANCELLED','INSTALLMENT',    'USD',  9000000,  9000000,       0,       0, NULL);

    CREATE TABLE public.deal_payment_schedules (
      id BIGINT PRIMARY KEY,
      deal_id BIGINT NOT NULL REFERENCES public.deals(id),
      status TEXT NOT NULL,
      due_date DATE NOT NULL,
      amount_minor BIGINT NOT NULL DEFAULT 0,
      paid_amount_minor BIGINT NOT NULL DEFAULT 0
    );
    INSERT INTO public.deal_payment_schedules (id, deal_id, status, due_date, amount_minor, paid_amount_minor) VALUES
      (1, 1, 'PENDING',   '2025-01-15', 3000000,       0),
      (2, 1, 'CANCELLED', '2025-02-15', 2863000,       0),
      (3, 1, 'VOIDED',    '2025-03-15',  500000,       0),
      (4, 2, 'PENDING',   '2025-01-10', 5000000,       0),
      (5, 3, 'PENDING',   '2027-06-15', 7500000,       0);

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
    INSERT INTO public.payments (id, deal_id, amount_minor, payment_date, method, status, operation_type, exchange_rate) VALUES
      (1, 1, 2000000, '2026-11-10', 'CASH', 'ACTIVE', 'STANDARD', 10.700000);
  `);
}

describe('M05.4.3 — R01 Migration 093 PGlite Verification & Rollback', () => {
  it('excludes CANCELLED/VOIDED schedule rows & RESERVED deals, fixes DQ-07 contracted_area, enforces least privilege, and rolls back cleanly', async () => {
    const pg = new PGlite();
    await seedCrmWithDqAnomalies(pg);
    await pg.exec(UP_092_SQL);
    await pg.exec(`
      INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id, is_active) VALUES
        (1, 3, TRUE),
        (1, 4, TRUE);
    `);

    // Baseline 092 defect confirmation: CANCELLED & RESERVED rows leak into v_receivables_and_schedules,
    // and unsold units inflate contracted_area_m2_x100.
    const preSched = await pg.query(`SELECT schedule_status, sum_receivables_minor::BIGINT AS rec FROM marketing_readonly.v_receivables_and_schedules WHERE project_id = 3`);
    expect(preSched.rows.some((r) => r.schedule_status === 'CANCELLED')).toBe(true);
    const preBarter = await pg.query(`SELECT contracted_area_m2_x100::INT AS area FROM marketing_readonly.v_barter_and_compensation_status WHERE project_id = 3`);
    expect(preBarter.rows[0].area).toBe(6500 + 7000 + 9000); // inflated by RESERVED + UNSOLD

    // Apply Migration 093
    await pg.exec(UP_093_SQL);

    // Run 093.verify.sql and assert 4/4 PASS
    const verifyResults = await pg.exec(VERIFY_093_SQL);
    const verifyRes = verifyResults.find((r) => Array.isArray(r.rows) && r.rows.length > 0 && 'check_name' in r.rows[0]);
    expect(verifyRes).toBeDefined();
    expect(verifyRes.rows).toHaveLength(4);
    for (const row of verifyRes.rows) {
      expect(row.status).toBe('PASS');
    }

    // Switch to least-privilege role tozon_marketing_readonly
    await pg.exec('SET ROLE tozon_marketing_readonly;');

    const postSched = await pg.query(`
      SELECT project_id, contour_code, schedule_status, sum_planned_minor::BIGINT AS planned, sum_receivables_minor::BIGINT AS rec
      FROM marketing_readonly.v_receivables_and_schedules
      ORDER BY project_id
    `);
    expect(postSched.rows).toHaveLength(2);
    // Project 3 (CONTOUR_AB): ONLY SIGNED deal 1 PENDING row (3,000,000). CANCELLED, VOIDED, and RESERVED deal 2 excluded!
    expect(Number(postSched.rows[0].project_id)).toBe(3);
    expect(postSched.rows[0].contour_code).toBe('CONTOUR_AB');
    expect(postSched.rows[0].schedule_status).toBe('PENDING');
    expect(Number(postSched.rows[0].planned)).toBe(3000000);
    expect(Number(postSched.rows[0].rec)).toBe(3000000);

    // Project 4 (CONTOUR_VG): ONLY SIGNED deal 3 PENDING row (7,500,000)
    expect(Number(postSched.rows[1].project_id)).toBe(4);
    expect(postSched.rows[1].contour_code).toBe('CONTOUR_VG');
    expect(Number(postSched.rows[1].rec)).toBe(7500000);

    // DQ-07 fixed: contracted_area_m2_x100 sums ONLY SIGNED contracted units (6500 for proj 3, 8400 for proj 4)
    const postBarter = await pg.query(`
      SELECT project_id, barter_deals_count, contract_barter_minor::BIGINT AS barter, contracted_area_m2_x100::INT AS area
      FROM marketing_readonly.v_barter_and_compensation_status
      ORDER BY project_id
    `);
    expect(postBarter.rows).toHaveLength(2);
    expect(postBarter.rows[0].area).toBe(6500);
    expect(postBarter.rows[1].area).toBe(8400);

    // Prove zero unit-area duplication even if two SIGNED deals ever pointed to the same unit
    await pg.exec('RESET ROLE;');
    await pg.exec(`
      INSERT INTO public.deals (id, unit_id, status, payment_type, currency, base_price_minor, final_price_minor, signed_at)
      VALUES (99, 101, 'SIGNED', 'FULL', 'USD', 1000000, 1000000, NOW());
    `);
    await pg.exec('SET ROLE tozon_marketing_readonly;');
    const dedupCheck = await pg.query(`SELECT contracted_area_m2_x100::INT AS area FROM marketing_readonly.v_barter_and_compensation_status WHERE project_id = 3`);
    expect(dedupCheck.rows[0].area).toBe(6500); // Still 6500, NEVER 13000!
    await pg.exec('RESET ROLE;');
    await pg.exec('DELETE FROM public.deals WHERE id = 99;');
    await pg.exec('SET ROLE tozon_marketing_readonly;');

    // Negative security checks: NO privilege expansion
    await expect(pg.query('SELECT * FROM public.deals')).rejects.toThrow(/permission denied/i);
    await expect(pg.query('SELECT * FROM public.deal_payment_schedules')).rejects.toThrow(/permission denied/i);
    await expect(
      pg.query('INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id) VALUES (1, 99)')
    ).rejects.toThrow(/permission denied/i);

    await pg.exec('RESET ROLE;');

    // Rollback Migration 093 -> restores 092 behavior without losing allowed_projects
    await pg.exec(DOWN_093_SQL);
    const rolledBackBarter = await pg.query(`SELECT contracted_area_m2_x100::INT AS area FROM marketing_readonly.v_barter_and_compensation_status WHERE project_id = 3`);
    expect(rolledBackBarter.rows[0].area).toBe(22500);
    const allowedCount = await pg.query('SELECT COUNT(*)::INT AS c FROM marketing_readonly.allowed_projects');
    expect(allowedCount.rows[0].c).toBe(2);

    await pg.close();
  }, 30000);
});

describe('M05.4.3 — R02 Non-Overlapping Contract / Schedule / Cash Decomposition', () => {
  it('resolves exact M05.4.2 CONTOUR_AB overlap ($43,725.00) and CANCELLED schedule ($28,630.00) down to $0.13 rounding', () => {
    const ab = decomposeContractScheduleCashAccounting({
      signedInstallmentFinalMinor: 298857065,
      signedInstallmentDownPaymentMinor: 40736347,
      signedPartialBarterFinalMinor: 11390500,
      signedPartialBarterDownPaymentMinor: 4629600,
      signedPartialBarterAmountMinor: 3782400,
      signedFullFinalMinor: 5123500,
      signedFullDownPaymentMinor: 4372500,
      reservedFullFinalMinor: 24863700,
      rawSchedulePlannedMinor: 267744605,
      cancelledSchedulePlannedMinor: 2863000,
      schedulePaidMinor: 39355527,
      paidLineOverpaymentMinor: 22673759,
      rawScheduleReceivablesMinor: 251062837,
      cancelledScheduleReceivablesMinor: 2863000,
      cashCollectedPkoMinor: 62664139,
    });

    expect(ab.obligations.totalActiveContractsMinor).toBe(340234765);
    expect(ab.obligations.signedCommercialObligationsMinor).toBe(315371065);
    expect(ab.obligations.reservedPipelineMinor).toBe(24863700);
    expect(ab.obligations.signedFullDownPaymentOverlapRemovedMinor).toBe(4372500);
    expect(ab.obligations.scheduledDealsDownPaymentMinor).toBe(45365947);

    expect(ab.schedules.cleanSchedulePlannedMinor).toBe(264881605);
    expect(ab.schedules.expectedContractMinusCleanScheduleMinor).toBe(75353147);
    expect(ab.schedules.actualContractMinusCleanScheduleMinor).toBe(75353160);
    expect(ab.schedules.scheduleStructureRoundingDiffMinor).toBe(13); // $0.13 across 98 contracts
    expect(ab.schedules.cleanReceivablesMinor).toBe(248199837);
    expect(ab.cash.pkoMinusSchedulePaidMinor).toBe(23308612);

    // Must NEVER claim accounting correctness is proven from math alone
    expect(ab.accountingCorrectnessProven).toBe(false);
    expect(ab.auditFlags).toContain('OVERLAP_PREVENTED_SIGNED_FULL_DOWN_PAYMENT');
    expect(ab.auditFlags).toContain('CANCELLED_SCHEDULE_ROWS_EXCLUDED');
    expect(ab.auditFlags).toContain('PAID_SCHEDULE_LINE_OVERPAYMENT_REQUIRES_FINANCE_REVIEW');
    expect(ab.auditFlags).toContain('RESERVED_DEALS_SEPARATED_FROM_SIGNED_OBLIGATIONS');
  });

  it('flags CONTOUR_VG down payment ($5,411.26) with zero active PKO for finance review', () => {
    const vg = decomposeContractScheduleCashAccounting({
      signedInstallmentFinalMinor: 10088800,
      signedInstallmentDownPaymentMinor: 541126,
      rawSchedulePlannedMinor: 9547674,
      rawScheduleReceivablesMinor: 9547674,
      cashCollectedPkoMinor: 0,
    });
    expect(vg.schedules.scheduleStructureRoundingDiffMinor).toBe(0);
    expect(vg.accountingCorrectnessProven).toBe(false);
    expect(vg.auditFlags).toContain('DOWN_PAYMENT_WITHOUT_ACTIVE_PKO_REQUIRES_FINANCE_REVIEW');
  });
});

describe('M05.4.3 — R03 Marketing Attribution 10-Subsource Model', () => {
  it('exposes exact 10 subsources, preserves legacy MARKETER commission, and blocks unverified PAID_META', () => {
    expect(Object.keys(ATTRIBUTION_SUBSOURCES)).toHaveLength(10);

    const legacyMarketer = resolveMarketingAttributionSubsource({
      legacySalesSource: 'MARKETER',
      dealId: 42,
    });
    expect(legacyMarketer.subsource).toBe('EXTERNAL_MARKETER');
    expect(legacyMarketer.paidMetaVerified).toBe(false);
    expect(legacyMarketer.legacySalesSource).toBe('MARKETER');
    expect(legacyMarketer.commissionRuleImpact).toBe('NONE_LEGACY_SALES_SOURCE_PRESERVED');

    const unverifiedMeta = resolveMarketingAttributionSubsource({
      legacySalesSource: 'MARKETER',
      verifiedSubsource: 'PAID_META',
      dealId: 43,
    });
    expect(unverifiedMeta.subsource).toBe('UNKNOWN');
    expect(unverifiedMeta.paidMetaVerified).toBe(false);

    const verifiedMeta = resolveMarketingAttributionSubsource({
      legacySalesSource: 'MARKETER',
      verifiedSubsource: 'PAID_META',
      campaignId: 'camp_1',
      adsetId: 'adset_1',
      adId: 'ad_1',
      leadId: 13,
      dealId: 128,
    });
    expect(verifiedMeta.subsource).toBe('PAID_META');
    expect(verifiedMeta.paidMetaVerified).toBe(true);
    expect(verifiedMeta.metaLinkage).toEqual({ campaignId: 'camp_1', adsetId: 'adset_1', adId: 'ad_1' });
  });
});

describe('M05.4.3 — R04 Barter, R05 Resettlement, R06 Verified Cost & ROI', () => {
  it('computes 6-component barter ledger with zero cash double-counting and excludes INTERNAL_TRANSFER', () => {
    const ledger = evaluateBarterLedger([
      {
        operationType: 'BARTER_ASSET',
        status: 'REALIZED',
        acceptedAssetValueMinor: 2000000,
        realizationSalePriceMinor: 2150000,
        actualCashReceivedMinor: 1500000,
      },
      {
        operationType: 'BARTER_ASSET',
        status: 'HELD',
        acceptedAssetValueMinor: 1782400,
      },
      {
        operationType: 'INTERNAL_TRANSFER',
        amountMinor: 500000,
      },
    ]);
    expect(ledger.acceptedAssetValueMinor).toBe(3782400);
    expect(ledger.realizationSalePriceMinor).toBe(2150000);
    expect(ledger.actualCashReceivedMinor).toBe(1500000);
    expect(ledger.buyerAssetReceivableMinor).toBe(650000);
    expect(ledger.realizationGainLossMinor).toBe(150000);
    expect(ledger.excludedInternalTransfersMinor).toBe(500000);
    expect(ledger.cashEligibleForCashRoasMinor).toBe(1500000);
  });

  it('computes 7-field resettlement ledger excluding compensation from marketing revenue', () => {
    const res = evaluateResettlementLedger([
      {
        oldHousingAreaM2x100: 5000,
        providedAreaM2x100: 6500,
        compensationAreaM2x100: 5500,
        repairAndRentCompensationMinor: 300000,
        extraAreaContractMinor: 1000000,
        actualExtraPaymentsMinor: 400000,
      },
    ]);
    expect(res.oldHousingAreaM2x100).toBe(5000);
    expect(res.providedAreaM2x100).toBe(6500);
    expect(res.compensationAreaM2x100).toBe(5500);
    expect(res.paidExtraAreaM2x100).toBe(1000);
    expect(res.repairAndRentCompensationMinor).toBe(300000);
    expect(res.actualExtraPaymentsMinor).toBe(400000);
    expect(res.remainingExtraDebtMinor).toBe(600000);
    expect(res.compensationExcludedFromMarketingRevenue).toBe(true);
    expect(res.marketingEligibleExtraRevenueMinor).toBe(1000000);
  });

  it('returns ROI = N/A when finance-verified construction cost or marketing spend is missing, and exact % when verified', () => {
    const unverified = evaluateVerifiedCostAndRoi({
      recognizedRevenueMinor: 10000000,
      verifiedConstructionCostMinor: null,
      verifiedMarketingSpendMinor: 500000,
      costVerifiedByFinance: false,
    });
    expect(unverified.roiAvailable).toBe(false);
    expect(unverified.roiDisplay).toBe('N/A');
    expect(unverified.roiPercent).toBeNull();

    const verified = evaluateVerifiedCostAndRoi({
      recognizedRevenueMinor: 10000000,
      verifiedConstructionCostMinor: 6000000,
      verifiedMarketingSpendMinor: 500000,
      verifiedDirectOverheadMinor: 500000,
      costVerifiedByFinance: true,
    });
    expect(verified.roiAvailable).toBe(true);
    expect(verified.totalCostMinor).toBe(7000000);
    expect(verified.netProfitMinor).toBe(3000000);
    expect(verified.roiPercent).toBe(600);
    expect(verified.roiDisplay).toBe('600%');
  });
});
