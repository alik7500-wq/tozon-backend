import { AppError } from '../../shared/errors/errorHandler.js';

export const INSTALLMENT_TYPES = Object.freeze(['ANNUITY', 'HYBRID', 'INCREASING_BALANCE']);
// Types with an agreed schedule calculation. INCREASING_BALANCE is created as an annuity;
// after a partial payment the database trigger spreads the shortfall equally over later months
// (migration 20261217110000_increasing_balance_rebalance.sql).
export const CALCULATED_INSTALLMENT_TYPES = Object.freeze(['ANNUITY', 'HYBRID', 'INCREASING_BALANCE']);

export const HYBRID_DEFAULTS = Object.freeze({ regular_share_percent: 40, top_up_every_months: 6 });

/**
 * Hybrid schedule (owner's sample «График оплаты 36 мес (15% + 40%-5 мес)»):
 * base = remaining / months. In ordinary months the buyer pays share% of base.
 * Every N-th month a top-up brings the period back to N full base payments:
 * (N − (N−1)·share)·base. The last payment closes the balance, so the total is exact.
 * Amounts are in minor units (cents).
 */
export function buildHybridAmounts(remainingMinor, months, sharePercent, everyMonths) {
  const r = Number(remainingMinor), n = Number(months), s = Number(sharePercent) / 100, every = Number(everyMonths);
  const regular = Math.round((r * s) / n);
  const topUp = Math.round((r * (every - (every - 1) * s)) / n);
  const amounts = [];
  let sum = 0;
  for (let i = 1; i < n; i++) {
    const a = i % every === 0 ? topUp : regular;
    amounts.push(a);
    sum += a;
  }
  amounts.push(r - sum);
  return amounts;
}

export function resolveHybridSettings(raw = {}) {
  const share = Number(raw?.regular_share_percent ?? HYBRID_DEFAULTS.regular_share_percent);
  const every = Number(raw?.top_up_every_months ?? HYBRID_DEFAULTS.top_up_every_months);
  if (!Number.isFinite(share) || share <= 0 || share >= 100 || Math.round(share * 100) !== share * 100) {
    throw new AppError('Доля платежа в обычные месяцы должна быть больше 0% и меньше 100%', 400);
  }
  if (!Number.isInteger(every) || every < 2 || every > 60) {
    throw new AppError('Доплата должна приходиться на каждый 2–60-й месяц', 400);
  }
  return { regular_share_percent: share, top_up_every_months: every };
}

export function resolveInstallmentType(data = {}) {
  const raw = data.installment_type;
  if (raw === undefined || raw === null || raw === '') return 'ANNUITY';
  const type = String(raw).trim().toUpperCase();
  if (!INSTALLMENT_TYPES.includes(type)) throw new AppError('Неизвестный тип рассрочки', 400);
  if (!['INSTALLMENT', 'PARTIAL_BARTER'].includes(data.payment_type)) return 'ANNUITY';
  if (!CALCULATED_INSTALLMENT_TYPES.includes(type)) throw new AppError('Расчёт этого типа рассрочки ещё настраивается. Выберите другой тип.', 400);
  return type;
}

/** Validates a new deal's installment type and returns the columns to store. */
export function prepareInstallmentPlan(data = {}) {
  const installment_type = resolveInstallmentType(data);
  if (installment_type !== 'HYBRID') return { installment_type, installment_settings: null };
  const settings = resolveHybridSettings(data.installment_settings);
  const months = Number(data.installment_months);
  const remaining = Number(data.final_price_minor) - Number(data.down_payment_minor || 0);
  const schedules = Array.isArray(data.schedules) ? data.schedules : [];
  if (!Number.isInteger(months) || months < 1 || schedules.length !== months || !(remaining > 0)) {
    throw new AppError('График гибридной рассрочки не совпадает со сроком', 400);
  }
  const expected = buildHybridAmounts(remaining, months, settings.regular_share_percent, settings.top_up_every_months);
  const sent = schedules.map((s) => Number(s.amount_minor));
  if (expected.some((a, i) => a !== sent[i])) {
    throw new AppError('Суммы гибридного графика не совпадают с расчётом. Откройте шаг «Рассрочка/График» заново.', 400);
  }
  return { installment_type, installment_settings: settings };
}

/** Validates a request to change the installment type of an existing contract. */
export function prepareInstallmentTypeChange(data = {}) {
  const raw = data.installment_type;
  const type = String(raw ?? '').trim().toUpperCase();
  if (!INSTALLMENT_TYPES.includes(type)) throw new AppError('Неизвестный тип рассрочки', 400);
  if (!CALCULATED_INSTALLMENT_TYPES.includes(type)) throw new AppError('Расчёт этого типа рассрочки ещё настраивается. Выберите другой тип.', 400);
  if (!data.expected_updated_at) throw new AppError('Откройте карточку сделки заново и повторите', 409);
  const changes = { installment_type: type, expected_updated_at: String(data.expected_updated_at) };
  if (type === 'HYBRID') changes.installment_settings = resolveHybridSettings(data.installment_settings);
  return changes;
}
