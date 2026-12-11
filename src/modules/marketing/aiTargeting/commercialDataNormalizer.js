import { MarketingApiError } from '../errors/marketingErrors.js';
import { normalizePaymentPlansForAi } from './pricingPlans.calculator.js';

export const NORMALIZER_VERSION = '1.0.0';

export const CURRENCY_SPECS = Object.freeze({
  USD: { code: 'USD', decimals: 2, symbol: '$' },
  TJS: { code: 'TJS', decimals: 2, symbol: 'TJS' },
  EUR: { code: 'EUR', decimals: 2, symbol: '€' },
  RUB: { code: 'RUB', decimals: 2, symbol: '₽' },
});

/**
 * Formats integer minor units into an unambiguous fixed-precision currency string
 * using pure integer arithmetic (zero JS floating-point drift).
 * Example: formatMinorToCurrency(350000, 'USD') -> "3500.00 USD"
 */
export function formatMinorToCurrency(minorAmount, currency = 'USD') {
  const code = String(currency || 'USD').trim().toUpperCase();
  const spec = CURRENCY_SPECS[code];
  if (!spec) {
    throw new MarketingApiError(`Неподдерживаемая валюта: ${code}`, {
      code: 'MARKETING_UNSUPPORTED_CURRENCY',
      statusCode: 400,
    });
  }
  if (!Number.isInteger(minorAmount) || minorAmount < 0) {
    throw new MarketingApiError(`Некорректная денежная сумма в minor units: ${minorAmount}`, {
      code: 'MARKETING_INVALID_MONEY_AMOUNT',
      statusCode: 400,
    });
  }
  const factor = 10 ** spec.decimals;
  const whole = Math.trunc(minorAmount / factor);
  const frac = String(minorAmount % factor).padStart(spec.decimals, '0');
  return `${whole}.${frac} ${spec.code}`;
}

/**
 * Formats integer areaM2x100 (e.g., 6250) into "62.50 м²".
 */
export function formatAreaM2x100(areaM2x100) {
  if (!Number.isInteger(areaM2x100) || areaM2x100 <= 0) {
    return null;
  }
  const whole = Math.trunc(areaM2x100 / 100);
  const frac = String(areaM2x100 % 100).padStart(2, '0');
  return `${whole}.${frac} м²`;
}

/**
 * Converts a minor-unit amount ONLY when an explicitly verified FX rate,
 * rate date, and authoritative source are supplied. Never guesses rates.
 */
export function convertCurrencyWithVerifiedRate(minorAmount, fromCurrency, fxQuote) {
  if (!fxQuote || typeof fxQuote !== 'object') {
    throw new MarketingApiError('Конвертация валюты запрещена без подтверждённого курса (rate, date, source)', {
      code: 'MARKETING_UNVERIFIED_FX_RATE',
      statusCode: 400,
    });
  }
  const { targetCurrency, rate, date, source } = fxQuote;
  if (!targetCurrency || !CURRENCY_SPECS[String(targetCurrency).toUpperCase()]) {
    throw new MarketingApiError('Некорректная целевая валюта конвертации', {
      code: 'MARKETING_UNVERIFIED_FX_RATE',
      statusCode: 400,
    });
  }
  if (typeof rate !== 'number' || !Number.isFinite(rate) || rate <= 0) {
    throw new MarketingApiError('Некорректный курс валюты для конвертации', {
      code: 'MARKETING_UNVERIFIED_FX_RATE',
      statusCode: 400,
    });
  }
  if (!date || !source) {
    throw new MarketingApiError('Для конвертации валюты обязательны дата курса и источник', {
      code: 'MARKETING_UNVERIFIED_FX_RATE',
      statusCode: 400,
    });
  }
  const convertedMinor = Math.round(minorAmount * rate);
  return {
    fromCurrency: String(fromCurrency).toUpperCase(),
    targetCurrency: String(targetCurrency).toUpperCase(),
    convertedMinor,
    formatted: formatMinorToCurrency(convertedMinor, targetCurrency),
    fxAudit: { rate, date: String(date), source: String(source) },
  };
}

/**
 * Recursively asserts that an AI-bound payload contains ZERO raw `*_minor` keys.
 */
export function assertNoRawMinorFields(obj, path = '') {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach((item, idx) => assertNoRawMinorFields(item, `${path}[${idx}]`));
    return;
  }
  for (const [key, val] of Object.entries(obj)) {
    const fullPath = path ? `${path}.${key}` : key;
    if (/minor$/i.test(key) || /_minor$/i.test(key) || /m2x100$/i.test(key)) {
      throw new MarketingApiError(`Запрещена передача необработанного поля "${fullPath}" в AI провайдер`, {
        code: 'MARKETING_RAW_MINOR_FIELD_LEAK',
        statusCode: 500,
      });
    }
    assertNoRawMinorFields(val, fullPath);
  }
}

/**
 * Replaces `{{FACT_ID}}` placeholders with exact server-verified formatted strings.
 */
export function substituteVerifiedFactTokens(text, factMap) {
  if (typeof text !== 'string' || !factMap || typeof factMap !== 'object') return text;
  return text.replace(/\{\{(FACT_[A-Z0-9_]+)\}\}/g, (match, factId) => (
    Object.prototype.hasOwnProperty.call(factMap, factId) ? factMap[factId] : match
  ));
}

function formatSpacesThousands(wholeStr) {
  return wholeStr.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
}

/**
 * Deterministic public Tajik ad-copy formatter (M03.5 §6).
 * Preserves exact numerical values while applying natural Tajik public presentation:
 * - "64.20 м²" -> "64,20 м²"
 * - "69454.00 USD" / "3500 USD" -> "69 454 доллари ИМА" / "3 500 доллари ИМА"
 * - "30%" -> "30 фоиз"
 * Machine-readable fields in mediaPlan/commercialSnapshot remain canonical USD.
 */
export function formatTajikPublicText(text) {
  if (typeof text !== 'string' || text.length === 0) return text;
  let out = text;

  // 1. Area decimal dot -> comma: "64.20 м²" -> "64,20 м²"
  out = out.replace(/(\d+)\.(\d{1,2})(\s*м²)/gi, '$1,$2$3');

  // 2. USD amounts: "69454.00 USD", "3500 USD", "$3,500" -> "69 454 доллари ИМА"
  out = out.replace(/(\d[\d\s,]*?)(?:\.(\d{2}))?\s*USD\b/gi, (_, rawWhole, rawCents) => {
    const cleanWhole = rawWhole.replace(/[\s,]/g, '');
    const spaced = formatSpacesThousands(cleanWhole);
    if (rawCents && rawCents !== '00') {
      return `${spaced},${rawCents} доллари ИМА`;
    }
    return `${spaced} доллари ИМА`;
  });

  // 3. Percentages: "30%" -> "30 фоиз"
  out = out.replace(/(\d{1,2})\s*%/g, '$1 фоиз');

  return out;
}

/**
 * Central CommercialDataNormalizer (M03.3 §2).
 * Transforms CRM commercialContext and strategy request into an unambiguous,
 * LLM-safe structure with zero raw `*_minor` integer fields, explicit currency
 * labels on every monetary value, and deterministic `factId` catalog entries.
 */
export function normalizeCommercialContextForAi(commercialContext, request = null) {
  if (!commercialContext || !commercialContext.project) {
    throw new MarketingApiError('Отсутствует коммерческий контекст CRM для нормализации', {
      code: 'MARKETING_MISSING_COMMERCIAL_DATA',
      statusCode: 422,
    });
  }

  const currency = String(commercialContext.project.currency || 'USD').trim().toUpperCase();
  const facts = [];
  const factMap = {};

  const registerFact = (factId, category, label, formattedValue, numericMeta = {}) => {
    facts.push({ factId, category, label, formattedValue, ...numericMeta });
    factMap[factId] = formattedValue;
  };

  const selectedUnits = (commercialContext.selectedUnits || []).map((u) => {
    const areaFormatted = formatAreaM2x100(u.areaM2x100);
    const pricePerM2Formatted = Number.isInteger(u.pricePerM2Minor) && u.pricePerM2Minor > 0
      ? `${formatMinorToCurrency(u.pricePerM2Minor, currency)}/м²`
      : null;
    const totalPriceFormatted = Number.isInteger(u.totalPriceMinor) && u.totalPriceMinor > 0
      ? formatMinorToCurrency(u.totalPriceMinor, currency)
      : null;
    const hasDiscount = Number.isInteger(u.discountMinor) && u.discountMinor > 0;
    const discountFormatted = hasDiscount ? formatMinorToCurrency(u.discountMinor, currency) : null;

    const unitFactId = `FACT_UNIT_${u.id}_PRICE`;
    if (totalPriceFormatted) {
      registerFact(unitFactId, 'UNIT_PRICE', `Цена квартиры ${u.unitNumber}`, totalPriceFormatted, {
        unitId: u.id,
        unitNumber: u.unitNumber,
        currency,
      });
    }
    if (hasDiscount) {
      registerFact(`FACT_DISCOUNT_${u.id}`, 'DISCOUNT', `Скидка на квартиру ${u.unitNumber}`, discountFormatted, {
        unitId: u.id,
        unitNumber: u.unitNumber,
        discountLabel: u.discountLabel || null,
        currency,
      });
    }

    return {
      factId: unitFactId,
      unitId: u.id,
      unitNumber: u.unitNumber,
      block: u.block,
      floor: u.floor,
      rooms: u.rooms,
      areaFormatted,
      pricePerM2Formatted,
      totalPriceFormatted,
      discountFormatted,
      discountLabel: hasDiscount ? (u.discountLabel || null) : null,
      discountType: hasDiscount ? (u.discountType || 'STANDARD') : null,
      familyDiscountVerified: hasDiscount ? Boolean(u.familyDiscountVerified === true) : false,
      downPaymentDiscountVerified: hasDiscount ? Boolean(u.downPaymentDiscountVerified === true) : false,
      status: u.status,
      salesVelocity: u.salesVelocity,
    };
  });

  const verifiedDiscounts = (commercialContext.verifiedDiscounts || []).map((d) => {
    const discountFormatted = formatMinorToCurrency(d.discountMinor, currency);
    const factId = `FACT_DISCOUNT_${d.unitId}`;
    if (!factMap[factId]) {
      registerFact(factId, 'DISCOUNT', `Скидка на квартиру ${d.unitNumber}`, discountFormatted, {
        unitId: d.unitId,
        unitNumber: d.unitNumber,
        discountLabel: d.discountLabel || null,
        currency,
      });
    }
    return {
      factId,
      unitId: d.unitId,
      unitNumber: d.unitNumber,
      discountFormatted,
      discountLabel: d.discountLabel || null,
      discountType: d.discountType || 'STANDARD',
      familyDiscountVerified: Boolean(d.familyDiscountVerified === true),
      downPaymentDiscountVerified: Boolean(d.downPaymentDiscountVerified === true),
    };
  });

  const summary = commercialContext.summary || {};
  const minPriceFormatted = Number.isInteger(summary.minPriceMinor) && summary.minPriceMinor > 0
    ? formatMinorToCurrency(summary.minPriceMinor, currency)
    : null;
  const maxPriceFormatted = Number.isInteger(summary.maxPriceMinor) && summary.maxPriceMinor > 0
    ? formatMinorToCurrency(summary.maxPriceMinor, currency)
    : null;
  const priceRangeFormatted = minPriceFormatted && maxPriceFormatted
    ? (minPriceFormatted === maxPriceFormatted ? minPriceFormatted : `${minPriceFormatted} – ${maxPriceFormatted}`)
    : null;

  if (priceRangeFormatted) {
    registerFact('FACT_PRICE_RANGE', 'PRICE_RANGE', 'Диапазон цен выбранных квартир', priceRangeFormatted, { currency });
  }

  const minAreaFormatted = formatAreaM2x100(summary.minAreaM2x100);
  const maxAreaFormatted = formatAreaM2x100(summary.maxAreaM2x100);
  const areaRangeFormatted = minAreaFormatted && maxAreaFormatted
    ? (minAreaFormatted === maxAreaFormatted ? minAreaFormatted : `${minAreaFormatted} – ${maxAreaFormatted}`)
    : null;

  if (areaRangeFormatted) {
    registerFact('FACT_AREA_RANGE', 'AREA_RANGE', 'Диапазон площадей выбранных квартир', areaRangeFormatted);
  }

  const rawInst = commercialContext.installmentTerms || null;
  const isInterestFreeVerified = Boolean(
    rawInst
    && rawInst.verified === true
    && rawInst.markupPct === 0
    && rawInst.interestFreeConfirmed !== false,
  );

  const installmentTerms = rawInst
    ? {
      verified: Boolean(rawInst.verified),
      downPaymentMinPct: rawInst.downPaymentMinPct ?? null,
      maxMonths: rawInst.maxMonths ?? null,
      markupPct: rawInst.markupPct ?? null,
      isInterestFreeVerified,
      summaryFormatted: rawInst.verified
        ? `Первоначальный взнос от ${rawInst.downPaymentMinPct}%, срок до ${rawInst.maxMonths} мес.${isInterestFreeVerified ? ' (подтверждена наценка 0%)' : ' (условия наценки/процентов не подтверждены — НЕ обещать 0%)'}`
        : 'Условия рассрочки не подтверждены в CRM',
    }
    : null;

  if (installmentTerms?.verified) {
    registerFact('FACT_INSTALLMENT_TERMS', 'INSTALLMENT', 'Условия рассрочки', installmentTerms.summaryFormatted);
  }

  let normalizedBudget = null;
  if (request) {
    const durationDays = Number(request.durationDays || 1);
    const dailyMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor
      : Math.max(100, Math.round(request.budgetAmountMinor / durationDays));
    const totalMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor * durationDays
      : request.budgetAmountMinor;
    const dailyBudgetFormatted = formatMinorToCurrency(dailyMinor, currency);
    const totalBudgetFormatted = formatMinorToCurrency(totalMinor, currency);
    registerFact('FACT_DAILY_BUDGET', 'BUDGET', 'Дневной рекламный бюджет', dailyBudgetFormatted, { currency });
    registerFact('FACT_TOTAL_BUDGET', 'BUDGET', 'Общий рекламный бюджет', totalBudgetFormatted, { currency });

    normalizedBudget = {
      currency,
      budgetType: request.budgetType,
      durationDays,
      dailyBudgetFormatted,
      totalBudgetFormatted,
      isSmallTestBudget: totalMinor <= 10000 && durationDays <= 7,
    };
  }

  const normalized = {
    normalizerVersion: NORMALIZER_VERSION,
    dataSource: commercialContext.source || 'CRM_SANDBOX_READ_ONLY',
    isSyntheticSandboxData: (commercialContext.source || 'CRM_SANDBOX_READ_ONLY') === 'CRM_SANDBOX_READ_ONLY',
    currency,
    currencyRules: {
      allowedCurrencies: [currency],
      fxConversionAllowed: false,
      instruction: `Все денежные суммы строго в ${currency}. Самостоятельная конвертация в TJS/сомони или другую валюту СТРОГО ЗАПРЕЩЕНА.`,
    },
    project: {
      id: commercialContext.project.id,
      name: commercialContext.project.name,
      code: commercialContext.project.code,
      city: commercialContext.project.city,
      currency,
    },
    installmentTerms,
    paymentPlans: normalizePaymentPlansForAi(commercialContext.paymentPlans || [], {
      sampleAreaM2x100: summary.minAreaM2x100 || null,
      currency,
    }),
    availableAssets: commercialContext.availableAssets || [],
    selectedUnits,
    verifiedDiscounts,
    summary: {
      unitsCount: summary.unitsCount || 0,
      roomOptions: summary.roomOptions || [],
      areaRangeFormatted,
      minPriceFormatted,
      maxPriceFormatted,
      priceRangeFormatted,
      hasVerifiedDiscounts: Boolean(summary.hasVerifiedDiscounts),
    },
    budget: normalizedBudget,
    facts,
  };

  // Hard invariant: never leak raw *_minor or *M2x100 fields to AI
  assertNoRawMinorFields(normalized);

  return {
    normalized,
    factMap,
  };
}
