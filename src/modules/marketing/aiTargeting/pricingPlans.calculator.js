import { MarketingApiError } from '../errors/marketingErrors.js';
import { formatAreaM2x100, formatMinorToCurrency } from './commercialDataNormalizer.js';

/**
 * Owner-approved TOZON PLAZA commercial pricing matrix (11 payment plans).
 * Stored in CRM context (NEVER hardcoded in AI SYSTEM_INSTRUCTIONS).
 * All prices are integer minor units (USD cents per m²).
 */
export const TOZON_PLAZA_PAYMENT_PLANS = Object.freeze([
  // 36-month installment plans
  Object.freeze({ tariffId: 'TP36_DP00', planCode: 'PLAN_36M_DP0', paymentType: 'INSTALLMENT', installmentMonths: 36, downPaymentPct: 0, pricePerM2Minor: 65000 }),
  Object.freeze({ tariffId: 'TP36_DP05', planCode: 'PLAN_36M_DP5', paymentType: 'INSTALLMENT', installmentMonths: 36, downPaymentPct: 5, pricePerM2Minor: 63000 }),
  Object.freeze({ tariffId: 'TP36_DP15', planCode: 'PLAN_36M_DP15', paymentType: 'INSTALLMENT', installmentMonths: 36, downPaymentPct: 15, pricePerM2Minor: 59900 }),
  Object.freeze({ tariffId: 'TP36_DP30', planCode: 'PLAN_36M_DP30', paymentType: 'INSTALLMENT', installmentMonths: 36, downPaymentPct: 30, pricePerM2Minor: 58900 }),
  Object.freeze({ tariffId: 'TP36_DP50', planCode: 'PLAN_36M_DP50', paymentType: 'INSTALLMENT', installmentMonths: 36, downPaymentPct: 50, pricePerM2Minor: 57900 }),

  // 40-month installment plans
  Object.freeze({ tariffId: 'TP40_DP00', planCode: 'PLAN_40M_DP0', paymentType: 'INSTALLMENT', installmentMonths: 40, downPaymentPct: 0, pricePerM2Minor: 70000 }),
  Object.freeze({ tariffId: 'TP40_DP05', planCode: 'PLAN_40M_DP5', paymentType: 'INSTALLMENT', installmentMonths: 40, downPaymentPct: 5, pricePerM2Minor: 68000 }),
  Object.freeze({ tariffId: 'TP40_DP15', planCode: 'PLAN_40M_DP15', paymentType: 'INSTALLMENT', installmentMonths: 40, downPaymentPct: 15, pricePerM2Minor: 62000 }),
  Object.freeze({ tariffId: 'TP40_DP30', planCode: 'PLAN_40M_DP30', paymentType: 'INSTALLMENT', installmentMonths: 40, downPaymentPct: 30, pricePerM2Minor: 60900 }),
  Object.freeze({ tariffId: 'TP40_DP50', planCode: 'PLAN_40M_DP50', paymentType: 'INSTALLMENT', installmentMonths: 40, downPaymentPct: 50, pricePerM2Minor: 58900 }),

  // 100% full payment plan (NEVER advertise as installment price)
  Object.freeze({ tariffId: 'TP_FULL_PAYMENT', planCode: 'PLAN_FULL_DP100', paymentType: 'FULL_PAYMENT', installmentMonths: 0, downPaymentPct: 100, pricePerM2Minor: 55000 }),
]);

/**
 * Deterministically calculates apartment total price, down payment, remaining balance,
 * and monthly installment schedule using integer minor-unit arithmetic (zero float drift).
 * The final installment absorbs any rounding remainder so the schedule sum equals
 * `remainingBalanceMinor` exactly (AGENTS.md §19–§20).
 */
export function calculatePaymentPlanSchedule({ areaM2x100, plan, currency = 'USD' }) {
  if (!Number.isInteger(areaM2x100) || areaM2x100 <= 0) {
    throw new MarketingApiError(`Некорректная площадь квартиры (areaM2x100=${areaM2x100})`, {
      code: 'MARKETING_INVALID_AREA',
      statusCode: 400,
    });
  }
  if (!plan || !Number.isInteger(plan.pricePerM2Minor) || plan.pricePerM2Minor <= 0) {
    throw new MarketingApiError('Некорректный тарифный план оплаты', {
      code: 'MARKETING_INVALID_PAYMENT_PLAN',
      statusCode: 400,
    });
  }

  const totalPriceMinor = Math.round((areaM2x100 * plan.pricePerM2Minor) / 100);
  const isFullPayment = plan.paymentType === 'FULL_PAYMENT' || plan.downPaymentPct === 100 || plan.installmentMonths === 0;
  const downPaymentMinor = isFullPayment
    ? totalPriceMinor
    : Math.round((totalPriceMinor * plan.downPaymentPct) / 100);
  const remainingBalanceMinor = totalPriceMinor - downPaymentMinor;

  let baseMonthlyMinor = 0;
  let lastMonthPaymentMinor = 0;
  if (!isFullPayment) {
    if (!Number.isInteger(plan.installmentMonths) || plan.installmentMonths <= 0) {
      throw new MarketingApiError('Некорректный срок рассрочки', {
        code: 'MARKETING_INVALID_PAYMENT_PLAN',
        statusCode: 400,
      });
    }
    baseMonthlyMinor = Math.floor(remainingBalanceMinor / plan.installmentMonths);
    lastMonthPaymentMinor = remainingBalanceMinor - baseMonthlyMinor * (plan.installmentMonths - 1);
  }

  return {
    planCode: plan.planCode,
    paymentType: isFullPayment ? 'FULL_PAYMENT' : 'INSTALLMENT',
    installmentMonths: isFullPayment ? 0 : plan.installmentMonths,
    downPaymentPct: plan.downPaymentPct,
    areaM2x100,
    areaFormatted: formatAreaM2x100(areaM2x100),
    currency,
    pricePerM2Minor: plan.pricePerM2Minor,
    totalPriceMinor,
    downPaymentMinor,
    remainingBalanceMinor,
    monthlyPaymentMinor: baseMonthlyMinor,
    lastMonthPaymentMinor,
    formatted: {
      pricePerM2: `${formatMinorToCurrency(plan.pricePerM2Minor, currency)}/м²`,
      totalPrice: formatMinorToCurrency(totalPriceMinor, currency),
      downPayment: formatMinorToCurrency(downPaymentMinor, currency),
      remainingBalance: formatMinorToCurrency(remainingBalanceMinor, currency),
      monthlyPayment: isFullPayment ? null : formatMinorToCurrency(baseMonthlyMinor, currency),
      lastMonthPayment: isFullPayment ? null : formatMinorToCurrency(lastMonthPaymentMinor, currency),
    },
  };
}

/**
 * Produces an LLM-safe normalized representation of CRM payment plans
 * with ZERO `*_minor` fields.
 */
export function normalizePaymentPlansForAi(plans = [], { sampleAreaM2x100 = null, currency = 'USD' } = {}) {
  return (plans || []).map((plan) => {
    const base = {
      planCode: plan.planCode,
      paymentType: plan.paymentType,
      installmentMonths: plan.installmentMonths,
      downPaymentPct: plan.downPaymentPct,
      pricePerM2Formatted: `${formatMinorToCurrency(plan.pricePerM2Minor, currency)}/м²`,
      isFullPaymentOnly: plan.paymentType === 'FULL_PAYMENT',
    };
    if (Number.isInteger(sampleAreaM2x100) && sampleAreaM2x100 > 0) {
      const calc = calculatePaymentPlanSchedule({ areaM2x100: sampleAreaM2x100, plan, currency });
      base.sampleCalculation = {
        areaFormatted: calc.areaFormatted,
        totalPriceFormatted: calc.formatted.totalPrice,
        downPaymentFormatted: calc.formatted.downPayment,
        remainingBalanceFormatted: calc.formatted.remainingBalance,
        monthlyPaymentFormatted: calc.formatted.monthlyPayment,
        lastMonthPaymentFormatted: calc.formatted.lastMonthPayment,
      };
    }
    return base;
  });
}
