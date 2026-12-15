import { describe, expect, it } from 'vitest';
import {
  evaluateAccountingScopesAndTransfers,
  evaluateBarterRealization,
  evaluateCostAndRoiModel,
  evaluateRelocationCompensation,
  resolveFxRateWithPriority,
} from '../analytics/financialAccountingRules.service.js';
import {
  ProductionCrmFinancialAdapterStub,
  SandboxFinancialDataAdapter,
} from '../analytics/financialDataAdapter.service.js';
import { calculateMarketingFinancialAnalytics } from '../analytics/financialAnalytics.service.js';
import { runFinancialReconciliation } from '../analytics/financialReconciliation.service.js';
import { buildSyntheticFinancialDataset } from '../analytics/syntheticFinancial.fixtures.js';

describe('M05.3 — Financial Data Adapter, Construction Accounting Rules, FX Priority & Reconciliation', () => {
  it('1. Barter realization test: 100,000 TJS car sold for 85,000 TJS -> cash 85,000, loss -15,000, ZERO double-counting', () => {
    const res = evaluateBarterRealization([
      {
        barterId: 'B1',
        contractId: 'K4',
        currency: 'TJS',
        acceptedAssetValueMinor: 10000000, // 100,000.00 TJS
        buyerObligationOffsetMinor: 10000000,
        realizationStatus: 'REALIZED',
        realizedSaleValueMinor: 8500000, // 85,000.00 TJS
        cashReceivedMinor: 8500000,
      },
      {
        barterId: 'B2',
        contractId: 'K7',
        currency: 'TJS',
        acceptedAssetValueMinor: 5000000, // 50,000.00 TJS unrealized
        realizationStatus: 'UNREALIZED',
      },
    ]);

    expect(res.acceptedAssetValueMinor).toBe(15000000);
    expect(res.buyerObligationOffsetMinor).toBe(15000000);
    expect(res.realizedSaleValueMinor).toBe(8500000);
    expect(res.cashCollectedFromRealizationMinor).toBe(8500000); // ONLY 85,000 — NEVER 100,000 + 85,000!
    expect(res.realizationGainLossMinor).toBe(-1500000); // -15,000.00 TJS loss
    expect(res.unrealizedAssetValueMinor).toBe(5000000);
  });

  it('2. Relocation & compensation units: separates total, compensation & paid area; excludes pure compensation from commercial revenue', () => {
    const res = evaluateRelocationCompensation([
      // Pure compensation unit: 65.00 m2 -> 0 commercial value
      { totalAreaM2x100: 6500, compensationAreaM2x100: 6500, paidExtraAreaPriceMinor: 0, cashCollectedMinor: 0 },
      // Relocation with paid extra area: 80.00 m2 total (60.00 comp + 20.00 paid @ $10,000 - $500 discount = $9,500)
      { totalAreaM2x100: 8000, compensationAreaM2x100: 6000, paidExtraAreaPriceMinor: 1000000, discountMinor: 50000, cashCollectedMinor: 400000 },
    ]);

    expect(res.totalTransferredAreaM2).toBe(145);
    expect(res.compensationAreaM2).toBe(125);
    expect(res.paidExtraAreaM2).toBe(20);
    expect(res.pureCompensationUnitsCount).toBe(1);
    expect(res.paidRelocationUnitsCount).toBe(1);
    expect(res.commercialValueMinor).toBe(950000);
    expect(res.cashCollectedMinor).toBe(400000);
  });

  it('3. Accounting scopes (TOZON PLAZA AB vs VG) & exclusion of INTERNAL_TRANSFER from consolidated cash', () => {
    const res = evaluateAccountingScopesAndTransfers({
      accountingScope: 'ALL',
      cashOperations: [
        { accountingScope: 'AB', operationType: 'CUSTOMER_PKO', amountMinor: 1000000 },
        { accountingScope: 'VG', operationType: 'CUSTOMER_PKO', amountMinor: 2000000 },
        { accountingScope: 'AB', operationType: 'INTERNAL_TRANSFER', amountMinor: 500000 },
      ],
      cashTransfers: [
        { status: 'POSTED', amountMinor: 750000 },
        { status: 'VOIDED', amountMinor: 999999 },
      ],
    });

    expect(res.consolidatedCustomerCashMinor).toBe(3000000); // AB 10k + VG 20k; internal transfers excluded!
    expect(res.byScope.AB).toBe(1000000);
    expect(res.byScope.VG).toBe(2000000);
    expect(res.excludedInternalTransfersMinor).toBe(1250000);
  });

  it('4. Historical FX 4-tier priority & missing rate warning (never substitutes future/current rate)', () => {
    const snapshots = [
      { rateDate: '2026-11-01', rateType: 'NBT_OFFICIAL', usdToTjsRate: 10.65 },
      { rateDate: '2026-11-01', rateType: 'SERVICING_BANK', usdToTjsRate: 10.72 },
      { rateDate: '2026-12-15', rateType: 'NBT_OFFICIAL', usdToTjsRate: 10.95 }, // future relative to Nov!
    ];

    // Tier 1: Operation confirmed rate wins
    const r1 = resolveFxRateWithPriority({
      operationDate: '2026-11-15', fromCurrency: 'TJS', toCurrency: 'USD',
      operationConfirmedRate: 10.70, fxSnapshots: snapshots,
    });
    expect(r1.rateType).toBe('OPERATION_CONFIRMED_RATE');
    expect(r1.rate).toBe(10.70);

    // Tier 2: NBT_OFFICIAL prior historical (never future 10.95!)
    const r2 = resolveFxRateWithPriority({
      operationDate: '2026-11-15', fromCurrency: 'TJS', toCurrency: 'USD',
      fxSnapshots: snapshots,
    });
    expect(r2.rateType).toBe('NBT_OFFICIAL');
    expect(r2.rate).toBe(10.65);
    expect(r2.warning).toBe('USED_PRIOR_HISTORICAL_RATE:2026-11-01');

    // Missing FX rate for earlier date -> resolved=false + warning
    const r3 = resolveFxRateWithPriority({
      operationDate: '2026-09-01', fromCurrency: 'TJS', toCurrency: 'USD',
      fxSnapshots: snapshots,
    });
    expect(r3.resolved).toBe(false);
    expect(r3.rateType).toBe('MISSING');
    expect(r3.warning).toBe('MISSING_HISTORICAL_FX_RATE_FOR_2026-09-01');
  });

  it('5. Financial Data Adapter (idempotent, read-only, project-isolated, Production stub disabled) & Cost/ROI N/A guard', () => {
    const prodStub = new ProductionCrmFinancialAdapterStub({});
    expect(prodStub.getAdapterInfo().enabled).toBe(false);
    expect(() => prodStub.syncProjectSnapshot()).toThrow(/отключён по умолчанию/);

    const adapter = new SandboxFinancialDataAdapter();
    const s1 = adapter.syncProjectSnapshot({ projectId: 101, allowedProjectIds: [101], idempotencyKey: 'sync-key-1' });
    const s2 = adapter.syncProjectSnapshot({ projectId: 101, allowedProjectIds: [101], idempotencyKey: 'sync-key-1' });
    expect(s1.deduplicated).toBe(false);
    expect(s2.deduplicated).toBe(true);
    expect(adapter.getSyncLog()).toHaveLength(1);

    expect(() => adapter.syncProjectSnapshot({ projectId: 202, allowedProjectIds: [101] })).toThrow(/outside authorized RBAC scope/);

    // ROI model stays N/A without verified cost components
    const roiMissing = evaluateCostAndRoiModel({ recognizedRevenueMinor: 4000000, marketingSpendMinor: 150000 });
    expect(roiMissing.available).toBe(false);
    expect(roiMissing.display).toBe('N/A');
  });

  it('6. Automated 11-point Financial Reconciliation passes with 0 discrepancies on Sandbox fixtures', () => {
    const dataset = buildSyntheticFinancialDataset();
    const analytics = calculateMarketingFinancialAnalytics({
      projectId: 101,
      reportCurrency: 'USD',
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      asOfDate: '2026-12-16',
      dataset,
    });

    const recon = runFinancialReconciliation({
      crmGroundTruth: {
        activeContractValueMinor: 13800000,
        commercialApartmentsSold: 4,
        cashCollectedMinor: 5900000,
        barterOffsetMinor: 3000000,
        receivablesMinor: 4900000,
        overdueDebtMinor: 150000,
        refundsMinor: 500000,
        terminatedContractsCount: 1,
        adSpendMinor: 150000,
      },
      analyticsResult: analytics,
    });

    expect(recon.passed).toBe(true);
    expect(recon.totalChecks).toBe(11);
    expect(recon.discrepanciesCount).toBe(0);
  });
});
