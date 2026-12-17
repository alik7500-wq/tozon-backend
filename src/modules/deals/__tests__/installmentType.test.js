import { describe, it, expect } from 'vitest';
import { resolveInstallmentType, buildHybridAmounts, prepareInstallmentPlan, prepareInstallmentTypeChange } from '../installmentType.js';

// Owner's sample «График оплаты 36 мес (15% + 40%-5 мес)»: 56 911,75 $, first payment 8 536,76 $.
const SAMPLE = { final: 5691175, down: 853676, months: 36, share: 40, every: 6 };

describe('installment type', () => {
  it('defaults to ANNUITY when not sent (old clients)', () => {
    expect(resolveInstallmentType({ payment_type: 'INSTALLMENT' })).toBe('ANNUITY');
    expect(prepareInstallmentPlan({ payment_type: 'INSTALLMENT' })).toEqual({ installment_type: 'ANNUITY', installment_settings: null });
  });
  it('accepts INCREASING_BALANCE as an annuity-built schedule', () => {
    expect(resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'increasing_balance' })).toBe('INCREASING_BALANCE');
    expect(prepareInstallmentPlan({ payment_type: 'INSTALLMENT', installment_type: 'INCREASING_BALANCE' })).toEqual({ installment_type: 'INCREASING_BALANCE', installment_settings: null });
  });
  it('rejects unknown values and stores ANNUITY for full payment', () => {
    expect(() => resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'BALLOON' })).toThrow(/Неизвестный/);
    expect(resolveInstallmentType({ payment_type: 'FULL', installment_type: 'HYBRID' })).toBe('ANNUITY');
  });
});

describe('hybrid schedule', () => {
  const amounts = buildHybridAmounts(SAMPLE.final - SAMPLE.down, SAMPLE.months, SAMPLE.share, SAMPLE.every);
  it('matches the owner sample to the cent', () => {
    expect(amounts).toHaveLength(36);
    expect(amounts[0]).toBe(53750);
    expect(amounts[5]).toBe(537500);
    expect(amounts.filter((a, i) => (i + 1) % 6 === 0 && i < 35).every((a) => a === 537500)).toBe(true);
    expect(amounts[35]).toBe(537499);
    expect(amounts.reduce((a, b) => a + b, 0) + SAMPLE.down).toBe(SAMPLE.final);
  });
  it('accepts the matching schedule and stores settings', () => {
    const plan = prepareInstallmentPlan({
      payment_type: 'INSTALLMENT', installment_type: 'HYBRID', installment_months: 36,
      final_price_minor: SAMPLE.final, down_payment_minor: SAMPLE.down,
      installment_settings: { regular_share_percent: 40, top_up_every_months: 6 },
      schedules: amounts.map((a) => ({ amount_minor: a })),
    });
    expect(plan).toEqual({ installment_type: 'HYBRID', installment_settings: { regular_share_percent: 40, top_up_every_months: 6 } });
  });
  it('refuses a schedule whose amounts differ from the rule', () => {
    expect(() => prepareInstallmentPlan({
      payment_type: 'INSTALLMENT', installment_type: 'HYBRID', installment_months: 36,
      final_price_minor: SAMPLE.final, down_payment_minor: SAMPLE.down,
      schedules: amounts.map((a, i) => ({ amount_minor: i ? a : a + 1 })),
    })).toThrow(/не совпадают/);
  });
  it('refuses settings out of range', () => {
    expect(() => prepareInstallmentPlan({ payment_type: 'INSTALLMENT', installment_type: 'HYBRID', installment_settings: { regular_share_percent: 100 } })).toThrow(/Доля/);
    expect(() => prepareInstallmentPlan({ payment_type: 'INSTALLMENT', installment_type: 'HYBRID', installment_settings: { top_up_every_months: 1 } })).toThrow(/Доплата/);
  });
  it('always sums to the remaining balance', () => {
    for (const [r, n, s, e] of [[6596200, 40, 40, 6], [100000, 5, 40, 6], [4837499, 37, 35, 4]]) {
      const b = buildHybridAmounts(r, n, s, e);
      expect(b.reduce((x, y) => x + y, 0)).toBe(r);
      expect(Math.min(...b)).toBeGreaterThan(0);
    }
  });
});

describe('prepareInstallmentTypeChange', () => {
  it('accepts a known type with the deal version', () => {
    expect(prepareInstallmentTypeChange({ installment_type: 'increasing_balance', expected_updated_at: '2026-12-17T10:00:00Z' }))
      .toEqual({ installment_type: 'INCREASING_BALANCE', expected_updated_at: '2026-12-17T10:00:00Z' });
  });
  it('adds validated hybrid settings', () => {
    expect(prepareInstallmentTypeChange({ installment_type: 'HYBRID', expected_updated_at: 'x', installment_settings: { regular_share_percent: 15 } }).installment_settings)
      .toEqual({ regular_share_percent: 15, top_up_every_months: 6 });
  });
  it('rejects unknown types and missing version', () => {
    expect(() => prepareInstallmentTypeChange({ installment_type: 'OTHER', expected_updated_at: 'x' })).toThrow();
    expect(() => prepareInstallmentTypeChange({ installment_type: 'ANNUITY' })).toThrow();
  });
});
