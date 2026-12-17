import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
let currentUser;
let access;
vi.mock('../../../middleware/auth.middleware.js', () => ({ protect: (req, res, next) => { req.user = currentUser; next(); }, restrictTo: () => (req, res, next) => next() }));
vi.mock('../../../middleware/cashDeskAuth.middleware.js', () => ({ resolveCashDeskAccess: vi.fn((req, res, next) => { req.cashDeskAccess = access; next(); }) }));
vi.mock('../deals.repository.js', () => ({ DealsRepository: { findPaymentScope: vi.fn(), recordPayment: vi.fn() } }));
vi.mock('../../tasks/tasks.service.js', () => ({ TasksService: { onDealCreated: vi.fn() } }));
vi.mock('../../dictionaries/dictionaries.repository.js', () => ({ DictionariesRepository: { getItems: vi.fn() } }));
import router from '../deals.router.js';
import { DealsRepository } from '../deals.repository.js';

const app = express(); app.use(express.json()); app.use('/deals', router); app.use((err, req, res, next) => res.status(err.statusCode || 500).json({ message: err.message }));
const manager = extra => ({ id: 13, role: 'SALES_MANAGER', allowed_project_ids: ['3', '4'], permissions: ['access.v2', 'deals.view', 'deals.manage', ...extra] });
const dealOnly = ['deals.payments', 'deals.payments.write'];
const body = { amount_minor: 10000, settlement_method: 'CASH', cash_desk_id: 'akmal', amount_tjs: 950, exchange_rate: 9.5 };
const othersDeal = { responsible_user_id: 2, status: 'SIGNED', project_id: 3 };

beforeEach(() => {
  vi.clearAllMocks();
  currentUser = manager(dealOnly);
  access = { isAdmin: false, dealIncomeDeskIds: ['own', 'akmal'], dealOnlyIncomeDeskIds: ['akmal'], incomeDeskIds: ['own'] };
  DealsRepository.findPaymentScope.mockResolvedValue(othersDeal);
  DealsRepository.recordPayment.mockResolvedValue({ deal: { id: 5, responsible_user_id: 2, passport_number: 'X', lead_name: 'A' }, payment: { id: 77 } });
});

describe('ПКО по чужой сделке своего проекта', () => {
  it('records cash into the deal-only desk and returns the short deal view', async () => {
    const res = await request(app).post('/deals/5/payments').send(body);
    expect(res.status).toBe(201);
    expect(DealsRepository.recordPayment).toHaveBeenCalledWith(5, expect.objectContaining({ cash_desk_id: 'akmal' }), 13);
    expect(res.body.data.deal.project_read_only).toBe(true);
    expect(res.body.data.deal.passport_number).toBeUndefined();
  });
  it('refuses the manager\'s ordinary desk for someone else\'s deal', async () => {
    const res = await request(app).post('/deals/5/payments').send({ ...body, cash_desk_id: 'own' });
    expect(res.status).toBe(403); expect(DealsRepository.recordPayment).not.toHaveBeenCalled();
  });
  it('refuses non-cash', async () => {
    const res = await request(app).post('/deals/5/payments').send({ ...body, settlement_method: 'BANK_TRANSFER' });
    expect(res.status).toBe(403); expect(DealsRepository.recordPayment).not.toHaveBeenCalled();
  });
  it.each([
    [{ ...othersDeal, project_id: 9 }, 'outside own projects'],
    [{ ...othersDeal, status: 'RESERVED' }, 'not signed'],
    [null, 'missing'],
  ])('refuses a deal %j (%s)', async (deal) => {
    DealsRepository.findPaymentScope.mockResolvedValue(deal);
    const res = await request(app).post('/deals/5/payments').send(body);
    expect(res.status).toBe(403); expect(DealsRepository.recordPayment).not.toHaveBeenCalled();
  });
  it('refuses a manager without the write flag', async () => {
    currentUser = manager(['deals.payments']);
    const res = await request(app).post('/deals/5/payments').send(body);
    expect(res.status).toBe(403); expect(DealsRepository.recordPayment).not.toHaveBeenCalled();
  });
  it('keeps own deals as before (ordinary desks allowed, full deal returned)', async () => {
    DealsRepository.findPaymentScope.mockResolvedValue({ ...othersDeal, responsible_user_id: 13 });
    DealsRepository.recordPayment.mockResolvedValue({ deal: { id: 5, responsible_user_id: 13, passport_number: 'X' }, payment: { id: 78 } });
    const res = await request(app).post('/deals/5/payments').send({ ...body, cash_desk_id: 'own' });
    expect(res.status).toBe(201); expect(res.body.data.deal.passport_number).toBe('X');
  });
});
