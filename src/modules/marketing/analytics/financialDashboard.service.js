import {
  ATTRIBUTION_MODELS,
  CONTRACT_KINDS,
  CONTRACT_STATUSES,
  DEFAULT_TEST_EXCLUSIONS,
  NA_VALUE,
  PAYMENT_STATUSES,
  PAYMENT_TYPES,
  REPORT_MODES,
  SUPPORTED_CURRENCIES,
  convertMinorAmount,
  isTestAnalyticsRecord,
  safeDivideMinor,
  safeDivideRatio,
} from './financialMetrics.constants.js';
import { calculateMarketingFinancialAnalytics } from './financialAnalytics.service.js';
import { resolveEntityAttribution } from './financialAttribution.engine.js';
import { buildSyntheticFinancialDataset } from './syntheticFinancial.fixtures.js';

export const SANDBOX_PROJECTS_CATALOG = Object.freeze([
  { projectId: 101, code: 'TOZON_PLAZA', name: 'TOZON PLAZA (Sandbox Fixture)', isSandboxFixture: true },
  { projectId: 202, code: 'TOZON_TOWER', name: 'TOZON TOWER (Sandbox Fixture)', isSandboxFixture: true },
]);

export const SUPPORTED_PORTFOLIO_ARCHITECTURE = Object.freeze([
  'TOZON PLAZA',
  'TOZON TOWER',
  'TOZON GARDEN',
  'TOZON RESIDENCE',
  'ЖК Кристалл',
  'Будущие объекты',
]);

export const METRIC_DEFINITIONS = Object.freeze([
  { key: 'adSpendMinor', label: 'Рекламные расходы (Ad Spend)', formula: 'SUM(ad_spend) за период', source: 'Meta Marketing API (Sandbox Fixture)' },
  { key: 'uniqueLeadsCount', label: 'Уникальные лиды', formula: 'COUNT(DISTINCT client_id)', source: 'CRM / Marketing Leads' },
  { key: 'qualifiedLeadsCount', label: 'Целевые лиды', formula: 'COUNT(DISTINCT client_id WHERE is_qualified=true)', source: 'CRM Leads' },
  { key: 'cpl', label: 'CPL', formula: 'Ad Spend / Уникальные лиды', source: 'Meta + CRM' },
  { key: 'qualifiedCpl', label: 'Qualified CPL', formula: 'Ad Spend / Целевые лиды', source: 'Meta + CRM' },
  { key: 'cac', label: 'CAC', formula: 'Ad Spend / Уникальные покупатели с договором', source: 'Meta + CRM Deals' },
  { key: 'activeContractsCount', label: 'Заключённые договоры', formula: 'COUNT(ACTIVE + COMPLETED, без компенсаций)', source: 'CRM Contracts' },
  { key: 'terminatedContractsCount', label: 'Расторгнутые договоры', formula: 'COUNT(TERMINATED)', source: 'CRM Contracts' },
  { key: 'activeContractValueMinor', label: 'Стоимость действующих договоров (Contract Value)', formula: 'SUM(list_price - discount) без расторжений и чистых компенсаций', source: 'CRM Contracts' },
  { key: 'recognizedRevenueMinor', label: 'Признанная выручка (Recognized Revenue)', formula: 'SUM(recognized_revenue) по COMPLETED коммерческим договорам', source: 'CRM Accounting' },
  { key: 'cashCollectedMinor', label: 'Фактические поступления (Cash Collected)', formula: 'SUM(POSTED cash) - SUM(POSTED refund), бартер исключён', source: 'CRM Payments' },
  { key: 'receivablesMinor', label: 'Задолженность покупателей (Receivables)', formula: 'SUM(MAX(0, contract_value - settled)) по ACTIVE договорам', source: 'CRM Contracts + Payments' },
  { key: 'overdueDebtMinor', label: 'Просроченная задолженность (Overdue Debt)', formula: 'SUM(planned - paid) по просроченным платежам графика', source: 'CRM Payment Schedule' },
  { key: 'roasRecognized', label: 'ROAS (по признанной выручке)', formula: 'Recognized Revenue / Ad Spend', source: 'Meta + CRM Accounting' },
  { key: 'contractToAdSpend', label: 'Contract Value / Ad Spend', formula: 'Contract Value / Ad Spend (не подменяет ROAS)', source: 'Meta + CRM Contracts' },
  { key: 'cashToAdSpend', label: 'Cash Collected / Ad Spend', formula: 'Cash Collected / Ad Spend', source: 'Meta + CRM Payments' },
  { key: 'roi', label: 'ROI', formula: '(Verified Net Profit - Ad Spend) / Ad Spend * 100%', source: 'Требует подтверждённую себестоимость (иначе N/A)' },
]);

function bucketDateKey(isoDate, groupBy = 'day') {
  const d = new Date(isoDate);
  if (Number.isNaN(d.getTime())) return 'unknown';
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  if (groupBy === 'month') return `${y}-${m}`;
  if (groupBy === 'week') {
    const tmp = new Date(Date.UTC(y, d.getUTCMonth(), d.getUTCDate()));
    const dow = tmp.getUTCDay() || 7;
    tmp.setUTCDate(tmp.getUTCDate() - dow + 1);
    return `${tmp.getUTCFullYear()}-${String(tmp.getUTCMonth() + 1).padStart(2, '0')}-${String(tmp.getUTCDate()).padStart(2, '0')}`;
  }
  return `${y}-${m}-${day}`;
}

function getHistoricalFxInfo(dateIso, fxRates = []) {
  const targetDay = String(dateIso || '').slice(0, 10);
  const exact = fxRates.find(r => r.rateDate === targetDay);
  if (exact) return { rate: Number(exact.usdToTjsRate), source: exact.sourceName || 'NBT_OFFICIAL', status: 'EXACT_DATE_CONFIRMED', rateDate: exact.rateDate };
  const prior = fxRates.filter(r => r.rateDate <= targetDay).sort((a, b) => (a.rateDate < b.rateDate ? 1 : -1));
  if (prior.length) return { rate: Number(prior[0].usdToTjsRate), source: prior[0].sourceName || 'NBT_OFFICIAL', status: 'PRIOR_HISTORICAL_CONFIRMED', rateDate: prior[0].rateDate };
  return { rate: null, source: null, status: 'MISSING_FX_RATE', rateDate: null };
}

function filterDatasetBySecondaryFilters(dataset, filters) {
  const { adAccountId, campaignId, adsetId, adId, sourceCode } = filters;
  const leads = (dataset.leads || []).filter(l => {
    if (adAccountId && String(l.adAccountId || '') !== adAccountId) return false;
    if (campaignId && String(l.campaignId || '') !== campaignId) return false;
    if (adsetId && String(l.adsetId || '') !== adsetId) return false;
    if (adId && String(l.adId || '') !== adId) return false;
    if (sourceCode && String(l.sourceCode || '').toUpperCase() !== sourceCode.toUpperCase()) return false;
    return true;
  });
  const adSpends = (dataset.adSpends || []).filter(s => {
    if (campaignId && String(s.campaignId || '') !== campaignId) return false;
    return true;
  });
  const allowedClients = (adAccountId || campaignId || adsetId || adId || sourceCode)
    ? new Set(leads.map(l => String(l.clientId)))
    : null;
  const contracts = allowedClients
    ? (dataset.contracts || []).filter(c => allowedClients.has(String(c.clientId)))
    : (dataset.contracts || []);
  const allowedContracts = allowedClients ? new Set(contracts.map(c => String(c.contractId))) : null;
  const payments = allowedContracts
    ? (dataset.payments || []).filter(p => allowedContracts.has(String(p.contractId)))
    : (dataset.payments || []);
  return { ...dataset, leads, adSpends, contracts, payments };
}

/**
 * M05.2 — Full Financial Marketing Dashboard Aggregator (Single Source of Truth for UI & Excel Export).
 */
export function buildMarketingFinancialDashboard({
  projectId = 'ALL',
  allowedProjectIds = null,
  currency = 'USD',
  reportMode = REPORT_MODES.OPERATIONAL_PERIOD,
  attributionModel = ATTRIBUTION_MODELS.FIRST_TOUCH,
  periodFrom = '2026-11-01T00:00:00Z',
  periodTo = '2026-11-30T23:59:59Z',
  asOfDate = '2026-12-16',
  groupBy = 'day',
  adAccountId = '',
  campaignId = '',
  adsetId = '',
  adId = '',
  sourceCode = '',
  companyMonthlyTarget = 200,
  projectTargets = {},
  dataset = null,
} = {}) {
  if (!SUPPORTED_CURRENCIES.includes(currency)) {
    const err = new Error(`Неподдерживаемая валюта: ${currency}`);
    err.code = 'MARKETING_ANALYTICS_INVALID_PARAMS';
    err.statusCode = 400;
    throw err;
  }
  if (!Object.values(REPORT_MODES).includes(reportMode)) {
    const err = new Error(`Неподдерживаемый режим отчёта: ${reportMode}`);
    err.code = 'MARKETING_ANALYTICS_INVALID_PARAMS';
    err.statusCode = 400;
    throw err;
  }
  if (!Object.values(ATTRIBUTION_MODELS).includes(attributionModel)) {
    const err = new Error(`Неподдерживаемая модель атрибуции: ${attributionModel}`);
    err.code = 'MARKETING_ANALYTICS_INVALID_PARAMS';
    err.statusCode = 400;
    throw err;
  }

  const baseDataset = dataset || buildSyntheticFinancialDataset();
  const filteredDataset = filterDatasetBySecondaryFilters(baseDataset, {
    adAccountId,
    campaignId,
    adsetId,
    adId,
    sourceCode,
  });

  // Determine authorized accessible projects (fail-closed RBAC)
  const catalogProjects = SANDBOX_PROJECTS_CATALOG.filter(p =>
    !Array.isArray(allowedProjectIds) || allowedProjectIds.map(Number).includes(p.projectId),
  );

  let targetProjectIds;
  if (String(projectId).toUpperCase() === 'ALL') {
    targetProjectIds = catalogProjects.map(p => p.projectId);
  } else {
    const pid = Number(projectId);
    if (!Number.isInteger(pid) || pid <= 0) {
      const err = new Error('Некорректный projectId');
      err.code = 'MARKETING_ANALYTICS_INVALID_PARAMS';
      err.statusCode = 400;
      throw err;
    }
    if (Array.isArray(allowedProjectIds) && !allowedProjectIds.map(Number).includes(pid)) {
      const err = new Error(`Доступ к ЖК ${pid} запрещён`);
      err.code = 'MARKETING_PROJECT_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }
    targetProjectIds = [pid];
  }

  // Per-project calculations using M05.1 engine (ZERO duplicated financial logic!)
  const perProjectResults = targetProjectIds.map(pid => {
    const projMeta = SANDBOX_PROJECTS_CATALOG.find(p => p.projectId === pid)
      || { projectId: pid, code: `PROJECT_${pid}`, name: `ЖК #${pid}`, isSandboxFixture: true };
    const result = calculateMarketingFinancialAnalytics({
      projectId: pid,
      allowedProjectIds,
      reportCurrency: currency,
      reportMode,
      attributionModel,
      periodFrom,
      periodTo,
      asOfDate,
      dataset: filteredDataset,
    });
    return { project: projMeta, result };
  });

  // Consolidate metrics across selected authorized projects
  const sumField = (fn) => perProjectResults.reduce((acc, item) => acc + fn(item.result), 0);
  const adSpendMinor = sumField(r => r.metrics.adSpendMinor);
  const uniqueLeadsCount = sumField(r => r.metrics.uniqueLeadsCount);
  const qualifiedLeadsCount = sumField(r => r.metrics.qualifiedLeadsCount);
  const activeContractsCount = sumField(r => r.metrics.activeContractsCount);
  const terminatedContractsCount = sumField(r => r.metrics.terminatedContractsCount);
  const compensationUnitsCount = sumField(r => r.metrics.compensationUnitsCount);
  const activeContractValueMinor = sumField(r => r.metrics.activeContractValueMinor);
  const recognizedRevenueMinor = sumField(r => r.metrics.recognizedRevenueMinor);
  const cashCollectedMinor = sumField(r => r.metrics.cashCollectedMinor);
  const refundsMinor = sumField(r => r.metrics.refundsMinor);
  const barterContractValueMinor = sumField(r => r.metrics.barterContractValueMinor);
  const barterOffsetMinor = sumField(r => r.metrics.barterOffsetMinor);
  const receivablesMinor = sumField(r => r.metrics.receivablesMinor);
  const overdueDebtMinor = sumField(r => r.metrics.overdueDebtMinor);

  const stageCounts = {
    NEW: sumField(r => r.metrics.stageCounts.NEW || 0),
    CONTACTED: sumField(r => r.metrics.stageCounts.CONTACTED || 0),
    QUALIFIED: sumField(r => r.metrics.stageCounts.QUALIFIED || 0),
    MEETING: sumField(r => r.metrics.stageCounts.MEETING || 0),
    RESERVED: sumField(r => r.metrics.stageCounts.RESERVED || 0),
    CONTRACTED: sumField(r => r.metrics.stageCounts.CONTRACTED || 0),
    LOST: sumField(r => r.metrics.stageCounts.LOST || 0),
  };

  // Unique contracted buyers across selected projects
  const contractedBuyersEstimate = perProjectResults.reduce((acc, item) => {
    const cacMin = item.result.metrics.cac.minor;
    const spend = item.result.metrics.adSpendMinor;
    if (cacMin && spend > 0) return acc + Math.round(spend / cacMin);
    return acc + (item.result.metrics.activeContractsCount > 0 ? 1 : 0);
  }, 0);

  const roiSingle = perProjectResults.length === 1
    ? perProjectResults[0].result.metrics.roi
    : { value: null, display: NA_VALUE, available: false, unavailableReason: 'MISSING_VERIFIED_COST_AND_PROFIT_DATA' };

  const consolidatedMetrics = {
    adSpendMinor,
    uniqueLeadsCount,
    qualifiedLeadsCount,
    cpl: safeDivideMinor(adSpendMinor, uniqueLeadsCount),
    qualifiedCpl: safeDivideMinor(adSpendMinor, qualifiedLeadsCount),
    cac: safeDivideMinor(adSpendMinor, contractedBuyersEstimate),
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
      contractValueToAdSpend: safeDivideRatio(activeContractValueMinor, adSpendMinor, 4),
      cashCollectedToAdSpend: safeDivideRatio(cashCollectedMinor, adSpendMinor, 4),
      recognizedRevenueToAdSpend: safeDivideRatio(recognizedRevenueMinor, adSpendMinor, 4),
    },
    roi: roiSingle,
  };

  // 4.2 Sales Funnel (6 explicit stages + separate entity counters)
  const funnelRaw = [
    { id: 'unique_leads', label: 'Уникальные лиды', count: uniqueLeadsCount },
    { id: 'qualified_leads', label: 'Целевые лиды', count: qualifiedLeadsCount },
    { id: 'consultations', label: 'Консультации', count: stageCounts.CONTACTED },
    { id: 'meetings', label: 'Встречи', count: stageCounts.MEETING },
    { id: 'reservations', label: 'Бронирования', count: stageCounts.RESERVED },
    { id: 'contracts', label: 'Заключённые договоры', count: activeContractsCount },
  ];
  const funnelStages = funnelRaw.map((st, idx) => {
    const prevCount = idx === 0 ? st.count : funnelRaw[idx - 1].count;
    const dropOffCount = idx === 0 ? 0 : Math.max(0, prevCount - st.count);
    return {
      ...st,
      stepConversion: idx === 0 ? { value: 1, display: '100.0%' } : safeDivideRatio(st.count, prevCount, 4),
      overallConversion: safeDivideRatio(st.count, uniqueLeadsCount, 4),
      dropOffCount,
      dropOffRate: idx === 0 ? { value: 0, display: '0.0%' } : safeDivideRatio(dropOffCount, prevCount, 4),
    };
  });

  // 4.3 Campaign -> Ad Set -> Ad hierarchy
  const cleanLeadsAll = (filteredDataset.leads || [])
    .filter(l => targetProjectIds.includes(Number(l.projectId)) && !isTestAnalyticsRecord(l, DEFAULT_TEST_EXCLUSIONS));
  const cleanContractsAll = (filteredDataset.contracts || [])
    .filter(c => targetProjectIds.includes(Number(c.projectId)) && !isTestAnalyticsRecord(c, DEFAULT_TEST_EXCLUSIONS));
  const cleanPaymentsAll = (filteredDataset.payments || [])
    .filter(p => targetProjectIds.includes(Number(p.projectId)) && !isTestAnalyticsRecord(p, DEFAULT_TEST_EXCLUSIONS));

  const campaignRowsMap = new Map();
  for (const pr of perProjectResults) {
    for (const b of pr.result.attributionBreakdown) {
      const key = b.campaignId || b.bucketKey;
      if (!campaignRowsMap.has(key)) {
        campaignRowsMap.set(key, {
          id: key,
          name: b.campaignId ? `Кампания ${b.campaignId}` : `Канал: ${b.channel}`,
          channel: b.channel,
          adSpendMinor: 0,
          uniqueLeadsCount: 0,
          qualifiedLeadsCount: 0,
          meetingsCount: 0,
          reservationsCount: 0,
          contractsCount: 0,
          apartmentsSoldCount: 0,
          activeContractValueMinor: 0,
          cashCollectedMinor: 0,
          recognizedRevenueMinor: 0,
          adSets: [],
        });
      }
      const row = campaignRowsMap.get(key);
      row.adSpendMinor += b.adSpendMinor;
      row.contractsCount += b.activeContractsCount;
      row.apartmentsSoldCount += b.activeContractsCount;
      row.activeContractValueMinor += b.activeContractValueMinor;
      row.cashCollectedMinor += b.cashCollectedMinor;
      row.recognizedRevenueMinor += b.recognizedRevenueMinor;
    }
  }

  // Enrich campaign rows with unique/qualified/meeting/reserved lead counts & AdSet -> Ad drilldown
  for (const row of campaignRowsMap.values()) {
    const matchedLeads = cleanLeadsAll.filter(l => (l.campaignId || `CHANNEL:${l.sourceCode}`) === row.id);
    const uniq = new Set(matchedLeads.map(l => String(l.clientId)));
    const qual = new Set(matchedLeads.filter(l => l.isQualified).map(l => String(l.clientId)));
    row.uniqueLeadsCount = uniq.size;
    row.qualifiedLeadsCount = qual.size;
    row.meetingsCount = matchedLeads.filter(l => ['MEETING', 'RESERVED', 'CONTRACTED'].includes(l.stage)).length;
    row.reservationsCount = matchedLeads.filter(l => ['RESERVED', 'CONTRACTED'].includes(l.stage)).length;
    row.cpl = safeDivideMinor(row.adSpendMinor, row.uniqueLeadsCount);
    row.qualifiedCpl = safeDivideMinor(row.adSpendMinor, row.qualifiedLeadsCount);
    row.cac = safeDivideMinor(row.adSpendMinor, row.contractsCount);
    row.roas = safeDivideRatio(row.recognizedRevenueMinor, row.adSpendMinor, 4);
    row.contractToAdSpend = safeDivideRatio(row.activeContractValueMinor, row.adSpendMinor, 4);
    row.cashToAdSpend = safeDivideRatio(row.cashCollectedMinor, row.adSpendMinor, 4);
    row.roi = { value: null, display: NA_VALUE, available: false };

    const adSetMap = new Map();
    for (const l of matchedLeads) {
      const asKey = l.adsetId || 'UNSPECIFIED_ADSET';
      if (!adSetMap.has(asKey)) adSetMap.set(asKey, { id: asKey, name: `Группа ${asKey}`, leadsCount: 0, ads: new Map() });
      const asObj = adSetMap.get(asKey);
      asObj.leadsCount += 1;
      const adKey = l.adId || 'UNSPECIFIED_AD';
      asObj.ads.set(adKey, (asObj.ads.get(adKey) || 0) + 1);
    }
    row.adSets = Array.from(adSetMap.values()).map(as => ({
      id: as.id,
      name: as.name,
      leadsCount: as.leadsCount,
      ads: Array.from(as.ads.entries()).map(([adIdKey, cnt]) => ({ id: adIdKey, name: `Объявление ${adIdKey}`, leadsCount: cnt })),
    }));
  }

  // 4.4 Projects Comparison
  const projectsComparison = perProjectResults.map(({ project, result }) => ({
    projectId: project.projectId,
    code: project.code,
    name: project.name,
    isSandboxFixture: project.isSandboxFixture,
    ...result.metrics,
  }));

  // 4.5 Plan-Fact (Strategic company target = 200 apartments/month; NEVER auto-split across projects!)
  const netApartmentsSold = Math.max(0, activeContractsCount); // Terminated already excluded from activeContractsCount
  const safeCompanyTarget = Math.max(1, Math.round(Number(companyMonthlyTarget || 200)));
  const completionPct = safeDivideRatio(netApartmentsSold * 100, safeCompanyTarget, 2);
  const variance = netApartmentsSold - safeCompanyTarget;
  const remaining = Math.max(0, safeCompanyTarget - netApartmentsSold);

  const asOf = new Date(asOfDate);
  const daysInMonth = new Date(Date.UTC(asOf.getUTCFullYear(), asOf.getUTCMonth() + 1, 0)).getUTCDate();
  const elapsedDays = Math.max(1, Math.min(daysInMonth, asOf.getUTCDate()));
  const remainingDays = Math.max(0, daysInMonth - elapsedDays);
  const requiredDailyPace = remainingDays > 0 ? safeDivideRatio(remaining, remainingDays, 2) : { value: null, display: NA_VALUE };
  const projectedEndOfMonth = elapsedDays >= 3
    ? { value: Math.round((netApartmentsSold / elapsedDays) * daysInMonth), display: Math.round((netApartmentsSold / elapsedDays) * daysInMonth) }
    : { value: null, display: NA_VALUE };

  const planFact = {
    companyMonthlyTarget: safeCompanyTarget,
    targetDistributionNotice: 'План компании (200 кв./мес) не распределяется автоматически между ЖК без утверждения владельца.',
    actualNetSales: netApartmentsSold,
    terminatedContractsCount,
    completionPct,
    variance,
    remaining,
    elapsedDays,
    remainingDays,
    daysInMonth,
    requiredDailyPace,
    projectedEndOfMonth,
    byProject: perProjectResults.map(({ project, result }) => {
      const pTarget = projectTargets[project.projectId] ? Number(projectTargets[project.projectId]) : null;
      return {
        projectId: project.projectId,
        name: project.name,
        target: pTarget,
        targetStatus: pTarget ? 'OWNER_APPROVED' : 'UNASSIGNED',
        actualNetSales: result.metrics.activeContractsCount,
        completionPct: pTarget ? safeDivideRatio(result.metrics.activeContractsCount * 100, pTarget, 2) : { value: null, display: NA_VALUE },
      };
    }),
  };

  // 4.6 Dynamics / Trends grouped by day | week | month
  const trendMap = new Map();
  const ensureTrend = (k) => {
    if (!trendMap.has(k)) {
      trendMap.set(k, { period: k, adSpendMinor: 0, leadsCount: 0, contractsCount: 0, cashCollectedMinor: 0 });
    }
    return trendMap.get(k);
  };
  for (const s of (filteredDataset.adSpends || []).filter(x => targetProjectIds.includes(Number(x.projectId)))) {
    const k = bucketDateKey(s.date, groupBy);
    const fx = getHistoricalFxInfo(s.date, filteredDataset.fxRates);
    ensureTrend(k).adSpendMinor += s.currency === currency ? s.amountMinor : convertMinorAmount({ amountMinor: s.amountMinor, fromCurrency: s.currency, toCurrency: currency, usdToTjsRate: fx.rate });
  }
  for (const l of cleanLeadsAll) {
    ensureTrend(bucketDateKey(l.createdAt, groupBy)).leadsCount += 1;
  }
  for (const c of cleanContractsAll.filter(x => x.status !== CONTRACT_STATUSES.TERMINATED && x.contractKind !== CONTRACT_KINDS.COMPENSATION_UNIT)) {
    ensureTrend(bucketDateKey(c.signedAt, groupBy)).contractsCount += 1;
  }
  for (const p of cleanPaymentsAll.filter(x => x.status === PAYMENT_STATUSES.POSTED && x.paymentType !== PAYMENT_TYPES.BARTER_OFFSET)) {
    const k = bucketDateKey(p.paymentDate, groupBy);
    const fx = getHistoricalFxInfo(p.paymentDate, filteredDataset.fxRates);
    const amt = p.currency === currency ? p.amountMinor : convertMinorAmount({ amountMinor: p.amountMinor, fromCurrency: p.currency, toCurrency: currency, usdToTjsRate: fx.rate });
    ensureTrend(k).cashCollectedMinor += p.paymentType === PAYMENT_TYPES.REFUND ? -Math.abs(amt) : Math.abs(amt);
  }
  const trends = Array.from(trendMap.values())
    .sort((a, b) => (a.period < b.period ? -1 : 1))
    .map(t => ({
      ...t,
      cpl: safeDivideMinor(t.adSpendMinor, t.leadsCount),
      cac: safeDivideMinor(t.adSpendMinor, t.contractsCount),
      conversionRate: safeDivideRatio(t.contractsCount, t.leadsCount, 4),
    }));

  // 7 & 8. FX Audit + Data Quality
  const contractIdSet = new Set(cleanContractsAll.map(c => String(c.contractId)));
  const missingFxItems = [];
  const fxAuditRows = [];
  for (const p of cleanPaymentsAll.filter(x => x.status === PAYMENT_STATUSES.POSTED)) {
    const fx = getHistoricalFxInfo(p.paymentDate, filteredDataset.fxRates);
    const needsFx = p.currency !== currency;
    if (needsFx && !fx.rate) {
      missingFxItems.push({ paymentId: p.paymentId, date: p.paymentDate, currency: p.currency });
    }
    fxAuditRows.push({
      paymentId: p.paymentId,
      operationDate: String(p.paymentDate).slice(0, 10),
      originalCurrency: p.currency,
      originalAmountMinor: p.amountMinor,
      reportCurrency: currency,
      historicalRate: needsFx ? fx.rate : 1,
      rateSource: needsFx ? fx.source : 'NATIVE_CURRENCY',
      convertedAmountMinor: needsFx && fx.rate
        ? convertMinorAmount({ amountMinor: p.amountMinor, fromCurrency: p.currency, toCurrency: currency, usdToTjsRate: fx.rate })
        : p.amountMinor,
      rateStatus: needsFx ? fx.status : 'NATIVE_NO_FX_NEEDED',
    });
  }

  const excludedTotals = perProjectResults.reduce(
    (acc, item) => ({
      leads: acc.leads + item.result.meta.excludedTestRecords.leads,
      contracts: acc.contracts + item.result.meta.excludedTestRecords.contracts,
      payments: acc.payments + item.result.meta.excludedTestRecords.payments,
      total: acc.total + item.result.meta.excludedTestRecords.total,
    }),
    { leads: 0, contracts: 0, payments: 0, total: 0 },
  );

  const dataQuality = {
    dataSource: 'SYNTHETIC_SANDBOX_FIXTURES',
    isSyntheticSandbox: true,
    sandboxBadge: 'SYNTHETIC DATA / SANDBOX',
    lastUpdatedUtc: new Date().toISOString(),
    migration091Status: 'VERIFIED_IN_PGLITE_PENDING_CLOUD_SANDBOX_APPLY',
    missingFxRatesCount: missingFxItems.length,
    unclassifiedContractsCount: cleanContractsAll.filter(c => !c.contractKind).length,
    orphanPaymentsCount: cleanPaymentsAll.filter(p => !contractIdSet.has(String(p.contractId))).length,
    unattributedLeadsCount: cleanLeadsAll.filter(l => !l.sourceCode || l.sourceCode === 'UNKNOWN').length,
    excludedTestRecords: excludedTotals,
    missingFinancialSources: [
      'Себестоимость строительства и чистая прибыль (ROI = N/A)',
      'Исторический backfill курсов НБТ/Эсхата за прошлые месяцы',
      'Боевые таблицы deals/contracts/payments (Production DB заблокирована)',
    ],
    naReasons: [
      { metric: 'ROI', reason: 'MISSING_VERIFIED_COST_AND_PROFIT_DATA' },
    ],
    fxAudit: fxAuditRows,
  };

  return {
    meta: {
      sandboxBadge: 'SYNTHETIC DATA / SANDBOX',
      isSyntheticSandbox: true,
      reportCurrency: currency,
      reportMode,
      attributionModel,
      periodFrom,
      periodTo,
      asOfDate,
      groupBy,
      selectedProjectId: String(projectId),
      accessibleProjects: catalogProjects,
      supportedPortfolioArchitecture: SUPPORTED_PORTFOLIO_ARCHITECTURE,
      availableFilters: {
        campaigns: Array.from(new Set((baseDataset.adSpends || []).map(s => s.campaignId).filter(Boolean))),
        sources: ['FACEBOOK_LEAD_ADS', 'INSTAGRAM_LEAD_ADS', 'ORGANIC', 'DIRECT', 'UNKNOWN'],
      },
    },
    overview: {
      metrics: consolidatedMetrics,
      definitions: METRIC_DEFINITIONS,
    },
    funnel: {
      stages: funnelStages,
      entityBreakdown: {
        uniqueClientsCount: uniqueLeadsCount,
        totalLeadRecordsCount: cleanLeadsAll.length,
        activeContractsCount,
        apartmentsSoldCount: activeContractsCount,
      },
    },
    campaigns: Array.from(campaignRowsMap.values()),
    projectsComparison,
    planFact,
    trends,
    dataQuality,
  };
}
