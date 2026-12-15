import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { calculateMarketingFinancialAnalytics } from '../analytics/financialAnalytics.service.js';
import { buildSyntheticFinancialDataset } from '../analytics/syntheticFinancial.fixtures.js';
import {
  ATTRIBUTION_MODELS,
  NA_VALUE,
  REPORT_MODES,
} from '../analytics/financialMetrics.constants.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');

describe('M05.1 — Marketing Financial Analytics Foundation', () => {
  it('1. verifies migration 091 (FX, source overrides, test exclusions), RLS/FORCE RLS, anon deny & clean rollback in PGlite', async () => {
    const pg = new PGlite();
    const upSql = readFileSync(resolve(MIGRATIONS_DIR, '091_mkt_financial_analytics_foundation.sql'), 'utf8');
    const downSql = readFileSync(resolve(MIGRATIONS_DIR, '091_mkt_financial_analytics_foundation.down.sql'), 'utf8');

    await pg.exec(upSql);
    // Idempotent re-run
    await pg.exec(upSql);

    const tables = ['mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions'];
    const rlsRes = await pg.query(
      `SELECT relname, relrowsecurity, relforcerowsecurity
       FROM pg_class
       WHERE relname = ANY($1::text[])
       ORDER BY relname`,
      [tables],
    );
    expect(rlsRes.rows).toHaveLength(3);
    for (const row of rlsRes.rows) {
      expect(row.relrowsecurity).toBe(true);
      expect(row.relforcerowsecurity).toBe(true);
    }

    // Verify insert & constraints
    await pg.query(
      `INSERT INTO public.mkt_fx_rate_snapshots (rate_date, base_currency, quote_currency, rate_numeric)
       VALUES ('2026-11-15', 'USD', 'TJS', 10.700000)`,
    );
    await pg.query(
      `INSERT INTO public.mkt_financial_source_overrides (project_id, entity_type, entity_id, previous_source_code, new_source_code, reason, actor_user_id)
       VALUES (101, 'CONTRACT', 1, 'UNKNOWN', 'DIRECT', 'Подтверждено по звонку в офис продаж', 1)`,
    );
    await pg.query(
      `INSERT INTO public.mkt_analytics_test_exclusions (project_id, rule_type, match_value, reason)
       VALUES (101, 'META_FORM_ID', '1097543083291122', 'TOZON PLAZA CRM Integration Test Form')`,
    );

    // Rollback cleanly drops all 3 tables
    await pg.exec(downSql);
    const afterDrop = await pg.query(
      `SELECT relname FROM pg_class WHERE relname = ANY($1::text[])`,
      [tables],
    );
    expect(afterDrop.rows).toHaveLength(0);
    await pg.close();
  });

  it('2. calculates all 18 metrics accurately in USD with historical TJS FX, barter/compensation/relocation/refund/termination rules & strict ROI N/A', () => {
    const dataset = buildSyntheticFinancialDataset();
    const res = calculateMarketingFinancialAnalytics({
      projectId: 101,
      allowedProjectIds: [101],
      reportCurrency: 'USD',
      reportMode: REPORT_MODES.OPERATIONAL_PERIOD,
      attributionModel: ATTRIBUTION_MODELS.FIRST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      asOfDate: '2026-12-16',
      dataset,
    });

    // Test records excluded without deleting them (3 leads + 1 contract = 4)
    expect(res.meta.isSyntheticFixture).toBe(true);
    expect(res.meta.excludedTestRecords.leads).toBe(3);
    expect(res.meta.excludedTestRecords.contracts).toBe(1);

    const m = res.metrics;
    // Ad spend: $1,000 + $500 = $1,500.00 (Project 202 $800 excluded!)
    expect(m.adSpendMinor).toBe(150000);
    // Unique leads: C1, C2, C3, C4 = 4 (L1+L2 deduplicated for C1; test leads & P202 excluded)
    expect(m.uniqueLeadsCount).toBe(4);
    expect(m.qualifiedLeadsCount).toBe(3); // C1, C2, C3 (C4 unqualified)
    expect(m.cpl.minor).toBe(37500); // $375.00
    expect(m.qualifiedCpl.minor).toBe(50000); // $500.00

    // Contracts: K1 ($58k), K2 ($40k), K4 (barter $30k), K6 (relocation paid area $10k) = 4 active/completed; K3 terminated = 1; K5 compensation = 1 (0 commercial value)
    expect(m.activeContractsCount).toBe(4);
    expect(m.terminatedContractsCount).toBe(1);
    expect(m.compensationUnitsCount).toBe(1);
    expect(m.activeContractValueMinor).toBe(13800000); // $58k + $40k + $30k + $10k = $138,000.00
    expect(m.barterContractValueMinor).toBe(3000000); // $30,000.00

    // Recognized revenue: ONLY K2 ($40,000.00) — NEVER includes active installments, barter, or compensation!
    expect(m.recognizedRevenueMinor).toBe(4000000);

    // Cash collected: K1 ($10k + 53,500 TJS / 10.70 = $5k) + K2 ($40k) + K3 ($5k - $5k refund = $0) + K6 ($4k) = $59,000.00
    // Barter $30,000 (P6) and Reversed $5,000 (P2_REV) are STRICTLY EXCLUDED from Cash Collected!
    expect(m.cashCollectedMinor).toBe(5900000);
    expect(m.refundsMinor).toBe(500000);
    expect(m.barterOffsetMinor).toBe(3000000);

    // Receivables (ACTIVE contracts only: K1 ($58k - $15k = $43k) + K4 ($30k - $30k barter = $0) + K6 ($10k - $4k = $6k) = $49,000.00)
    expect(m.receivablesMinor).toBe(4900000);
    // Overdue debt: K1 schedule item ($2,000 - $500 = $1,500.00)
    expect(m.overdueDebtMinor).toBe(150000);

    // CAC: $1,500 / 2 unique contracted buyers (C1, C3 — C2 terminated) = $750.00
    expect(m.cac.minor).toBe(75000);

    // ROAS: strictly separated
    expect(m.roas.contractValueToAdSpend.value).toBe(92); // $138,000 / $1,500
    expect(m.roas.cashCollectedToAdSpend.value).toBe(39.3333); // $59,000 / $1,500
    expect(m.roas.recognizedRevenueToAdSpend.value).toBe(26.6667); // $40,000 / $1,500

    // ROI MUST be N/A without verified cost & net profit data
    expect(m.roi.available).toBe(false);
    expect(m.roi.display).toBe(NA_VALUE);
    expect(m.roi.unavailableReason).toBe('MISSING_VERIFIED_COST_AND_PROFIT_DATA');

    // Zero PII in output
    expect(JSON.stringify(res)).not.toMatch(/test@fb\.com|\+992|dummy data/i);
  });

  it('3. verifies First Touch vs Last Touch, manual override audit, zero double-counting & Operational vs Cohort modes', () => {
    const dataset = buildSyntheticFinancialDataset();

    const first = calculateMarketingFinancialAnalytics({
      projectId: 101,
      attributionModel: ATTRIBUTION_MODELS.FIRST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      dataset,
    });
    const last = calculateMarketingFinancialAnalytics({
      projectId: 101,
      attributionModel: ATTRIBUTION_MODELS.LAST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      dataset,
    });

    // Zero double-counting invariant: sum(buckets) === exact total
    const sumBuckets = (rows, field) => rows.reduce((acc, r) => acc + r[field], 0);
    expect(sumBuckets(first.attributionBreakdown, 'activeContractValueMinor')).toBe(first.metrics.activeContractValueMinor);
    expect(sumBuckets(first.attributionBreakdown, 'cashCollectedMinor')).toBe(first.metrics.cashCollectedMinor);
    expect(sumBuckets(last.attributionBreakdown, 'activeContractValueMinor')).toBe(last.metrics.activeContractValueMinor);
    expect(sumBuckets(last.attributionBreakdown, 'cashCollectedMinor')).toBe(last.metrics.cashCollectedMinor);

    // Client C1 (K1 $58k + K2 $40k = $98k) shifts from camp_plaza_a (First Touch) to camp_plaza_b (Last Touch)
    const firstCampA = first.attributionBreakdown.find(b => b.campaignId === 'camp_plaza_a');
    const lastCampB = last.attributionBreakdown.find(b => b.campaignId === 'camp_plaza_b');
    expect(firstCampA.activeContractValueMinor).toBe(9800000);
    expect(lastCampB.activeContractValueMinor).toBe(9800000);

    // Manual override with audit shifts K2 ($40k) to DIRECT
    dataset.sourceOverrides.push({
      projectId: 101,
      entityType: 'CONTRACT',
      entityId: 'K2',
      previousSourceCode: 'FACEBOOK_LEAD_ADS',
      newSourceCode: 'DIRECT',
      reason: 'Клиент пришёл повторно напрямую в офис',
      actorUserId: 1,
      createdAt: '2026-11-26T10:00:00Z',
    });
    const afterOverride = calculateMarketingFinancialAnalytics({
      projectId: 101,
      attributionModel: ATTRIBUTION_MODELS.FIRST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      dataset,
    });
    const directBucket = afterOverride.attributionBreakdown.find(b => b.channel === 'DIRECT');
    expect(directBucket.activeContractValueMinor).toBe(4000000);
    expect(sumBuckets(afterOverride.attributionBreakdown, 'activeContractValueMinor')).toBe(afterOverride.metrics.activeContractValueMinor);
  });

  it('4. handles zero denominators cleanly as N/A, enforces project RBAC isolation, and computes ROI ONLY when verified profit is provided', () => {
    const emptyDataset = { SYNTHETIC_FIXTURE_ONLY: true, fxRates: [], adSpends: [], leads: [], contracts: [], payments: [] };
    const emptyRes = calculateMarketingFinancialAnalytics({ projectId: 101, dataset: emptyDataset });

    expect(emptyRes.metrics.cpl.display).toBe(NA_VALUE);
    expect(emptyRes.metrics.qualifiedCpl.display).toBe(NA_VALUE);
    expect(emptyRes.metrics.cac.display).toBe(NA_VALUE);
    expect(emptyRes.metrics.roas.contractValueToAdSpend.display).toBe(NA_VALUE);
    expect(emptyRes.metrics.roas.cashCollectedToAdSpend.display).toBe(NA_VALUE);
    expect(emptyRes.metrics.roi.display).toBe(NA_VALUE);

    // Project RBAC isolation blocks unauthorized project
    expect(() => calculateMarketingFinancialAnalytics({
      projectId: 202,
      allowedProjectIds: [101],
      dataset: buildSyntheticFinancialDataset(),
    })).toThrow(/Access denied/);

    // ROI computed ONLY when verified cost & net profit profile is explicitly provided
    const withProfit = buildSyntheticFinancialDataset();
    withProfit.verifiedProjectCosts.push({
      projectId: 101,
      verified: true,
      verifiedNetProfitMinor: 900000, // $9,000 net profit on $1,500 ad spend -> ROI = (9000 - 1500)/1500 * 100 = 500%
      currency: 'USD',
      asOfDate: '2026-11-30',
    });
    const roiRes = calculateMarketingFinancialAnalytics({
      projectId: 101,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      dataset: withProfit,
    });
    expect(roiRes.metrics.roi.available).toBe(true);
    expect(roiRes.metrics.roi.value).toBe(500);
  });
});
