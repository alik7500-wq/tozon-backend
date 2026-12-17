import { describe, it, expect } from 'vitest';
import { resolveInstallmentType } from '../installmentType.js';

describe('resolveInstallmentType', () => {
  it('defaults to ANNUITY when not sent (old clients)', () => {
    expect(resolveInstallmentType({ payment_type: 'INSTALLMENT' })).toBe('ANNUITY');
    expect(resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: '' })).toBe('ANNUITY');
  });
  it('accepts ANNUITY in any case', () => {
    expect(resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'annuity' })).toBe('ANNUITY');
    expect(resolveInstallmentType({ payment_type: 'PARTIAL_BARTER', installment_type: 'ANNUITY' })).toBe('ANNUITY');
  });
  it('refuses types whose calculation is not configured yet', () => {
    expect(() => resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'HYBRID' })).toThrow(/настраивается/);
    expect(() => resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'INCREASING_BALANCE' })).toThrow(/настраивается/);
  });
  it('rejects unknown values', () => {
    expect(() => resolveInstallmentType({ payment_type: 'INSTALLMENT', installment_type: 'BALLOON' })).toThrow(/Неизвестный/);
  });
  it('stores ANNUITY for full payment deals', () => {
    expect(resolveInstallmentType({ payment_type: 'FULL', installment_type: 'HYBRID' })).toBe('ANNUITY');
  });
});
