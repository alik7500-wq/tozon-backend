import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  user: null,
  findAll: vi.fn(),
  getDealById: vi.fn(),
  findOwner: vi.fn(),
  signDeal: vi.fn(),
  cashDesk: vi.fn((_req, res) => res.sendStatus(403)),
  dbFrom: vi.fn()
}));

vi.mock('../../../middleware/auth.middleware.js', async importOriginal => ({
  ...await importOriginal(),
  protect: (req, _res, next) => { req.user = mocks.user; next(); }
}));
vi.mock('../../../middleware/cashDeskAuth.middleware.js', async importOriginal => ({
  ...await importOriginal(),
  resolveCashDeskAccess: mocks.cashDesk
}));
vi.mock('../deals.repository.js', () => ({ DealsRepository: mocks }));
vi.mock('../../../db/connection.js', async importOriginal => ({
  ...await importOriginal(),
  getDB: () => ({ from: mocks.dbFrom })
}));

import dealsRouter from '../deals.router.js';
import financeRouter from '../../finance/finance.router.js';
import { authorizeSectionRequest } from '../../../middleware/sectionAccess.js';

const app = express();
app.use('/api/deals', dealsRouter);
app.use('/api/finance', financeRouter);
app.use((error, _req, res, _next) => res.status(error.statusCode || 500).json({ message: error.message }));

const manager = {
  id: 5,
  role: 'SALES_MANAGER',
  allowed_project_ids: ['2'],
  all_projects_access: true,
  permissions: ['access.v2', 'deals.view', 'finance.debtors']
};
const signedDeal = {
  id: 20, responsible_user_id: 1, project_id: 2, status: 'SIGNED',
  lead_name: 'Buyer', lead_phone: '+992900000001', passport_number: 'TEST',
  payments: [{ id: 7, amount_minor: 1000, status: 'ACTIVE', cash_desk_id: 'desk' }]
};

beforeEach(() => {
  vi.clearAllMocks();
  mocks.user = manager;
  mocks.findAll.mockResolvedValue([signedDeal]);
  mocks.getDealById.mockResolvedValue(signedDeal);
  mocks.findOwner.mockResolvedValue({ responsible_user_id: 1 });
});

describe('project customer records for sales staff', () => {
  it('scopes the list to assigned projects and returns other staff’s deals for reading', async () => {
    const result = await request(app).get('/api/deals?view=project-customers&status=SIGNED');
    expect(result.status).toBe(200);
    expect(result.headers['cache-control']).toBe('no-store');
    const filters = mocks.findAll.mock.lastCall[0];
    expect(filters).toMatchObject({ projectIds: ['2'], status: 'SIGNED' });
    expect(filters.managerId).toBeFalsy();
    const [deal] = result.body.data.deals;
    expect(deal).toMatchObject({ lead_phone: signedDeal.lead_phone, project_read_only: true });
    expect(deal).not.toHaveProperty('passport_number');
    expect(deal.payments[0]).not.toHaveProperty('cash_desk_id');
  });

  it('keeps the default pipeline list restricted to owned deals', async () => {
    const result = await request(app).get('/api/deals');
    expect(result.status).toBe(200);
    expect(result.body.data.deals).toEqual([]);
    expect(mocks.findAll).toHaveBeenCalledWith(expect.objectContaining({ managerId: 5 }));
  });

  it('uses assigned projects for details and denies excluded rows', async () => {
    expect((await request(app).get('/api/deals/20?view=project-customers')).status).toBe(200);
    expect(mocks.getDealById).toHaveBeenLastCalledWith(20, ['2']);
    mocks.getDealById.mockResolvedValueOnce(null);
    expect((await request(app).get('/api/deals/21?view=project-customers')).status).toBe(404);
  });

  it.each([['post', '/api/deals/20/sign'], ['post', '/api/deals/20/payments'], ['patch', '/api/deals/20']])(
    'denies %s %s for another staff member’s deal',
    async (method, url) => {
      expect((await request(app)[method](url)).status).toBe(403);
      expect(mocks.signDeal).not.toHaveBeenCalled();
      expect(mocks.cashDesk).not.toHaveBeenCalled();
    }
  );
});

describe('project payment calendar', () => {
  it('grants calendar read without granting general finance or writes', async () => {
    const req = { user: manager, method: 'GET', originalUrl: '/api/finance/calendar' };
    await expect(authorizeSectionRequest(req)).resolves.toBeUndefined();
    await expect(authorizeSectionRequest({ ...req, originalUrl: '/api/finance/cashflow' })).rejects.toMatchObject({ statusCode: 403 });
    await expect(authorizeSectionRequest({ ...req, method: 'POST' })).rejects.toMatchObject({ statusCode: 403 });
  });

  it('returns an empty calendar with no assigned projects even with a legacy global flag', async () => {
    mocks.user = { ...manager, allowed_project_ids: [] };
    const result = await request(app).get('/api/finance/calendar?year=2026&month=12');
    expect(result.status).toBe(200);
    expect(result.body.data.items).toEqual([]);
    expect(mocks.dbFrom).not.toHaveBeenCalled();
    expect(mocks.cashDesk).not.toHaveBeenCalled();
  });

  it('reads schedules and payments for the scoped deals without requiring a cash desk', async () => {
    const deal = {
      ...signedDeal,
      down_payment_minor: 0,
      leads: { full_name: signedDeal.lead_name, phone: signedDeal.lead_phone },
      units: { floors: { sections: { buildings: { projects: { id: 2, name: 'Plaza-2' } } } } }
    };
    const dealQuery = {
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      is: vi.fn().mockReturnThis(), range: vi.fn().mockResolvedValue({ data: [deal] })
    };
    const schedule = { id: 8, deal_id: 20, payment_number: 1, due_date: '2026-12-09', amount_minor: 1000 };
    const schedules = {
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      range: vi.fn()
        .mockResolvedValueOnce({ data: Array.from({ length: 500 }, (_, id) => ({ ...schedule, id: id + 8, due_date: '2026-11-01' })) })
        .mockResolvedValueOnce({ data: [{ ...schedule, id: 508 }] })
    };
    const payments = {
      select: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      range: vi.fn().mockResolvedValue({ data: [] })
    };
    mocks.dbFrom.mockImplementation(name => ({ deals: dealQuery, deal_payment_schedules: schedules, payments })[name]);
    const result = await request(app).get('/api/finance/calendar?year=2026&month=12');
    expect(result.status).toBe(200);
    expect(result.body.data.items).toEqual([expect.objectContaining({
      deal_id: 20, lead_phone: signedDeal.lead_phone, project_read_only: true, remaining_amount_minor: 1000
    })]);
    expect(dealQuery.in).toHaveBeenCalledWith('units.floors.sections.buildings.project_id', ['2']);
    expect(dealQuery.is).toHaveBeenCalledWith('units.floors.sections.buildings.projects.archived_at', null);
    expect(schedules.in).toHaveBeenCalledWith('deal_id', [20]);
    expect(schedules.range).toHaveBeenNthCalledWith(2, 500, 999);
    expect(payments.in).toHaveBeenCalledWith('deal_id', [20]);
    expect(mocks.cashDesk).not.toHaveBeenCalled();
  });
});
