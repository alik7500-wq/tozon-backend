import { describe, expect, it } from 'vitest';
import {
  evaluateAccountingScopesAndTransfers,
  evaluateBarterRealization,
  evaluateCostAndRoiModel,
  evaluateRelocationCompensation,
  resolveFxRateWithPriority,
} from '../analytics/financialAccountingRules.service.js';
import { calculateMarketingFinancialAnalytics } from '../analytics/financialAnalytics.service.js';
import { ATTRIBUTION_MODELS, NA_VALUE, REPORT_MODES } from '../analytics/financialMetrics.constants.js';
import { buildSyntheticFinancialDataset } from '../analytics/syntheticFinancial.fixtures.js';

/**
 * M05.4.2-PREP — Purely SYNTHETIC reconciliation & edge-case suite.
 * NEVER represents real Production CRM financial figures.
 */
function decomposeContourArithmeticGap({
  activeContractValueMinor,
  cashCollectedMinor,
  barterAmountMinor,
  receivablesMinor,
  schedulePaidWithoutPkoMinor = 0,
  dealsWithoutScheduleMinor = 0,
  barterAlreadyDeductedFromScheduleMinor = 0,
}) {
  const rawGapMinor =
    activeContractValueMinor - (cashCollectedMinor + barterAmountMinor + receivablesMinor);
  // If barter was already deducted from schedule (so receivables already exclude barter),
  // subtracting barterAmountMinor again would double-count barter -> adjust by +barterAlreadyDeductedFromScheduleMinor
  const unexplainedGapMinor =
    rawGapMinor -
    schedulePaidWithoutPkoMinor -
    dealsWithoutScheduleMinor +
    barterAlreadyDeductedFromScheduleMinor;

  return {
    SYNTHETIC_ONLY: true,
    rawGapMinor,
    unexplainedGapMinor,
    barterDoubleCountDetected: barterAlreadyDeductedFromScheduleMinor > 0 && rawGapMinor < 0,
  };
}

describe('M05.4.2-PREP — Synthetic Financial Reconciliation & Edge-Case Verification', () => {
  it('1. isolates CONTOUR_AB (project 3) and CONTOUR_VG (project 4) with zero cross-contour leakage & handles 0-PKO VG contour cleanly', () => {
    const scopeCheck = evaluateAccountingScopesAndTransfers({
      cashOperations: [
        { id: 'p_ab_1', projectId: 3, accountingScope: 'AB', operationType: 'CUSTOMER_PKO', amountMinor: 62556497 },
        { id: 'p_vg_int', projectId: 4, accountingScope: 'VG', operationType: 'INTERNAL_TRANSFER', amountMinor: 500000 },
        { id: 'p_ab_int', projectId: 3, accountingScope: 'AB', operationType: 'INTERNAL_TRANSFER', amountMinor: 900000 },
      ],
    });

    expect(scopeCheck.byScope.AB).toBe(62556497);
    expect(scopeCheck.byScope.VG || 0).toBe(0); // 0 PKO in VG — internal transfer excluded!
    expect(scopeCheck.excludedInternalTransfersMinor).toBe(1400000);
    expect(scopeCheck.consolidatedCustomerCashMinor).toBe(62556497);
  });

  it('2. decomposes synthetic AB/VG arithmetic gaps (historical paid balance, no-schedule deals) and prevents barter double-counting', () => {
    // Synthetic AB-like scenario: gap explained by historical paid schedule balance + full-payment deal without schedule
    const abGap = decomposeContourArithmeticGap({
      activeContractValueMinor: 10000000, // $100,000
      cashCollectedMinor: 2000000,        // $20,000 PKO
      barterAmountMinor: 1000000,         // $10,000 barter
      receivablesMinor: 5500000,          // $55,000 receivables
      schedulePaidWithoutPkoMinor: 1000000, // $10,000 opening paid balance before CRM
      dealsWithoutScheduleMinor: 500000,    // $5,000 reserved/full-payment without schedule rows
    });
    expect(abGap.rawGapMinor).toBe(1500000);
    expect(abGap.unexplainedGapMinor).toBe(0);

    // Synthetic VG-like scenario: 0 PKO, opening paid balance in schedule explains full $5,411.26 gap
    const vgGap = decomposeContourArithmeticGap({
      activeContractValueMinor: 10088800,
      cashCollectedMinor: 0,
      barterAmountMinor: 0,
      receivablesMinor: 9547674,
      schedulePaidWithoutPkoMinor: 541126,
    });
    expect(vgGap.rawGapMinor).toBe(541126);
    expect(vgGap.unexplainedGapMinor).toBe(0);

    // Synthetic barter double-count guard: barter $10k already deducted from schedule -> must NOT be subtracted twice
    const barterCheck = decomposeContourArithmeticGap({
      activeContractValueMinor: 5000000,
      cashCollectedMinor: 1000000,
      barterAmountMinor: 1000000,
      receivablesMinor: 4000000, // if schedule wasn't reduced vs reduced:
      barterAlreadyDeductedFromScheduleMinor: 1000000,
    });
    expect(barterCheck.rawGapMinor).toBe(-1000000);
    expect(barterCheck.barterDoubleCountDetected).toBe(true);
    expect(barterCheck.unexplainedGapMinor).toBe(0);
  });

  it('3. verifies barter 5-part realization, relocation area split, 4-tier historical FX & strict ROI N/A', () => {
    const barter = evaluateBarterRealization([
      {
        barterId: 'B-SYNTH-1',
        contractId: 'K-SYNTH-4',
        acceptedAssetValueMinor: 10000000,
        buyerObligationOffsetMinor: 10000000,
        realizationStatus: 'REALIZED',
        realizedSaleValueMinor: 8500000,
        cashReceivedMinor: 8500000,
      },
    ]);
    expect(barter.cashCollectedFromRealizationMinor).toBe(8500000);
    expect(barter.realizationGainLossMinor).toBe(-1500000);

    const reloc = evaluateRelocationCompensation([
      {
        totalAreaM2x100: 9000,
        compensationAreaM2x100: 7000,
        paidExtraAreaPriceMinor: 1200000,
        cashCollectedMinor: 400000,
      },
    ]);
    expect(reloc.paidExtraAreaM2).toBe(20);
    expect(reloc.commercialValueMinor).toBe(1200000);

    const fxMissing = resolveFxRateWithPriority({
      operationDate: '2026-08-01',
      fromCurrency: 'TJS',
      toCurrency: 'USD',
      operationConfirmedRate: null,
      fxSnapshots: [],
    });
    expect(fxMissing.resolved).toBe(false);
    expect(fxMissing.rate).toBeNull(); // NEVER substitutes current rate!

    const roiNoCost = evaluateCostAndRoiModel({
      recognizedRevenueMinor: 4000000,
      marketingSpendMinor: 150000,
      costComponents: null,
    });
    expect(roiNoCost.available).toBe(false);
    expect(roiNoCost.display).toBe('N/A');
  });

  it('4. verifies zero double-counting in First/Last Touch attribution, CAC, 3 separated ROAS ratios & strict ROI N/A on synthetic fixtures', () => {
    const dataset = buildSyntheticFinancialDataset();
    const firstTouch = calculateMarketingFinancialAnalytics({
      projectId: 101,
      allowedProjectIds: [101],
      reportCurrency: 'USD',
      reportMode: REPORT_MODES.OPERATIONAL_PERIOD,
      attributionModel: ATTRIBUTION_MODELS.FIRST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      asOfDate: '2026-12-17',
      dataset,
    });
    const lastTouch = calculateMarketingFinancialAnalytics({
      projectId: 101,
      allowedProjectIds: [101],
      reportCurrency: 'USD',
      reportMode: REPORT_MODES.OPERATIONAL_PERIOD,
      attributionModel: ATTRIBUTION_MODELS.LAST_TOUCH,
      periodFrom: '2026-11-01T00:00:00Z',
      periodTo: '2026-11-30T23:59:59Z',
      asOfDate: '2026-12-17',
      dataset,
    });

    expect(firstTouch.meta.isSyntheticFixture).toBe(true);
    // Total contract value & cash collected MUST be identical between First Touch & Last Touch (0 double counting!)
    expect(firstTouch.metrics.activeContractValueMinor).toBe(lastTouch.metrics.activeContractValueMinor);
    expect(firstTouch.metrics.cashCollectedMinor).toBe(lastTouch.metrics.cashCollectedMinor);
    expect(firstTouch.metrics.cac.minor).toBe(75000);
    expect(firstTouch.metrics.roas.contractValueToAdSpend.value).toBe(92);
    expect(firstTouch.metrics.roas.cashCollectedToAdSpend.value).toBe(39.3333);
    expect(firstTouch.metrics.roas.recognizedRevenueToAdSpend.value).toBe(26.6667);
    expect(firstTouch.metrics.roi.available).toBe(false);
    expect(firstTouch.metrics.roi.display).toBe(NA_VALUE);
  });
});
