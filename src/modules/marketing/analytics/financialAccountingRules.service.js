/**
 * M05.3 — Construction Finance Accounting Rules, Historical FX Priority & ROI Cost Model.
 *
 * Enforces TOZON financial invariants:
 * - Barter: separates accepted value, buyer offset, actual realization, cash from realization, and gain/loss (NEVER double-counts 100k + 85k!).
 * - Relocation / Compensation: separates total area, compensation area, paid extra area, commercial value, and cash.
 * - Accounting Scopes: isolates AB / VG blocks and excludes INTERNAL_TRANSFER from consolidated cash.
 * - FX Priority: 1. OPERATION_CONFIRMED_RATE -> 2. NBT_OFFICIAL -> 3. SERVICING_BANK -> 4. MANAGEMENT_REPORTING.
 * - ROI: ALWAYS returns 'N/A' until verified cost & profit sources are explicitly provided.
 */

export const FX_RATE_PRIORITY = Object.freeze([
  'OPERATION_CONFIRMED_RATE',
  'NBT_OFFICIAL',
  'SERVICING_BANK',
  'MANAGEMENT_REPORTING',
]);

/**
 * Evaluates barter operations without double-counting accepted asset value and cash realization.
 */
export function evaluateBarterRealization(barterItems = []) {
  let acceptedAssetValueMinor = 0;
  let buyerObligationOffsetMinor = 0;
  let realizedSaleValueMinor = 0;
  let cashCollectedFromRealizationMinor = 0;
  let realizationGainLossMinor = 0;
  let unrealizedAssetValueMinor = 0;

  const details = barterItems.map(item => {
    const accepted = Math.round(Number(item.acceptedAssetValueMinor || 0));
    const offset = Math.round(Number(item.buyerObligationOffsetMinor ?? accepted));
    const isRealized = item.realizationStatus === 'REALIZED';
    const realized = isRealized ? Math.round(Number(item.realizedSaleValueMinor || 0)) : 0;
    const cashReceived = isRealized ? Math.round(Number(item.cashReceivedMinor ?? realized)) : 0;
    const gainLoss = isRealized ? (realized - accepted) : 0;

    acceptedAssetValueMinor += accepted;
    buyerObligationOffsetMinor += offset;
    realizedSaleValueMinor += realized;
    cashCollectedFromRealizationMinor += cashReceived;
    realizationGainLossMinor += gainLoss;
    if (!isRealized) unrealizedAssetValueMinor += accepted;

    return {
      barterId: item.barterId,
      contractId: item.contractId,
      currency: item.currency || 'TJS',
      acceptedAssetValueMinor: accepted,
      buyerObligationOffsetMinor: offset,
      realizationStatus: isRealized ? 'REALIZED' : 'UNREALIZED',
      realizedSaleValueMinor: realized,
      cashCollectedFromRealizationMinor: cashReceived,
      realizationGainLossMinor: gainLoss,
    };
  });

  return {
    acceptedAssetValueMinor,
    buyerObligationOffsetMinor,
    realizedSaleValueMinor,
    cashCollectedFromRealizationMinor,
    realizationGainLossMinor,
    unrealizedAssetValueMinor,
    details,
  };
}

/**
 * Evaluates relocation & compensation units separately from commercial sales.
 */
export function evaluateRelocationCompensation(relocationDeals = []) {
  let totalTransferredAreaM2x100 = 0;
  let compensationAreaM2x100 = 0;
  let paidExtraAreaM2x100 = 0;
  let commercialValueMinor = 0;
  let cashCollectedMinor = 0;
  let pureCompensationUnitsCount = 0;
  let paidRelocationUnitsCount = 0;

  for (const d of relocationDeals) {
    const totalArea = Math.round(Number(d.totalAreaM2x100 || 0));
    const compArea = Math.round(Number(d.compensationAreaM2x100 || 0));
    const paidArea = Math.max(0, totalArea - compArea);
    totalTransferredAreaM2x100 += totalArea;
    compensationAreaM2x100 += compArea;
    paidExtraAreaM2x100 += paidArea;

    if (paidArea === 0) {
      pureCompensationUnitsCount += 1;
    } else {
      paidRelocationUnitsCount += 1;
      commercialValueMinor += Math.max(0, Math.round(Number(d.paidExtraAreaPriceMinor || 0)) - Math.round(Number(d.discountMinor || 0)));
      cashCollectedMinor += Math.round(Number(d.cashCollectedMinor || 0));
    }
  }

  return {
    totalTransferredAreaM2: Number((totalTransferredAreaM2x100 / 100).toFixed(2)),
    compensationAreaM2: Number((compensationAreaM2x100 / 100).toFixed(2)),
    paidExtraAreaM2: Number((paidExtraAreaM2x100 / 100).toFixed(2)),
    pureCompensationUnitsCount,
    paidRelocationUnitsCount,
    commercialValueMinor,
    cashCollectedMinor,
  };
}

/**
 * Isolates accounting scopes (e.g. TOZON PLAZA blocks AB vs VG) and excludes INTERNAL_TRANSFER from consolidated cash.
 */
export function evaluateAccountingScopesAndTransfers({
  cashOperations = [],
  cashTransfers = [],
  accountingScope = 'ALL',
}) {
  const scopeFilter = String(accountingScope || 'ALL').toUpperCase();
  const byScope = {};
  let consolidatedCustomerCashMinor = 0;
  let excludedInternalTransfersMinor = 0;

  for (const op of cashOperations) {
    const sc = String(op.accountingScope || 'DEFAULT').toUpperCase();
    if (scopeFilter !== 'ALL' && sc !== scopeFilter) continue;
    if (op.operationType === 'INTERNAL_TRANSFER') {
      excludedInternalTransfersMinor += Math.abs(Math.round(Number(op.amountMinor || 0)));
      continue;
    }
    const amt = Math.round(Number(op.amountMinor || 0));
    byScope[sc] = (byScope[sc] || 0) + amt;
    consolidatedCustomerCashMinor += amt;
  }

  for (const tr of cashTransfers) {
    if (tr.status === 'VOIDED') continue;
    excludedInternalTransfersMinor += Math.abs(Math.round(Number(tr.amountMinor || 0)));
  }

  return {
    accountingScope: scopeFilter,
    consolidatedCustomerCashMinor,
    excludedInternalTransfersMinor,
    byScope,
  };
}

/**
 * Resolves historical FX rate strictly by 4-tier priority without ever substituting current rate.
 */
export function resolveFxRateWithPriority({
  operationDate,
  fromCurrency,
  toCurrency,
  operationConfirmedRate = null,
  fxSnapshots = [],
}) {
  if (fromCurrency === toCurrency) {
    return {
      resolved: true,
      rate: 1,
      rateType: 'NATIVE_CURRENCY',
      rateDate: String(operationDate || '').slice(0, 10),
      warning: null,
    };
  }
  const opDay = String(operationDate || '').slice(0, 10);

  // Priority 1: Confirmed rate captured on the original financial operation
  if (Number.isFinite(Number(operationConfirmedRate)) && Number(operationConfirmedRate) > 0) {
    return {
      resolved: true,
      rate: Number(operationConfirmedRate),
      rateType: 'OPERATION_CONFIRMED_RATE',
      rateDate: opDay,
      warning: null,
    };
  }

  // Priority 2..4: Exact date or prior historical snapshot in strict source priority order (NEVER future/current rate!)
  for (const sourceType of FX_RATE_PRIORITY.slice(1)) {
    const matching = fxSnapshots
      .filter(s => s.rateType === sourceType && s.rateDate <= opDay)
      .sort((a, b) => (a.rateDate < b.rateDate ? 1 : -1));
    if (matching.length > 0 && Number(matching[0].usdToTjsRate) > 0) {
      const exact = matching[0].rateDate === opDay;
      return {
        resolved: true,
        rate: Number(matching[0].usdToTjsRate),
        rateType: sourceType,
        rateDate: matching[0].rateDate,
        warning: exact ? null : `USED_PRIOR_HISTORICAL_RATE:${matching[0].rateDate}`,
      };
    }
  }

  return {
    resolved: false,
    rate: null,
    rateType: 'MISSING',
    rateDate: null,
    warning: `MISSING_HISTORICAL_FX_RATE_FOR_${opDay}`,
  };
}

/**
 * Future Cost & ROI Model (strictly returns N/A unless verified construction cost & expenses are provided).
 */
export function evaluateCostAndRoiModel({
  recognizedRevenueMinor = 0,
  marketingSpendMinor = 0,
  costComponents = null,
}) {
  const requiredVerified = Boolean(
    costComponents
    && costComponents.verified === true
    && Number.isFinite(Number(costComponents.constructionCostMinor))
    && Number.isFinite(Number(costComponents.directExpensesMinor))
    && Number.isFinite(Number(costComponents.allocatedOverheadMinor))
    && Number.isFinite(Number(costComponents.commissionsMinor)),
  );

  if (!requiredVerified) {
    return {
      available: false,
      roiPercent: null,
      display: 'N/A',
      unavailableReason: 'MISSING_VERIFIED_CONSTRUCTION_COST_AND_OVERHEAD_DATA',
      modelComponents: [
        'constructionCostMinor',
        'directExpensesMinor',
        'allocatedOverheadMinor',
        'marketingSpendMinor',
        'commissionsMinor',
      ],
    };
  }

  const totalCostMinor = Math.round(Number(costComponents.constructionCostMinor))
    + Math.round(Number(costComponents.directExpensesMinor))
    + Math.round(Number(costComponents.allocatedOverheadMinor))
    + Math.round(Number(costComponents.commissionsMinor))
    + Math.round(Number(marketingSpendMinor));

  const netFinancialResultMinor = Math.round(Number(recognizedRevenueMinor)) - totalCostMinor;
  if (marketingSpendMinor <= 0) {
    return {
      available: false,
      roiPercent: null,
      display: 'N/A',
      unavailableReason: 'ZERO_MARKETING_SPEND',
      totalCostMinor,
      netFinancialResultMinor,
    };
  }

  const roiPercent = Number(((netFinancialResultMinor / marketingSpendMinor) * 100).toFixed(2));
  return {
    available: true,
    roiPercent,
    display: `${roiPercent}%`,
    unavailableReason: null,
    totalCostMinor,
    netFinancialResultMinor,
  };
}
