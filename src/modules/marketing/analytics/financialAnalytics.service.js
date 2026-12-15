import {
  ATTRIBUTION_MODELS,
  CONTRACT_KINDS,
  CONTRACT_STATUSES,
  DEFAULT_TEST_EXCLUSIONS,
  LEAD_STAGES,
  NA_VALUE,
  PAYMENT_STATUSES,
  PAYMENT_TYPES,
  REPORT_MODES,
  convertMinorAmount,
  isTestAnalyticsRecord,
  safeDivideMinor,
  safeDivideRatio,
} from './financialMetrics.constants.js';
import { resolveEntityAttribution } from './financialAttribution.engine.js';

function inDateRange(isoDate, fromIso, toIso) {
  if (!isoDate) return false;
  const ts = Date.parse(isoDate);
  if (!Number.isFinite(ts)) return false;
  if (fromIso && ts < Date.parse(fromIso)) return false;
  if (toIso && ts > Date.parse(toIso)) return false;
  return true;
}

function getHistoricalUsdToTjsRate(dateIso, fxRates = []) {
  if (!dateIso || !fxRates.length) return null;
  const targetDay = String(dateIso).slice(0, 10);
  const exact = fxRates.find(r => r.rateDate === targetDay);
  if (exact) return Number(exact.usdToTjsRate);
  // Fallback to latest historical rate on or before targetDay (never future rate)
  const prior = fxRates
    .filter(r => r.rateDate <= targetDay)
    .sort((a, b) => (a.rateDate < b.rateDate ? 1 : -1));
  return prior.length ? Number(prior[0].usdToTjsRate) : null;
}

function computeCommercialContractValueMinor(contract) {
  if (contract.contractKind === CONTRACT_KINDS.COMPENSATION_UNIT) {
    // Non-commercial compensation unit: 0 commercial value unless explicit paid relocation area
    return 0;
  }
  if (contract.contractKind === CONTRACT_KINDS.RELOCATION_WITH_PAID_AREA) {
    const paidAreaGross = Math.round(Number(contract.paidExtraAreaPriceMinor || 0));
    const discount = Math.round(Number(contract.discountMinor || 0));
    return Math.max(0, paidAreaGross - discount);
  }
  const listPrice = Math.round(Number(contract.listPriceMinor || 0));
  const discount = Math.round(Number(contract.discountMinor || 0));
  return Math.max(0, listPrice - discount);
}

/**
 * M05.1 — Core Financial Analytics Calculator (Project-isolated, Zero-PII, Integer Minor Units).
 */
export function calculateMarketingFinancialAnalytics({
  projectId,
  allowedProjectIds = null,
  reportCurrency = 'USD',
  reportMode = REPORT_MODES.OPERATIONAL_PERIOD,
  attributionModel = ATTRIBUTION_MODELS.FIRST_TOUCH,
  periodFrom = null,
  periodTo = null,
  asOfDate = '2026-12-16',
  dataset,
  exclusions = DEFAULT_TEST_EXCLUSIONS,
}) {
  const targetProjectId = Number(projectId);
  if (!Number.isInteger(targetProjectId) || targetProjectId <= 0) {
    throw new Error('Valid projectId is required for financial analytics');
  }
  if (Array.isArray(allowedProjectIds) && !allowedProjectIds.map(Number).includes(targetProjectId)) {
    const err = new Error(`Access denied to projectId=${targetProjectId}`);
    err.code = 'MARKETING_PROJECT_FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }

  const fxRates = dataset.fxRates || [];
  const toReportMinor = (amountMinor, currency, operationDateIso) => {
    if (currency === reportCurrency) return Math.round(Number(amountMinor || 0));
    const rate = getHistoricalUsdToTjsRate(operationDateIso, fxRates);
    return convertMinorAmount({
      amountMinor,
      fromCurrency: currency,
      toCurrency: reportCurrency,
      usdToTjsRate: rate,
    });
  };

  // 1. Strict project isolation + deterministic test/synthetic/MOCK/E2E exclusion (never deletes records)
  const rawProjectLeads = (dataset.leads || []).filter(l => Number(l.projectId) === targetProjectId);
  let excludedTestLeads = 0;
  const cleanProjectLeads = [];
  const excludedLeadIds = new Set();
  const excludedClientIds = new Set();

  for (const lead of rawProjectLeads) {
    if (isTestAnalyticsRecord(lead, exclusions)) {
      excludedTestLeads += 1;
      excludedLeadIds.add(String(lead.leadId));
      if (lead.isSyntheticClient) excludedClientIds.add(String(lead.clientId));
    } else {
      cleanProjectLeads.push(lead);
    }
  }

  const rawProjectContracts = (dataset.contracts || []).filter(c => Number(c.projectId) === targetProjectId);
  let excludedTestContracts = 0;
  const cleanProjectContracts = [];
  const excludedContractIds = new Set();
  for (const c of rawProjectContracts) {
    if (isTestAnalyticsRecord(c, exclusions) || excludedClientIds.has(String(c.clientId))) {
      excludedTestContracts += 1;
      excludedContractIds.add(String(c.contractId));
    } else {
      cleanProjectContracts.push(c);
    }
  }

  const rawProjectPayments = (dataset.payments || []).filter(p => Number(p.projectId) === targetProjectId);
  let excludedTestPayments = 0;
  const cleanProjectPayments = [];
  for (const p of rawProjectPayments) {
    if (isTestAnalyticsRecord(p, exclusions) || excludedContractIds.has(String(p.contractId))) {
      excludedTestPayments += 1;
    } else {
      cleanProjectPayments.push(p);
    }
  }

  // 2. Ad Spend in target period (strictly project-isolated)
  const projectSpends = (dataset.adSpends || [])
    .filter(s => Number(s.projectId) === targetProjectId)
    .filter(s => !isTestAnalyticsRecord(s, exclusions))
    .filter(s => inDateRange(s.date, periodFrom, periodTo));

  let adSpendMinor = 0;
  const campaignSpendMap = new Map();
  for (const s of projectSpends) {
    const converted = toReportMinor(s.amountMinor, s.currency, s.date);
    adSpendMinor += converted;
    const key = s.campaignId || 'UNKNOWN';
    campaignSpendMap.set(key, (campaignSpendMap.get(key) || 0) + converted);
  }

  // 3. Leads in period (deduplicated by unique clientId for Unique Leads count)
  const periodLeads = cleanProjectLeads.filter(l => inDateRange(l.createdAt, periodFrom, periodTo));
  const uniqueClientIdsInPeriod = new Set(periodLeads.map(l => String(l.clientId)));
  const uniqueLeadsCount = uniqueClientIdsInPeriod.size;

  const qualifiedClientIds = new Set(
    periodLeads.filter(l => l.isQualified === true).map(l => String(l.clientId)),
  );
  const qualifiedLeadsCount = qualifiedClientIds.size;

  // Stage counts (highest reached stage per unique client in period)
  const stageRank = Object.fromEntries(LEAD_STAGES.map((s, idx) => [s, idx]));
  const clientMaxStage = new Map();
  for (const l of periodLeads) {
    const cid = String(l.clientId);
    const rank = stageRank[l.stage] ?? 0;
    if (!clientMaxStage.has(cid) || rank > clientMaxStage.get(cid)) {
      clientMaxStage.set(cid, rank);
    }
  }
  const stageCounts = {};
  for (const st of LEAD_STAGES) {
    const reqRank = stageRank[st];
    if (st === 'LOST') {
      stageCounts.LOST = periodLeads.filter(l => l.stage === 'LOST').length;
    } else {
      let cnt = 0;
      for (const r of clientMaxStage.values()) {
        if (r >= reqRank && r !== stageRank.LOST) cnt += 1;
      }
      stageCounts[st] = cnt;
    }
  }

  // 4. Filter contracts & payments by reportMode (OPERATIONAL_PERIOD vs ACQUISITION_COHORT)
  const cohortClientIds = new Set(periodLeads.map(l => String(l.clientId)));
  const selectedContracts = reportMode === REPORT_MODES.ACQUISITION_COHORT
    ? cleanProjectContracts.filter(c => cohortClientIds.has(String(c.clientId)))
    : cleanProjectContracts.filter(c => inDateRange(c.signedAt, periodFrom, periodTo));

  const selectedContractIds = new Set(selectedContracts.map(c => String(c.contractId)));
  const selectedPayments = reportMode === REPORT_MODES.ACQUISITION_COHORT
    ? cleanProjectPayments.filter(p => selectedContractIds.has(String(p.contractId)))
    : cleanProjectPayments.filter(p => inDateRange(p.paymentDate, periodFrom, periodTo));

  // 5. Financial aggregations (strict separation of Contract Value, Recognized Revenue, Cash Collected, Receivables, Overdue)
  let activeContractsCount = 0;
  let terminatedContractsCount = 0;
  let activeContractValueMinor = 0;
  let recognizedRevenueMinor = 0;
  let barterContractValueMinor = 0;
  let compensationUnitsCount = 0;
  const contractedBuyerIds = new Set();

  // Attribution breakdown (guaranteed zero double-counting: every contract & payment lands in exactly 1 bucket)
  const byBucket = new Map();
  const ensureBucket = (key, meta) => {
    if (!byBucket.has(key)) {
      byBucket.set(key, {
        bucketKey: key,
        channel: meta.channel,
        campaignId: meta.campaignId,
        adSpendMinor: meta.campaignId ? (campaignSpendMap.get(meta.campaignId) || 0) : 0,
        activeContractsCount: 0,
        activeContractValueMinor: 0,
        recognizedRevenueMinor: 0,
        cashCollectedMinor: 0,
      });
    }
    return byBucket.get(key);
  };

  const contractAttributionMap = new Map();
  const contractCommercialValueMap = new Map();

  for (const c of selectedContracts) {
    const attr = resolveEntityAttribution({
      clientId: c.clientId,
      dealId: c.dealId,
      contractId: c.contractId,
      contractSignedAt: c.signedAt,
      leads: cleanProjectLeads,
      sourceOverrides: (dataset.sourceOverrides || []).filter(o => Number(o.projectId) === targetProjectId),
      model: attributionModel,
    });
    const bucketKey = attr.campaignId ? `CAMPAIGN:${attr.campaignId}` : `CHANNEL:${attr.channel}`;
    contractAttributionMap.set(String(c.contractId), { bucketKey, attr });
    const bucket = ensureBucket(bucketKey, attr);

    if (c.contractKind === CONTRACT_KINDS.COMPENSATION_UNIT) {
      compensationUnitsCount += 1;
      contractCommercialValueMap.set(String(c.contractId), 0);
      continue;
    }

    const commercialMinor = toReportMinor(computeCommercialContractValueMinor(c), c.currency, c.signedAt);
    contractCommercialValueMap.set(String(c.contractId), commercialMinor);

    if (c.status === CONTRACT_STATUSES.TERMINATED) {
      terminatedContractsCount += 1;
      continue;
    }

    activeContractsCount += 1;
    contractedBuyerIds.add(String(c.clientId));

    if (c.contractKind === CONTRACT_KINDS.BARTER_SETTLEMENT) {
      barterContractValueMinor += commercialMinor;
    }
    activeContractValueMinor += commercialMinor;
    bucket.activeContractsCount += 1;
    bucket.activeContractValueMinor += commercialMinor;

    // Recognized revenue: ONLY explicitly recognized commercial revenue (e.g., COMPLETED/handover milestone)
    if (c.recognizedRevenueMinor !== undefined && c.recognizedRevenueMinor !== null) {
      const recMinor = toReportMinor(c.recognizedRevenueMinor, c.currency, c.recognizedAt || c.signedAt);
      recognizedRevenueMinor += recMinor;
      bucket.recognizedRevenueMinor += recMinor;
    } else if (c.status === CONTRACT_STATUSES.COMPLETED && c.contractKind !== CONTRACT_KINDS.BARTER_SETTLEMENT) {
      recognizedRevenueMinor += commercialMinor;
      bucket.recognizedRevenueMinor += commercialMinor;
    }
  }

  // 6. Cash Collected (strictly POSTED cash inflows minus POSTED refunds; BARTER_OFFSET excluded!)
  let cashCollectedMinor = 0;
  let refundsMinor = 0;
  let barterOffsetMinor = 0;
  const cashPaidByContract = new Map();
  const barterPaidByContract = new Map();

  for (const p of selectedPayments) {
    if (p.status !== PAYMENT_STATUSES.POSTED) continue; // Ignore REVERSED payments
    const converted = toReportMinor(p.amountMinor, p.currency, p.paymentDate);
    const cid = String(p.contractId);

    if (p.paymentType === PAYMENT_TYPES.BARTER_OFFSET) {
      // Barter is NEVER counted as Cash Collected until actual cash is received
      barterOffsetMinor += converted;
      barterPaidByContract.set(cid, (barterPaidByContract.get(cid) || 0) + converted);
      continue;
    }

    const isRefund = p.paymentType === PAYMENT_TYPES.REFUND;
    const signedCash = isRefund ? -Math.abs(converted) : Math.abs(converted);
    if (isRefund) refundsMinor += Math.abs(converted);

    cashCollectedMinor += signedCash;
    cashPaidByContract.set(cid, (cashPaidByContract.get(cid) || 0) + signedCash);

    const mapped = contractAttributionMap.get(cid);
    if (mapped) {
      const bucket = byBucket.get(mapped.bucketKey);
      if (bucket) bucket.cashCollectedMinor += signedCash;
    } else {
      // Payment for a contract signed before operational period: attribute via contract's client
      const fullContract = cleanProjectContracts.find(c => String(c.contractId) === cid);
      const attr = fullContract
        ? resolveEntityAttribution({
          clientId: fullContract.clientId,
          dealId: fullContract.dealId,
          contractId: fullContract.contractId,
          contractSignedAt: fullContract.signedAt,
          leads: cleanProjectLeads,
          sourceOverrides: (dataset.sourceOverrides || []).filter(o => Number(o.projectId) === targetProjectId),
          model: attributionModel,
        })
        : { channel: 'UNKNOWN', campaignId: null };
      const bKey = attr.campaignId ? `CAMPAIGN:${attr.campaignId}` : `CHANNEL:${attr.channel}`;
      const bucket = ensureBucket(bKey, attr);
      bucket.cashCollectedMinor += signedCash;
    }
  }

  // 7. Receivables & Overdue Debt (only for ACTIVE commercial contracts; never mixed with revenue or cash)
  let receivablesMinor = 0;
  let overdueDebtMinor = 0;
  const asOfMs = Date.parse(asOfDate);

  for (const c of selectedContracts) {
    if (c.status !== CONTRACT_STATUSES.ACTIVE) continue;
    if (c.contractKind === CONTRACT_KINDS.COMPENSATION_UNIT) continue;
    const cid = String(c.contractId);
    const contractVal = contractCommercialValueMap.get(cid) || 0;

    // Total cumulative paid across ALL posted payments for this contract (not just current period)
    const allContractPayments = cleanProjectPayments.filter(
      p => String(p.contractId) === cid && p.status === PAYMENT_STATUSES.POSTED,
    );
    let cumSettled = 0;
    for (const p of allContractPayments) {
      const amt = toReportMinor(p.amountMinor, p.currency, p.paymentDate);
      cumSettled += p.paymentType === PAYMENT_TYPES.REFUND ? -Math.abs(amt) : Math.abs(amt);
    }
    receivablesMinor += Math.max(0, contractVal - cumSettled);

    // Overdue debt from payment schedule items past due date
    const schedule = (dataset.paymentSchedules || []).filter(s => String(s.contractId) === cid);
    for (const item of schedule) {
      if (Date.parse(item.dueDate) < asOfMs && item.status !== 'PAID') {
        const planned = toReportMinor(item.plannedAmountMinor, item.currency || c.currency, item.dueDate);
        const paid = toReportMinor(item.paidAmountMinor || 0, item.currency || c.currency, item.dueDate);
        overdueDebtMinor += Math.max(0, planned - paid);
      }
    }
  }

  // 8. Ratios, Unit Economics & Strict ROI Guard
  const cpl = safeDivideMinor(adSpendMinor, uniqueLeadsCount);
  const qualifiedCpl = safeDivideMinor(adSpendMinor, qualifiedLeadsCount);
  const cac = safeDivideMinor(adSpendMinor, contractedBuyerIds.size);
  const contractValueToAdSpend = safeDivideRatio(activeContractValueMinor, adSpendMinor, 4);
  const cashCollectedToAdSpend = safeDivideRatio(cashCollectedMinor, adSpendMinor, 4);
  const recognizedRevenueToAdSpend = safeDivideRatio(recognizedRevenueMinor, adSpendMinor, 4);

  // Strict ROI guard: NEVER substitute Contract Value or Cash Collected for Profit!
  let roi = {
    value: null,
    display: NA_VALUE,
    available: false,
    unavailableReason: 'MISSING_VERIFIED_COST_AND_PROFIT_DATA',
  };
  const costProfile = (dataset.verifiedProjectCosts || []).find(
    cp => Number(cp.projectId) === targetProjectId && cp.verified === true && cp.verifiedNetProfitMinor !== undefined,
  );
  if (costProfile && adSpendMinor > 0) {
    const netProfitMinor = toReportMinor(costProfile.verifiedNetProfitMinor, costProfile.currency, costProfile.asOfDate || asOfDate);
    const roiRatio = safeDivideRatio((netProfitMinor - adSpendMinor) * 100, adSpendMinor, 2);
    roi = {
      value: roiRatio.value,
      display: roiRatio.display,
      available: true,
      unavailableReason: null,
    };
  }

  // Funnel conversion rates
  const funnelConversions = {
    leadToQualified: safeDivideRatio(qualifiedLeadsCount, uniqueLeadsCount, 4),
    qualifiedToMeeting: safeDivideRatio(stageCounts.MEETING || 0, qualifiedLeadsCount, 4),
    meetingToReserved: safeDivideRatio(stageCounts.RESERVED || 0, stageCounts.MEETING || 0, 4),
    reservedToContracted: safeDivideRatio(stageCounts.CONTRACTED || 0, stageCounts.RESERVED || 0, 4),
    leadToContracted: safeDivideRatio(stageCounts.CONTRACTED || 0, uniqueLeadsCount, 4),
  };

  return {
    meta: {
      projectId: targetProjectId,
      reportCurrency,
      reportMode,
      attributionModel,
      periodFrom,
      periodTo,
      asOfDate,
      isSyntheticFixture: Boolean(dataset.SYNTHETIC_FIXTURE_ONLY),
      excludedTestRecords: {
        leads: excludedTestLeads,
        contracts: excludedTestContracts,
        payments: excludedTestPayments,
        total: excludedTestLeads + excludedTestContracts + excludedTestPayments,
      },
    },
    metrics: {
      adSpendMinor,
      uniqueLeadsCount,
      qualifiedLeadsCount,
      cpl,
      qualifiedCpl,
      cac,
      stageCounts,
      funnelConversions,
      activeContractsCount,
      terminatedContractsCount,
      compensationUnitsCount,
      activeContractValueMinor,
      recognizedRevenueMinor,
      cashCollectedMinor,
      refundsMinor,
      barterContractValueMinor,
      barterOffsetMinor,
      receivablesMinor,
      overdueDebtMinor,
      roas: {
        contractValueToAdSpend,
        cashCollectedToAdSpend,
        recognizedRevenueToAdSpend,
      },
      roi,
    },
    attributionBreakdown: Array.from(byBucket.values()),
  };
}
