import { MarketingApiError } from '../errors/marketingErrors.js';

const PROHIBITED_GUARANTEE_RX = /(100%\s*(гарант|прибыл|доход|одобрен)|гарантированн(ая|ый|ое)\s*(прибыль|доходность|окупаемость)|без\s+рисков|guaranteed\s+(roi|profit|return))/i;
const DISCOUNT_CLAIM_RX = /(скидк[аиуе]|-\s*\d+\s*%|discount|тахфиф)/i;

function computeDeterministicScenario(label, totalBudgetMinor, cpmMinor, ctrPct, leadCrPct, assumptions) {
  const estimatedImpressions = Math.max(0, Math.round((totalBudgetMinor * 1000) / cpmMinor));
  const estimatedLinkClicks = Math.max(0, Math.round((estimatedImpressions * ctrPct) / 100));
  const estimatedLeads = Math.max(0, Math.round((estimatedLinkClicks * leadCrPct) / 100));
  const estimatedCpcMinor = estimatedLinkClicks > 0 ? Math.round(totalBudgetMinor / estimatedLinkClicks) : null;
  const estimatedCplMinor = estimatedLeads > 0 ? Math.round(totalBudgetMinor / estimatedLeads) : null;
  return {
    label,
    isHypothesis: true,
    estimatedImpressions,
    estimatedLinkClicks,
    estimatedLeads,
    estimatedCplMinor,
    estimatedCpcMinor,
    assumptions,
  };
}

/**
 * Post-generation commercial truthfulness verifier & deterministic math enforcer (M03.1 §5).
 * 1. Rejects AI outputs that hallucinate unverified discounts or financial guarantees.
 * 2. Deterministically recalculates all budgets, mediaPlan rows, budgetAllocation amounts,
 *    and forecast scenarios on the backend (never trusting LLM arithmetic).
 */
export function verifyAndEnforceStrategyTruth(strategy, { request, commercialContext }) {
  const copyText = [
    ...(strategy.adCopies || []).map(c => `${c.headline} ${c.primaryText} ${c.description}`),
    ...(strategy.videoScripts || []).map(v => `${v.hook} ${v.body} ${v.offerCallout}`),
    ...(strategy.creativeConcepts || []).map(c => `${c.title} ${c.angle}`),
  ].join(' ');

  if (PROHIBITED_GUARANTEE_RX.test(copyText)) {
    throw new MarketingApiError('Ответ ИИ отклонён: обнаружены запрещённые финансовые гарантии доходности', {
      code: 'MARKETING_AI_TRUTH_VIOLATION',
      statusCode: 502,
    });
  }

  if (!commercialContext.summary?.hasVerifiedDiscounts && DISCOUNT_CLAIM_RX.test(copyText)) {
    throw new MarketingApiError('Ответ ИИ отклонён: модель упомянула неподтверждённую скидку, отсутствующую в CRM', {
      code: 'MARKETING_AI_HALLUCINATED_DISCOUNT',
      statusCode: 502,
    });
  }

  // Deterministic budget recalculation in integer minor units
  const durationDays = request.durationDays;
  const dailyBudgetMinor = request.budgetType === 'DAILY'
    ? request.budgetAmountMinor
    : Math.max(100, Math.round(request.budgetAmountMinor / durationDays));
  const totalBudgetMinor = request.budgetType === 'DAILY'
    ? request.budgetAmountMinor * durationDays
    : request.budgetAmountMinor;

  // Normalize budgetAllocation shares to sum strictly to 100% and amountMinor to totalBudgetMinor
  const rawAlloc = Array.isArray(strategy.budgetAllocation) && strategy.budgetAllocation.length >= 2
    ? strategy.budgetAllocation
    : [
      { bucket: 'Тест креативов', sharePct: 40, rationale: 'Определение лучшей связки' },
      { bucket: 'Основной трафик', sharePct: 45, rationale: 'Сбор заявок' },
      { bucket: 'Ретаргетинг', sharePct: 15, rationale: 'Возврат аудитории' },
    ];
  const rawSum = rawAlloc.reduce((s, b) => s + Math.max(1, Number(b.sharePct || 0)), 0);
  let remainingPct = 100;
  let remainingMinor = totalBudgetMinor;
  const budgetAllocation = rawAlloc.map((b, idx) => {
    const isLast = idx === rawAlloc.length - 1;
    const sharePct = isLast ? Math.max(1, remainingPct) : Math.max(1, Math.round((Math.max(1, Number(b.sharePct || 0)) / rawSum) * 100));
    const amountMinor = isLast ? Math.max(0, remainingMinor) : Math.round((totalBudgetMinor * sharePct) / 100);
    remainingPct -= sharePct;
    remainingMinor -= amountMinor;
    return { ...b, sharePct, amountMinor };
  });

  // Recalculate mediaPlan rows deterministically
  let remRowTotal = totalBudgetMinor;
  let remRowDaily = dailyBudgetMinor;
  const srcRows = Array.isArray(strategy.mediaPlan?.rows) && strategy.mediaPlan.rows.length > 0
    ? strategy.mediaPlan.rows
    : budgetAllocation.map((b, i) => ({ phase: `Фаза ${i + 1}`, adSetName: b.bucket, sharePct: b.sharePct, goal: b.rationale }));
  const rowPctSum = srcRows.reduce((s, r) => s + Math.max(1, Number(r.sharePct || 0)), 0);
  const rows = srcRows.map((r, idx) => {
    const isLast = idx === srcRows.length - 1;
    const sharePct = isLast
      ? Math.max(1, 100 - srcRows.slice(0, -1).reduce((s, x) => s + Math.max(1, Math.round((Math.max(1, Number(x.sharePct || 0)) / rowPctSum) * 100)), 0))
      : Math.max(1, Math.round((Math.max(1, Number(r.sharePct || 0)) / rowPctSum) * 100));
    const rowTotal = isLast ? Math.max(0, remRowTotal) : Math.round((totalBudgetMinor * sharePct) / 100);
    const rowDaily = isLast ? Math.max(0, remRowDaily) : Math.round((dailyBudgetMinor * sharePct) / 100);
    remRowTotal -= rowTotal;
    remRowDaily -= rowDaily;
    return {
      ...r,
      days: durationDays,
      sharePct,
      dailyBudgetMinor: rowDaily,
      totalBudgetMinor: rowTotal,
    };
  });

  // Deterministic forecast scenarios (always hypotheses, never LLM math!)
  const forecastScenarios = {
    disclaimer: strategy.isMock
      ? 'ВНИМАНИЕ: Все прогнозные сценарии рассчитаны детерминированно (MockAIProvider) и являются гипотезами, а не гарантией результата.'
      : 'ВНИМАНИЕ: Все прогнозные сценарии рассчитаны детерминированно на сервере на базе рыночных гипотез и НЕ гарантируют фактических результатов рекламы.',
    pessimistic: computeDeterministicScenario('Пессимистичный (гипотеза)', totalBudgetMinor, 550, 1.0, 5.0, 'CPM $5.50, Link CTR 1.0%, CR формы 5.0%'),
    base: computeDeterministicScenario('Базовый (гипотеза)', totalBudgetMinor, 400, 1.5, 8.0, 'CPM $4.00, Link CTR 1.5%, CR формы 8.0%'),
    optimistic: computeDeterministicScenario('Оптимистичный (гипотеза)', totalBudgetMinor, 320, 2.0, 11.0, 'CPM $3.20, Link CTR 2.0%, CR формы 11.0%'),
  };

  return {
    ...strategy,
    productAnalysis: {
      ...strategy.productAnalysis,
      noInventedTermsVerified: true,
    },
    mediaPlan: {
      currency: commercialContext.project.currency || 'USD',
      budgetType: request.budgetType,
      dailyBudgetMinor,
      totalBudgetMinor,
      durationDays,
      rows,
    },
    budgetAllocation,
    forecastScenarios,
  };
}
