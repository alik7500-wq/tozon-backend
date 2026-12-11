import { MarketingApiError } from '../errors/marketingErrors.js';
import { formatAreaM2x100, formatMinorToCurrency } from './commercialDataNormalizer.js';
import { calculatePaymentPlanSchedule } from './pricingPlans.calculator.js';

export const FACT_CATALOG_VERSION = '1.0.0';

/**
 * CommercialFactCatalog (M03.7 §4).
 * Single authoritative, project-scoped catalog of verified commercial facts derived
 * strictly from CRM context and PricingPlansCalculator.
 */
export function buildCommercialFactCatalog(commercialContext, request = null) {
  if (!commercialContext || !commercialContext.project) {
    throw new MarketingApiError('Отсутствует коммерческий контекст CRM для построения CommercialFactCatalog', {
      code: 'MARKETING_MISSING_COMMERCIAL_DATA',
      statusCode: 422,
    });
  }

  const projectId = Number(commercialContext.project.id);
  const currency = String(commercialContext.project.currency || 'USD').trim().toUpperCase();
  const dataSource = commercialContext.source || 'CRM_SANDBOX_READ_ONLY';
  const asOfDate = commercialContext.asOfDate || null;

  const factsById = new Map();
  const tariffsById = new Map();

  const registerFact = (entry) => {
    const record = Object.freeze({
      factId: entry.factId,
      projectId,
      factType: entry.factType,
      canonicalValue: entry.canonicalValue,
      currency: entry.currency ?? null,
      unit: entry.unit ?? null,
      dataSource,
      asOfDate,
      applicabilityScope: entry.applicabilityScope || 'PROJECT_WIDE',
      verificationStatus: entry.verificationStatus || 'VERIFIED',
      formattedValue: entry.formattedValue || null,
    });
    factsById.set(record.factId, record);
    return record;
  };

  // 1. Register verified payment tariff plans (TP36_DP00 .. TP_FULL_PAYMENT)
  const sampleAreaM2x100 = commercialContext.summary?.minAreaM2x100 || null;
  for (const plan of (commercialContext.paymentPlans || [])) {
    const tariffId = plan.tariffId || plan.planCode;
    const isFull = plan.paymentType === 'FULL_PAYMENT';
    const pricePerM2Formatted = `${formatMinorToCurrency(plan.pricePerM2Minor, currency)}/м²`;
    const sampleSchedule = (Number.isInteger(sampleAreaM2x100) && sampleAreaM2x100 > 0)
      ? calculatePaymentPlanSchedule({ areaM2x100: sampleAreaM2x100, plan, currency })
      : null;

    const tariffFactId = `FACT_TARIFF_${tariffId}`;
    const fact = registerFact({
      factId: tariffFactId,
      factType: 'TARIFF_PLAN',
      canonicalValue: {
        tariffId,
        planCode: plan.planCode,
        paymentType: plan.paymentType,
        downPaymentPct: plan.downPaymentPct,
        installmentMonths: plan.installmentMonths,
        pricePerM2Minor: plan.pricePerM2Minor,
        sampleAreaM2x100: sampleSchedule ? sampleAreaM2x100 : null,
        sampleTotalPriceMinor: sampleSchedule ? sampleSchedule.totalPriceMinor : null,
        sampleDownPaymentMinor: sampleSchedule ? sampleSchedule.downPaymentMinor : null,
        sampleRemainingBalanceMinor: sampleSchedule ? sampleSchedule.remainingBalanceMinor : null,
        sampleMonthlyPaymentMinor: sampleSchedule ? sampleSchedule.monthlyPaymentMinor : null,
      },
      currency,
      unit: `${currency}/м²`,
      applicabilityScope: isFull ? 'FULL_PAYMENT_ONLY' : 'INSTALLMENT_ONLY',
      verificationStatus: 'VERIFIED',
      formattedValue: pricePerM2Formatted,
    });
    tariffsById.set(tariffId, fact);
  }

  // 2. Register verified price range & area range
  const summary = commercialContext.summary || {};
  if (Number.isInteger(summary.minPriceMinor) && Number.isInteger(summary.maxPriceMinor)) {
    const minFmt = formatMinorToCurrency(summary.minPriceMinor, currency);
    const maxFmt = formatMinorToCurrency(summary.maxPriceMinor, currency);
    registerFact({
      factId: 'FACT_PRICE_RANGE',
      factType: 'PRICE_RANGE',
      canonicalValue: { minPriceMinor: summary.minPriceMinor, maxPriceMinor: summary.maxPriceMinor },
      currency,
      unit: currency,
      applicabilityScope: 'PROJECT_WIDE',
      verificationStatus: 'VERIFIED',
      formattedValue: minFmt === maxFmt ? minFmt : `${minFmt} – ${maxFmt}`,
    });
  }

  if (Number.isInteger(summary.minAreaM2x100) && Number.isInteger(summary.maxAreaM2x100)) {
    const minArea = formatAreaM2x100(summary.minAreaM2x100);
    const maxArea = formatAreaM2x100(summary.maxAreaM2x100);
    registerFact({
      factId: 'FACT_AREA_RANGE',
      factType: 'AREA_RANGE',
      canonicalValue: { minAreaM2x100: summary.minAreaM2x100, maxAreaM2x100: summary.maxAreaM2x100 },
      currency: null,
      unit: 'м²',
      applicabilityScope: 'PROJECT_WIDE',
      verificationStatus: 'VERIFIED',
      formattedValue: minArea === maxArea ? minArea : `${minArea} – ${maxArea}`,
    });
  }

  // 3. Register verified unit prices & discounts
  for (const u of (commercialContext.selectedUnits || [])) {
    if (Number.isInteger(u.totalPriceMinor) && u.totalPriceMinor > 0) {
      registerFact({
        factId: `FACT_UNIT_${u.id}_PRICE`,
        factType: 'UNIT_PRICE',
        canonicalValue: {
          unitId: u.id,
          unitNumber: u.unitNumber,
          rooms: u.rooms,
          areaM2x100: u.areaM2x100,
          totalPriceMinor: u.totalPriceMinor,
        },
        currency,
        unit: currency,
        applicabilityScope: 'UNIT_SPECIFIC',
        verificationStatus: 'VERIFIED',
        formattedValue: formatMinorToCurrency(u.totalPriceMinor, currency),
      });
    }
  }

  for (const d of (commercialContext.verifiedDiscounts || [])) {
    registerFact({
      factId: `FACT_DISCOUNT_${d.unitId}`,
      factType: 'DISCOUNT',
      canonicalValue: {
        unitId: d.unitId,
        unitNumber: d.unitNumber,
        discountMinor: d.discountMinor,
        discountLabel: d.discountLabel || null,
        discountType: d.discountType || 'STANDARD',
        familyDiscountVerified: Boolean(d.familyDiscountVerified === true),
        downPaymentDiscountVerified: Boolean(d.downPaymentDiscountVerified === true),
      },
      currency,
      unit: currency,
      applicabilityScope: 'UNIT_SPECIFIC',
      verificationStatus: 'VERIFIED',
      formattedValue: formatMinorToCurrency(d.discountMinor, currency),
    });
  }

  // 4. Register verified installment terms
  if (commercialContext.installmentTerms?.verified) {
    const inst = commercialContext.installmentTerms;
    registerFact({
      factId: 'FACT_INSTALLMENT_TERMS',
      factType: 'INSTALLMENT_TERMS',
      canonicalValue: {
        downPaymentMinPct: inst.downPaymentMinPct ?? null,
        maxMonths: inst.maxMonths ?? null,
        markupPct: inst.markupPct ?? null,
        isInterestFreeVerified: inst.markupPct === 0 && inst.interestFreeConfirmed !== false,
        noExtraFeesVerified: inst.noExtraFeesVerified === true,
      },
      currency: null,
      unit: 'months',
      applicabilityScope: 'INSTALLMENT_ONLY',
      verificationStatus: 'VERIFIED',
      formattedValue: `ПВ от ${inst.downPaymentMinPct}%, срок до ${inst.maxMonths} мес.`,
    });
  }

  // 5. Register verified visual assets (e.g. TOUR_360)
  for (const asset of (commercialContext.availableAssets || [])) {
    if (asset?.type === 'TOUR_360') {
      registerFact({
        factId: 'FACT_TOUR_360',
        factType: 'VISUAL_ASSET',
        canonicalValue: { assetId: asset.id, type: asset.type, label: asset.label },
        currency: null,
        unit: 'asset',
        applicabilityScope: 'PROJECT_WIDE',
        verificationStatus: 'VERIFIED',
        formattedValue: asset.label,
      });
    }
  }

  // 6. Optional request budget facts
  if (request) {
    const durationDays = Number(request.durationDays || 1);
    const totalMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor * durationDays
      : request.budgetAmountMinor;
    registerFact({
      factId: 'FACT_TOTAL_BUDGET',
      factType: 'BUDGET',
      canonicalValue: { totalBudgetMinor: totalMinor, durationDays },
      currency,
      unit: currency,
      applicabilityScope: 'PROJECT_WIDE',
      verificationStatus: 'VERIFIED',
      formattedValue: formatMinorToCurrency(totalMinor, currency),
    });
  }

  return {
    catalogVersion: FACT_CATALOG_VERSION,
    projectId,
    projectName: commercialContext.project.name,
    currency,
    dataSource,
    asOfDate,
    facts: [...factsById.values()],
    tariffs: [...tariffsById.values()],
    getFact(factId) {
      return factsById.get(String(factId)) || null;
    },
    getTariff(tariffId) {
      return tariffsById.get(String(tariffId)) || null;
    },
  };
}

/**
 * Validates that every selected tariffId and factId exists in the project's verified catalog,
 * belongs strictly to `expectedProjectId`, and has `verificationStatus === 'VERIFIED'`.
 */
export function validateFactReferences({
  selectedTariffIds = [],
  selectedFactIds = [],
  catalog,
  expectedProjectId,
  externalFactsRegistry = null,
}) {
  const issues = [];

  for (const tariffId of (selectedTariffIds || [])) {
    const found = catalog.getTariff(tariffId);
    if (!found) {
      issues.push({
        code: 'MARKETING_AI_UNKNOWN_TARIFF_ID',
        category: 'FACT_CATALOG',
        jsonPath: 'selectedTariffIds',
        matchedSnippet: String(tariffId),
        message: `Указан несуществующий или недоступный идентификатор тарифа: ${tariffId}.`,
      });
      continue;
    }
    if (found.projectId !== Number(expectedProjectId)) {
      issues.push({
        code: 'MARKETING_AI_CROSS_PROJECT_FACT',
        category: 'FACT_CATALOG',
        jsonPath: 'selectedTariffIds',
        matchedSnippet: String(tariffId),
        message: `Тариф ${tariffId} принадлежит другому проекту (ID=${found.projectId} != ${expectedProjectId}).`,
      });
    }
  }

  for (const factId of (selectedFactIds || [])) {
    let found = catalog.getFact(factId);
    if (!found && externalFactsRegistry) {
      const foreign = externalFactsRegistry.get(String(factId));
      if (foreign && foreign.projectId !== Number(expectedProjectId)) {
        issues.push({
          code: 'MARKETING_AI_CROSS_PROJECT_FACT',
          category: 'FACT_CATALOG',
          jsonPath: 'selectedFactIds',
          matchedSnippet: String(factId),
          message: `Коммерческий факт ${factId} принадлежит другому ЖК (projectId=${foreign.projectId} != ${expectedProjectId}).`,
        });
        continue;
      }
    }
    if (!found) {
      issues.push({
        code: 'MARKETING_AI_UNKNOWN_FACT_ID',
        category: 'FACT_CATALOG',
        jsonPath: 'selectedFactIds',
        matchedSnippet: String(factId),
        message: `Указан несуществующий идентификатор коммерческого факта: ${factId}.`,
      });
      continue;
    }
    if (found.projectId !== Number(expectedProjectId)) {
      issues.push({
        code: 'MARKETING_AI_CROSS_PROJECT_FACT',
        category: 'FACT_CATALOG',
        jsonPath: 'selectedFactIds',
        matchedSnippet: String(factId),
        message: `Коммерческий факт ${factId} принадлежит другому ЖК (projectId=${found.projectId} != ${expectedProjectId}).`,
      });
    }
    if (found.verificationStatus !== 'VERIFIED') {
      issues.push({
        code: 'MARKETING_AI_UNVERIFIED_FACT',
        category: 'FACT_CATALOG',
        jsonPath: 'selectedFactIds',
        matchedSnippet: String(factId),
        message: `Коммерческий факт ${factId} не имеет статуса VERIFIED.`,
      });
    }
  }

  return {
    passed: issues.length === 0,
    issues,
  };
}
