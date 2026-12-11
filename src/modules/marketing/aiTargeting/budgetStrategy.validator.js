export const BUDGET_VALIDATOR_VERSION = '1.0.0';

const SMALL_BUDGET_MAX_MINOR = 10000; // $100.00
const SMALL_DURATION_MAX_DAYS = 7;

const RETARGETING_RX = /(ретаргет|retarget|тёпл\w*\s+аудитор|взаимодейств\w*\s+с\s+аккаунт|warm\s+audience)/i;
const NON_MEDIA_BUCKET_RX = /(creative\s+dev|производств|разработк\w*\s+креатив|продакшн|дизайн|design|съемк|съёмк|монтаж|агентск)/i;
const SCALE_BUDGET_RX = /(увелич\w*\s+бюджет|масштабир\w*\s+бюджет|повыс\w*\s+бюджет|поднять\s+бюджет|increase\s+budget|scale\s+budget)/i;
const LEAD_QUALITY_RX = /(качество\s+лид|целев\w*\s+лид|квалифицир|конверси\w*\s+в\s+(брон|договор|встреч|сделк)|отдел\w*\s+продаж|lead\s+quality|qualified\s+lead)/i;

/**
 * MarketingBudgetStrategyValidator (M03.3 §4).
 * Enforces TOZON internal media-planning management rules (explicitly labeled as
 * internal TOZON guidelines, NOT mandatory Meta platform rules).
 * Allows documented exceptions when explicit justification is provided.
 */
export function validateBudgetStrategy(strategy, { request, metaStatsSummary = null } = {}) {
  const durationDays = Number(request?.durationDays || strategy?.mediaPlan?.durationDays || 1);
  const totalBudgetMinor = request
    ? (request.budgetType === 'DAILY'
      ? request.budgetAmountMinor * durationDays
      : request.budgetAmountMinor)
    : Number(strategy?.mediaPlan?.totalBudgetMinor || 0);

  const isSmallTestBudget = totalBudgetMinor <= SMALL_BUDGET_MAX_MINOR && durationDays <= SMALL_DURATION_MAX_DAYS;
  const issues = [];
  const warnings = [];

  // 1. Strict 100% budget allocation invariant
  const alloc = Array.isArray(strategy?.budgetAllocation) ? strategy.budgetAllocation : [];
  const shareSum = alloc.reduce((acc, b) => acc + Number(b?.sharePct || 0), 0);
  if (alloc.length === 0 || shareSum !== 100) {
    issues.push({
      code: 'BUDGET_ALLOCATION_SUM_NOT_100',
      severity: 'ERROR',
      message: `Суммарное распределение бюджета составляет ${shareSum}% вместо строго 100%.`,
    });
  }

  // 2. Media-only budget allocation (no creative production / agency buckets inside Meta ad spend)
  for (const bucket of alloc) {
    if (NON_MEDIA_BUCKET_RX.test(String(bucket?.bucket || ''))) {
      issues.push({
        code: 'BUDGET_NON_MEDIA_BUCKET',
        severity: 'ERROR',
        message: `Статья «${bucket.bucket}» не является рекламным медиабюджетом Meta. 100% бюджета кампании должно направляться на показ рекламы.`,
      });
    }
  }

  const adSets = Array.isArray(strategy?.campaignStructure?.adSets) ? strategy.campaignStructure.adSets : [];
  const hasExplicitFragmentationRationale = Boolean(
    strategy?.campaignStructure?.fragmentationRationale
    || (request?.managerWishes && /несколько\s+аудитор|раздел\w*\s+ad\s?set|split\s+test/i.test(request.managerWishes)),
  );

  // 3. Small test budget rule (<= $100 and <= 7 days): default 1 campaign, 1 AdSet, 2-3 creatives
  if (isSmallTestBudget) {
    if (adSets.length > 1 && !hasExplicitFragmentationRationale) {
      issues.push({
        code: 'SMALL_BUDGET_UNJUSTIFIED_FRAGMENTATION',
        severity: 'ERROR',
        message: `Внутреннее правило TOZON: при тестовом бюджете ≤ $100 ($${(totalBudgetMinor / 100).toFixed(2)}) и сроке ≤ 7 дней (${durationDays} дн.) рекомендуется 1 кампания и 1 группа объявлений (AdSet) с 2–3 креативами, а не ${adSets.length} AdSets без обоснования.`,
      });
    } else if (adSets.length > 1 && hasExplicitFragmentationRationale) {
      warnings.push({
        code: 'SMALL_BUDGET_DOCUMENTED_EXCEPTION',
        severity: 'WARNING',
        message: `Использовано обоснованное исключение из правила TOZON: ${adSets.length} AdSets при бюджете $${(totalBudgetMinor / 100).toFixed(2)}.`,
      });
    }

    const totalAds = adSets.reduce((sum, a) => sum + (Array.isArray(a?.ads) ? a.ads.length : 0), 0);
    if (totalAds > 0 && (totalAds < 2 || totalAds > 4)) {
      warnings.push({
        code: 'SMALL_BUDGET_CREATIVES_COUNT',
        severity: 'WARNING',
        message: `Для тестового бюджета ≤ $100 рекомендуется 2–3 креатива в 1 AdSet (сейчас указано: ${totalAds}).`,
      });
    }
  }

  // 4. No separate retargeting AdSet when historical audience is insufficient
  const historicalImpressions = Number(metaStatsSummary?.impressions || 0);
  const hasSufficientRetargetingAudience = historicalImpressions >= 5000;
  if (!hasSufficientRetargetingAudience) {
    const retargetingAdSet = adSets.find(a =>
      RETARGETING_RX.test(`${a?.name || ''} ${a?.audienceFocus || ''}`),
    );
    const retargetingBucket = alloc.find(b => RETARGETING_RX.test(String(b?.bucket || '')));
    if (retargetingAdSet || retargetingBucket) {
      const targetName = retargetingAdSet?.name || retargetingBucket?.bucket;
      const severity = isSmallTestBudget ? 'ERROR' : 'WARNING';
      const entry = {
        code: 'RETARGETING_WITHOUT_SUFFICIENT_AUDIENCE',
        severity,
        message: `Внутреннее правило TOZON: выделен ретаргетинг («${targetName}») при отсутствии накопленной аудитории (исторические показы Meta: ${historicalImpressions}). Для первичного запуска рекомендуется направить бюджет на привлечение новой аудитории.`,
      };
      if (severity === 'ERROR') {
        issues.push(entry);
      } else {
        warnings.push(entry);
      }
    }
  }

  // 5. Do not recommend increasing budget without lead-quality analysis
  const optPlan = Array.isArray(strategy?.optimizationPlan) ? strategy.optimizationPlan : [];
  for (const step of optPlan) {
    const stepText = `${step?.action || ''} ${step?.triggerCondition || ''}`;
    if (SCALE_BUDGET_RX.test(stepText) && !LEAD_QUALITY_RX.test(stepText)) {
      warnings.push({
        code: 'BUDGET_INCREASE_WITHOUT_LEAD_QUALITY',
        severity: 'WARNING',
        message: `Шаг оптимизации «${step?.checkpoint || 'без этапа'}» предлагает увеличение бюджета без явной проверки качества лидов в отделе продаж CRM.`,
      });
    }
  }

  // 6. Forecasts must always be marked as hypotheses
  const forecasts = strategy?.forecastScenarios;
  const hypothesesValid = Boolean(
    strategy?.kpis?.isHypothesis === true
    && forecasts?.pessimistic?.isHypothesis === true
    && forecasts?.base?.isHypothesis === true
    && forecasts?.optimistic?.isHypothesis === true,
  );
  if (!hypothesesValid) {
    issues.push({
      code: 'FORECAST_NOT_MARKED_HYPOTHESIS',
      severity: 'ERROR',
      message: 'Прогнозные показатели и KPI должны быть явно промаркированы как гипотезы (isHypothesis: true).',
    });
  }

  return {
    validatorVersion: BUDGET_VALIDATOR_VERSION,
    ruleOrigin: 'TOZON_INTERNAL_MANAGEMENT_POLICY',
    ruleOriginNote: 'Управленческие правила медиапланирования TOZON (не являются обязательными требованиями Meta; допускаются обоснованные исключения).',
    isSmallTestBudget,
    totalBudgetMinor,
    durationDays,
    passed: issues.length === 0,
    issues,
    warnings,
  };
}
