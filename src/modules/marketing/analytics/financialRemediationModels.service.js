/**
 * M05.4.3 — Financial Data Quality Remediation Models (R02–R06).
 * Strictly isolated in Marketing Sandbox. Zero Production writes.
 */

// R03 — Exact 10 standardized acquisition subsources (preserves legacy deals.sales_source & marketer commission rules)
export const ATTRIBUTION_SUBSOURCES = Object.freeze({
  DIRECT: 'DIRECT',
  PAID_META: 'PAID_META',
  ORGANIC_INSTAGRAM: 'ORGANIC_INSTAGRAM',
  ORGANIC_FACEBOOK: 'ORGANIC_FACEBOOK',
  WHATSAPP: 'WHATSAPP',
  TELEGRAM: 'TELEGRAM',
  REFERRAL: 'REFERRAL',
  EXTERNAL_MARKETER: 'EXTERNAL_MARKETER',
  OTHER: 'OTHER',
  UNKNOWN: 'UNKNOWN',
});

/**
 * R02 — Non-overlapping accounting decomposition separating:
 *   1) Contractual obligations (SIGNED vs RESERVED separated; non-overlapping scheduled down payments)
 *   2) Actual cash payments (PKO vs schedule_paid vs PAID-line overpayments)
 *   3) Clean accounting receivables (excluding CANCELLED schedule rows)
 * Never treats mathematical residual = 0 as proof of accounting correctness.
 */
export function decomposeContractScheduleCashAccounting({
  signedInstallmentFinalMinor = 0,
  signedInstallmentDownPaymentMinor = 0,
  signedPartialBarterFinalMinor = 0,
  signedPartialBarterDownPaymentMinor = 0,
  signedPartialBarterAmountMinor = 0,
  signedFullFinalMinor = 0,
  signedFullDownPaymentMinor = 0,
  reservedFullFinalMinor = 0,
  rawSchedulePlannedMinor = 0,
  cancelledSchedulePlannedMinor = 0,
  schedulePaidMinor = 0,
  paidLineOverpaymentMinor = 0,
  rawScheduleReceivablesMinor = 0,
  cancelledScheduleReceivablesMinor = 0,
  cashCollectedPkoMinor = 0,
}) {
  const totalActiveContractsMinor =
    signedInstallmentFinalMinor +
    signedPartialBarterFinalMinor +
    signedFullFinalMinor +
    reservedFullFinalMinor;

  const signedCommercialObligationsMinor =
    signedInstallmentFinalMinor + signedPartialBarterFinalMinor + signedFullFinalMinor;

  // Non-overlapping components excluded from installment schedules:
  // signedFullDownPaymentMinor is INSIDE signedFullFinalMinor, so it MUST NOT be added twice!
  const scheduledDealsDownPaymentMinor =
    signedInstallmentDownPaymentMinor + signedPartialBarterDownPaymentMinor;
  const nonScheduledDealsFinalMinor = signedFullFinalMinor + reservedFullFinalMinor;
  const expectedContractMinusCleanScheduleMinor =
    scheduledDealsDownPaymentMinor + nonScheduledDealsFinalMinor;

  const cleanSchedulePlannedMinor = rawSchedulePlannedMinor - cancelledSchedulePlannedMinor;
  const actualContractMinusCleanScheduleMinor =
    totalActiveContractsMinor - cleanSchedulePlannedMinor;
  const scheduleStructureRoundingDiffMinor =
    actualContractMinusCleanScheduleMinor - expectedContractMinusCleanScheduleMinor;

  const cleanReceivablesMinor = rawScheduleReceivablesMinor - cancelledScheduleReceivablesMinor;
  const pkoMinusSchedulePaidMinor = cashCollectedPkoMinor - schedulePaidMinor;

  const auditFlags = [];
  if (signedFullDownPaymentMinor > 0) {
    auditFlags.push('OVERLAP_PREVENTED_SIGNED_FULL_DOWN_PAYMENT');
  }
  if (cancelledScheduleReceivablesMinor > 0) {
    auditFlags.push('CANCELLED_SCHEDULE_ROWS_EXCLUDED');
  }
  if (paidLineOverpaymentMinor > 0) {
    auditFlags.push('PAID_SCHEDULE_LINE_OVERPAYMENT_REQUIRES_FINANCE_REVIEW');
  }
  if (reservedFullFinalMinor > 0) {
    auditFlags.push('RESERVED_DEALS_SEPARATED_FROM_SIGNED_OBLIGATIONS');
  }
  if (cashCollectedPkoMinor === 0 && scheduledDealsDownPaymentMinor > 0) {
    auditFlags.push('DOWN_PAYMENT_WITHOUT_ACTIVE_PKO_REQUIRES_FINANCE_REVIEW');
  }

  return {
    obligations: {
      totalActiveContractsMinor,
      signedCommercialObligationsMinor,
      reservedPipelineMinor: reservedFullFinalMinor,
      scheduledDealsDownPaymentMinor,
      signedFullDownPaymentOverlapRemovedMinor: signedFullDownPaymentMinor,
      barterContractOffsetMinor: signedPartialBarterAmountMinor,
    },
    schedules: {
      rawSchedulePlannedMinor,
      cancelledSchedulePlannedMinor,
      cleanSchedulePlannedMinor,
      expectedContractMinusCleanScheduleMinor,
      actualContractMinusCleanScheduleMinor,
      scheduleStructureRoundingDiffMinor,
      cleanReceivablesMinor,
      paidLineOverpaymentMinor,
    },
    cash: {
      cashCollectedPkoMinor,
      schedulePaidMinor,
      pkoMinusSchedulePaidMinor,
    },
    accountingCorrectnessProven: false, // Mathematical decomposition alone never proves accounting correctness
    auditFlags,
  };
}

/**
 * R03 — Marketing Attribution Subsource Resolver.
 * Preserves legacy deals.sales_source and marketer commissions untouched.
 * NEVER assigns historical deals to PAID_META without explicit verified ad evidence.
 */
export function resolveMarketingAttributionSubsource({
  legacySalesSource = null,
  verifiedSubsource = null,
  campaignId = null,
  adsetId = null,
  adId = null,
  leadId = null,
  dealId = null,
}) {
  const legacy = String(legacySalesSource || '').trim().toUpperCase();
  const explicit = String(verifiedSubsource || '').trim().toUpperCase();

  let subsource = ATTRIBUTION_SUBSOURCES.UNKNOWN;
  let paidMetaVerified = false;

  if (explicit && Object.values(ATTRIBUTION_SUBSOURCES).includes(explicit)) {
    if (explicit === ATTRIBUTION_SUBSOURCES.PAID_META) {
      // PAID_META requires verifiable campaign/ad/lead linkage
      if (campaignId || adId || leadId) {
        subsource = ATTRIBUTION_SUBSOURCES.PAID_META;
        paidMetaVerified = true;
      } else {
        subsource = ATTRIBUTION_SUBSOURCES.UNKNOWN;
      }
    } else {
      subsource = explicit;
    }
  } else if (legacy === 'DIRECT' || legacy === 'WALK_IN' || legacy === 'PHONE') {
    subsource = ATTRIBUTION_SUBSOURCES.DIRECT;
  } else if (legacy === 'MARKETER') {
    // Historical MARKETER deals MUST NOT be blindly attributed to PAID_META!
    subsource = ATTRIBUTION_SUBSOURCES.EXTERNAL_MARKETER;
  } else if (legacy === 'REFERRAL') {
    subsource = ATTRIBUTION_SUBSOURCES.REFERRAL;
  } else if (legacy === 'WHATSAPP') {
    subsource = ATTRIBUTION_SUBSOURCES.WHATSAPP;
  } else if (legacy === 'TELEGRAM') {
    subsource = ATTRIBUTION_SUBSOURCES.TELEGRAM;
  } else if (legacy === 'OTHER') {
    subsource = ATTRIBUTION_SUBSOURCES.OTHER;
  }

  return {
    dealId,
    leadId,
    legacySalesSource: legacy || 'UNSPECIFIED',
    subsource,
    paidMetaVerified,
    metaLinkage: paidMetaVerified ? { campaignId, adsetId, adId } : null,
    commissionRuleImpact: 'NONE_LEGACY_SALES_SOURCE_PRESERVED',
  };
}

/**
 * R04 — 6-Component Barter Accounting Model (strictly zero double-counting of cash).
 */
export function evaluateBarterLedger(entries = []) {
  let acceptedAssetValueMinor = 0;
  let realizationSalePriceMinor = 0;
  let actualCashReceivedMinor = 0;
  let buyerAssetReceivableMinor = 0;
  let realizationGainLossMinor = 0;
  let excludedInternalTransfersMinor = 0;

  for (const e of entries) {
    if (e.operationType === 'INTERNAL_TRANSFER') {
      excludedInternalTransfersMinor += Math.abs(Math.round(Number(e.amountMinor || 0)));
      continue;
    }
    const accepted = Math.round(Number(e.acceptedAssetValueMinor || 0));
    const realized = e.status === 'REALIZED' ? Math.round(Number(e.realizationSalePriceMinor || 0)) : 0;
    const cash = e.status === 'REALIZED' ? Math.round(Number(e.actualCashReceivedMinor || 0)) : 0;
    const receivable = e.status === 'REALIZED' ? Math.max(0, realized - cash) : 0;
    const gainLoss = e.status === 'REALIZED' ? (realized - accepted) : 0;

    acceptedAssetValueMinor += accepted;
    realizationSalePriceMinor += realized;
    actualCashReceivedMinor += cash;
    buyerAssetReceivableMinor += receivable;
    realizationGainLossMinor += gainLoss;
  }

  return {
    acceptedAssetValueMinor,
    realizationSalePriceMinor,
    actualCashReceivedMinor,
    buyerAssetReceivableMinor,
    realizationGainLossMinor,
    excludedInternalTransfersMinor,
    // Cash eligible for Cash ROAS is ONLY actualCashReceivedMinor (never acceptedAssetValueMinor + cash!)
    cashEligibleForCashRoasMinor: actualCashReceivedMinor,
  };
}

/**
 * R05 — 7-Field Resettlement & Compensation Model (compensation excluded from marketing revenue).
 */
export function evaluateResettlementLedger(cases = []) {
  let oldHousingAreaM2x100 = 0;
  let providedAreaM2x100 = 0;
  let compensationAreaM2x100 = 0;
  let paidExtraAreaM2x100 = 0;
  let repairAndRentCompensationMinor = 0;
  let actualExtraPaymentsMinor = 0;
  let remainingExtraDebtMinor = 0;
  let marketingEligibleExtraRevenueMinor = 0;

  for (const c of cases) {
    const oldArea = Math.round(Number(c.oldHousingAreaM2x100 || 0));
    const provArea = Math.round(Number(c.providedAreaM2x100 || 0));
    const compArea = Math.round(Number(c.compensationAreaM2x100 || 0));
    const paidArea = Math.max(0, provArea - compArea);
    const repairRent = Math.round(Number(c.repairAndRentCompensationMinor || 0));
    const extraContract = paidArea > 0 ? Math.round(Number(c.extraAreaContractMinor || 0)) : 0;
    const extraPaid = paidArea > 0 ? Math.round(Number(c.actualExtraPaymentsMinor || 0)) : 0;
    const extraDebt = Math.max(0, extraContract - extraPaid);

    oldHousingAreaM2x100 += oldArea;
    providedAreaM2x100 += provArea;
    compensationAreaM2x100 += compArea;
    paidExtraAreaM2x100 += paidArea;
    repairAndRentCompensationMinor += repairRent;
    actualExtraPaymentsMinor += extraPaid;
    remainingExtraDebtMinor += extraDebt;
    marketingEligibleExtraRevenueMinor += extraContract;
  }

  return {
    oldHousingAreaM2x100,
    providedAreaM2x100,
    compensationAreaM2x100,
    paidExtraAreaM2x100,
    repairAndRentCompensationMinor,
    actualExtraPaymentsMinor,
    remainingExtraDebtMinor,
    compensationExcludedFromMarketingRevenue: true,
    marketingEligibleExtraRevenueMinor,
  };
}

/**
 * R06 — Strict Verified Cost & ROI Model (NEVER fabricates norms; returns ROI = 'N/A' without verified cost).
 */
export function evaluateVerifiedCostAndRoi({
  recognizedRevenueMinor = 0,
  verifiedConstructionCostMinor = null,
  verifiedMarketingSpendMinor = null,
  verifiedDirectOverheadMinor = 0,
  costVerifiedByFinance = false,
}) {
  if (
    !costVerifiedByFinance ||
    verifiedConstructionCostMinor === null ||
    verifiedMarketingSpendMinor === null ||
    !Number.isFinite(Number(verifiedConstructionCostMinor)) ||
    !Number.isFinite(Number(verifiedMarketingSpendMinor)) ||
    Number(verifiedMarketingSpendMinor) <= 0
  ) {
    return {
      roiAvailable: false,
      roiDisplay: 'N/A',
      roiPercent: null,
      reason: 'MISSING_VERIFIED_COST_AND_MARKETING_SPEND',
    };
  }

  const totalCostMinor =
    Math.round(Number(verifiedConstructionCostMinor)) +
    Math.round(Number(verifiedMarketingSpendMinor)) +
    Math.round(Number(verifiedDirectOverheadMinor || 0));
  const netProfitMinor = Math.round(Number(recognizedRevenueMinor)) - totalCostMinor;
  const roiPercent = Number(((netProfitMinor / Number(verifiedMarketingSpendMinor)) * 100).toFixed(2));

  return {
    roiAvailable: true,
    roiDisplay: `${roiPercent}%`,
    roiPercent,
    totalCostMinor,
    netProfitMinor,
    reason: null,
  };
}
