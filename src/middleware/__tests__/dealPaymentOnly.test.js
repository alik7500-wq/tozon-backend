import { describe, it, expect, vi, beforeEach } from 'vitest';
vi.mock('../../db/connection.js', () => ({ getDB: vi.fn(), getServiceDB: vi.fn() }));
import { getServiceDB } from '../../db/connection.js';
import { authorizeSectionRequest } from '../sectionAccess.js';
import { resolveCashDeskAccess, requireCashDeskIncome, requireCashDeskMutation } from '../cashDeskAuth.middleware.js';

const manager = extra => ({ id: 13, role: 'SALES_MANAGER', permissions: ['access.v2', 'deals.view', 'deals.manage', 'finance.payments', ...extra] });
const dealOnly = ['deals.payments', 'deals.payments.write'];
let records = [];
beforeEach(() => {
  records = [{ cash_desk_id: 'sales', can_view: false, can_create_income: true, can_create_expense: false, can_edit: false, can_void: false, can_delete: false, deal_payments_only: true }];
  getServiceDB.mockReturnValue({ from: () => ({ select: () => ({ eq: async () => ({ data: records }) }) }) });
});
const section = (method, originalUrl, user) => authorizeSectionRequest({ method, originalUrl, user, body: {} });

describe('ПКО из сделки без раздела ПКО', () => {
  it('opens only the deal payment route', async () => {
    const user = manager(dealOnly);
    await expect(section('POST', '/api/deals/5/payments', user)).resolves.toBeUndefined();
    await expect(section('POST', '/api/finance/income', user)).rejects.toMatchObject({ statusCode: 403 });
    await expect(section('PATCH', '/api/finance/income/7', user)).rejects.toMatchObject({ statusCode: 403 });
    await expect(section('DELETE', '/api/finance/income/7', user)).rejects.toMatchObject({ statusCode: 403 });
  });
  it('is not granted without the write flag, or to non-sales roles', async () => {
    await expect(section('POST', '/api/deals/5/payments', manager(['deals.payments']))).rejects.toMatchObject({ statusCode: 403 });
    await expect(section('POST', '/api/deals/5/payments', manager([]))).rejects.toMatchObject({ statusCode: 403 });
    const director = { id: 2, role: 'DIRECTOR', permissions: ['access.v2', 'deals.view', ...dealOnly] };
    await expect(section('POST', '/api/deals/5/payments', director)).rejects.toMatchObject({ statusCode: 403 });
  });
  it('deal-only desks never open the PKO menu, desk view, edit, void or delete', async () => {
    const req = { user: manager(dealOnly), method: 'POST', query: {}, body: { cash_desk_id: 'sales' } };
    const next = vi.fn();
    await resolveCashDeskAccess(req, {}, next);
    expect(next).toHaveBeenCalledWith();
    expect(req.cashDeskAccess.dealIncomeDeskIds).toEqual(['sales']);
    expect(req.cashDeskAccess.incomeDeskIds).toEqual([]);
    expect(req.cashDeskAccess.viewableDeskIds).toEqual([]);
    expect(req.cashDeskAccess.cashDeskId).toBeNull();
    expect(req.cashDeskAccess.canEdit).toBe(false);
    expect(req.cashDeskAccess.canVoid).toBe(false);
    expect(req.cashDeskAccess.canDelete).toBe(false);
    const income = vi.fn(); requireCashDeskIncome(req, {}, income);
    expect(income.mock.calls[0][0].statusCode).toBe(403);
    for (const method of ['PATCH', 'DELETE']) {
      const r = { ...req, method, originalUrl: '/api/finance/income/7' };
      const denied = vi.fn(); requireCashDeskMutation(r, {}, denied);
      expect(denied.mock.calls[0][0].statusCode).toBe(403);
    }
  });
  it('keeps ordinary desk rows working as before', async () => {
    records = [{ cash_desk_id: 'own', can_view: true, can_create_income: true, can_create_expense: true }, ...records];
    const req = { user: manager(['finance.payments.write']), method: 'POST', query: {}, body: {} };
    await resolveCashDeskAccess(req, {}, vi.fn());
    expect(req.cashDeskAccess.incomeDeskIds).toEqual(['own']);
    expect(req.cashDeskAccess.dealIncomeDeskIds).toEqual(['own', 'sales']);
    expect(req.cashDeskAccess.cashDeskId).toBe('own');
  });
});
