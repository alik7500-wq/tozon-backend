import { MarketingApiError } from '../errors/marketingErrors.js';
import { formatMinorToCurrency, formatTajikPublicText } from './commercialDataNormalizer.js';
import { calculatePaymentPlanSchedule } from './pricingPlans.calculator.js';

export const RENDERER_VERSION = '1.0.0';

function fmtRuCurrencyClean(minor, currency = 'USD') {
  const raw = formatMinorToCurrency(minor, currency);
  const [numPart, curr] = raw.split(' ');
  const [whole, cents] = numPart.split('.');
  const spaced = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return cents === '00' ? `${spaced} ${curr}` : `${spaced}.${cents} ${curr}`;
}

function fmtTgCurrencyClean(minor, currency = 'USD') {
  return formatTajikPublicText(formatMinorToCurrency(minor, currency));
}

/**
 * Renders ONE verified tariff plan block deterministically in RU or TG (M03.7 §7–§8).
 * - Never mixes values across different tariff plans.
 * - `550 USD/м²` (TP_FULL_PAYMENT) renders ONLY as 100% full payment, NEVER installment.
 * - Uses Tajik standard v1.2.0 (`пардохти қисм ба қисм`).
 * - Never invents "без комиссий / без процентов / без дополнительных платежей".
 */
export function renderTariffBlock(tariffFact, {
  language = 'ru',
  includeScheduleForAreaM2x100 = null,
} = {}) {
  if (!tariffFact || tariffFact.factType !== 'TARIFF_PLAN' || tariffFact.verificationStatus !== 'VERIFIED') {
    throw new MarketingApiError('Невозможно сформировать коммерческий блок: тариф не подтверждён в CommercialFactCatalog', {
      code: 'MARKETING_AI_UNVERIFIED_FACT',
      statusCode: 422,
    });
  }

  const cv = tariffFact.canonicalValue;
  const currency = tariffFact.currency || 'USD';
  const isFull = cv.paymentType === 'FULL_PAYMENT';
  const schedule = (Number.isInteger(includeScheduleForAreaM2x100) && includeScheduleForAreaM2x100 > 0)
    ? calculatePaymentPlanSchedule({
      areaM2x100: includeScheduleForAreaM2x100,
      plan: {
        planCode: cv.planCode,
        paymentType: cv.paymentType,
        installmentMonths: cv.installmentMonths,
        downPaymentPct: cv.downPaymentPct,
        pricePerM2Minor: cv.pricePerM2Minor,
      },
      currency,
    })
    : null;

  if (language === 'tg') {
    const pricePerM2Tg = fmtTgCurrencyClean(cv.pricePerM2Minor, currency);
    const lines = isFull
      ? [
        'Пардохти пурра (пешпардохт — 100 фоиз).',
        `Нархи 1 м² — ${pricePerM2Tg}.`,
      ]
      : [
        `Пешпардохт — ${cv.downPaymentPct} фоиз.`,
        `Муҳлати пардохти қисм ба қисм — ${cv.installmentMonths} моҳ.`,
        `Нархи 1 м² — ${pricePerM2Tg}.`,
      ];

    if (schedule) {
      const areaTg = formatTajikPublicText(schedule.areaFormatted);
      lines.push(`Масоҳати хона — ${areaTg}.`);
      lines.push(`Нархи хона — ${fmtTgCurrencyClean(schedule.totalPriceMinor, currency)}.`);
      if (!isFull && schedule.monthlyPaymentMinor > 0) {
        lines.push(`Пардохти моҳона — ${fmtTgCurrencyClean(schedule.monthlyPaymentMinor, currency)}.`);
      }
    }
    return lines.join('\n');
  }

  // Russian deterministic block
  const pricePerM2Ru = fmtRuCurrencyClean(cv.pricePerM2Minor, currency);
  const lines = isFull
    ? [
      'Полная оплата (первоначальный взнос — 100%).',
      `Цена за 1 м² — ${pricePerM2Ru}.`,
    ]
    : [
      `Первоначальный взнос — ${cv.downPaymentPct}%.`,
      `Срок рассрочки — ${cv.installmentMonths} мес.`,
      `Цена за 1 м² — ${pricePerM2Ru}.`,
    ];

  if (schedule) {
    lines.push(`Площадь квартиры — ${schedule.areaFormatted}.`);
    lines.push(`Общая стоимость — ${fmtRuCurrencyClean(schedule.totalPriceMinor, currency)}.`);
    if (!isFull && schedule.monthlyPaymentMinor > 0) {
      lines.push(`Ежемесячный платёж — ${fmtRuCurrencyClean(schedule.monthlyPaymentMinor, currency)}.`);
    }
  }
  return lines.join('\n');
}

/**
 * Deterministic CommercialContentRenderer (M03.7 §7).
 * Renders verified commercial blocks from `CommercialFactCatalog` for selected tariffIds and factIds.
 */
export function renderCommercialBlock({
  catalog,
  selectedTariffIds = [],
  selectedFactIds = [],
  language = 'ru',
  includeScheduleForAreaM2x100 = null,
}) {
  const blocks = [];

  for (const tid of (selectedTariffIds || [])) {
    const tariffFact = catalog.getTariff(tid);
    if (!tariffFact) {
      throw new MarketingApiError(`Неизвестный тариф ${tid} при рендеринге коммерческого блока`, {
        code: 'MARKETING_AI_UNKNOWN_TARIFF_ID',
        statusCode: 422,
      });
    }
    blocks.push(renderTariffBlock(tariffFact, { language, includeScheduleForAreaM2x100 }));
  }

  for (const fid of (selectedFactIds || [])) {
    const fact = catalog.getFact(fid);
    if (!fact || fact.factType === 'TARIFF_PLAN') continue;
    if (fact.factType === 'DISCOUNT' && fact.verificationStatus === 'VERIFIED') {
      const amount = language === 'tg'
        ? fmtTgCurrencyClean(fact.canonicalValue.discountMinor, fact.currency || 'USD')
        : fmtRuCurrencyClean(fact.canonicalValue.discountMinor, fact.currency || 'USD');
      blocks.push(
        language === 'tg'
          ? `Тахфифи тасдиқшуда — ${amount}.`
          : `Подтверждённая скидка — ${amount}.`,
      );
    }
  }

  return blocks.join('\n\n');
}

/**
 * Composes creative text + server-rendered deterministic commercial block
 * according to `commercialBlockOrder` ('BEFORE_COPY' | 'AFTER_COPY').
 */
export function composeCreativeWithCommercialBlock(creativeText, commercialBlock, order = 'AFTER_COPY') {
  const cleanCreative = String(creativeText || '').trim();
  const cleanBlock = String(commercialBlock || '').trim();
  if (!cleanBlock) return cleanCreative;
  if (!cleanCreative) return cleanBlock;
  return order === 'BEFORE_COPY'
    ? `${cleanBlock}\n\n${cleanCreative}`
    : `${cleanCreative}\n\n${cleanBlock}`;
}
