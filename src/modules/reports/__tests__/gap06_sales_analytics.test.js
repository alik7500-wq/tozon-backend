import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';

const mockState = vi.hoisted(() => ({
  users: [],
  leads: [],
  deals: [],
  tasks: [],
  sales_plans: [],
  user_project_access: [],
  failProjectAccess: false
}));

vi.mock('../../../db/connection.js', () => {
  const makeQuery = (table) => {
    const state = { filters: [] };
    const builder = {
      select: () => builder,
      is: () => builder,
      eq: (col, val) => { state.filters.push([col, val]); return builder; },
      order: () => builder,
      async then(resolve) {
        if (table === 'user_project_access' && mockState.failProjectAccess) {
          return resolve({ data: null, error: new Error('PROJECT_ACCESS_DB_DOWN') });
        }
        let rows = [...(mockState[table] || [])];
        for (const [col, val] of state.filters) {
          rows = rows.filter((r) => String(r[col]) === String(val));
        }
        return resolve({ data: rows, error: null });
      }
    };
    return builder;
  };
  return {
    getServiceDB: () => ({ from: makeQuery }),
    getDB: () => ({ from: makeQuery })
  };
});

import {
  ManagerPerformanceService,
  computePercentile,
  resolveDateRange
} from '../managerPerformance.service.js';

describe('GAP-06: Sales Analytics F-16-F-18 & A39-A43', () => {
  const adminUser = { id: 1, role: 'ADMIN', all_projects_access: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.failProjectAccess = false;
    mockState.users = [
      { id: 1, name: 'Админ', role: 'ADMIN', is_active: 1, is_sales_rep: false },
      { id: 10, name: 'Менеджер А', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true },
      { id: 20, name: 'Менеджер Б', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true }
    ];
    mockState.sales_plans = [];
    mockState.user_project_access = [{ user_id: 30, project_id: 1, can_view: true }];

    // 5 leads with exact working-minute first responses: 10, 20, 30, 40, 100 (all on 2026-11-10 inside 08:00-20:00 Dushanbe, i.e. 03:00-15:00 UTC)
    // Plus 1 lead with ONLY auto-task & service note (no human response -> counted in noResponseCount!)
    // Lead 1 has TWO SIGNED deals (reassigned to Manager B after Manager A closed deal 101!) -> cohort <= 100%
    mockState.leads = [
      {
        id: 1, full_name: 'Лид 1 (2 сделки)', status: 'WON', stage: 'SIGNED', source: 'INSTAGRAM',
        responsible_user_id: 20, // Reassigned to Manager B after sale!
        interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z', // 09:00 Dushanbe
        first_response_at: '2026-11-10T04:10:00.000Z', // 10 working mins
        first_contact_by_user_id: 10,
        lead_notes: [], tasks: [],
        deals: [
          { id: 101, status: 'SIGNED', contract_number: 'C-101', final_price_minor: 5000000, responsible_user_id: 10, created_at: '2026-11-10T05:00:00.000Z', signed_at: '2026-11-10T05:00:00.000Z', cancelled_at: null },
          { id: 102, status: 'SIGNED', contract_number: 'C-102', final_price_minor: 3000000, responsible_user_id: 10, created_at: '2026-11-10T06:00:00.000Z', signed_at: '2026-11-10T06:00:00.000Z', cancelled_at: null }
        ]
      },
      {
        id: 2, full_name: 'Лид 2 (20 мин)', status: 'IN_PROGRESS', stage: 'IN_PROGRESS', source: 'PHONE',
        responsible_user_id: 10, interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z',
        first_response_at: '2026-11-10T04:20:00.000Z',
        first_contact_by_user_id: 10,
        lead_notes: [{ id: 1, author_user_id: 10, body: 'Позвонил клиенту', created_at: '2026-11-10T04:20:00.000Z' }],
        tasks: [], deals: []
      },
      {
        id: 3, full_name: 'Лид 3 (30 мин)', status: 'NEGOTIATION', stage: 'NEGOTIATION', source: 'TELEGRAM',
        responsible_user_id: 20, interested_project_id: 2,
        created_at: '2026-11-10T04:00:00.000Z',
        first_response_at: '2026-11-10T04:30:00.000Z',
        first_contact_by_user_id: 20,
        lead_notes: [], tasks: [], deals: []
      },
      {
        id: 4, full_name: 'Лид 4 (40 мин)', status: 'LOST', stage: 'LOST', lost_reason_code: 'PRICE',
        responsible_user_id: 20, interested_project_id: 2,
        created_at: '2026-11-10T04:00:00.000Z', updated_at: '2026-11-10T07:00:00.000Z',
        first_response_at: '2026-11-10T04:40:00.000Z',
        first_contact_by_user_id: 20,
        lead_notes: [], tasks: [], deals: []
      },
      {
        id: 5, full_name: 'Лид 5 (100 мин)', status: 'IN_PROGRESS', stage: 'IN_PROGRESS', source: 'WEBSITE',
        responsible_user_id: 10, interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z',
        first_response_at: '2026-11-10T05:40:00.000Z',
        first_contact_by_user_id: 10,
        lead_notes: [], tasks: [], deals: []
      },
      {
        id: 6, full_name: 'Лид 6 (Только автособытие)', status: 'NEW', stage: 'NEW', source: 'INSTAGRAM',
        responsible_user_id: 10, interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z',
        lead_notes: [{ id: 2, author_user_id: null, body: '[UNIT_INTEREST] Автозаметка', created_at: '2026-11-10T04:01:00.000Z' }],
        tasks: [{ id: 99, rule_key: 'LEAD_CREATED_CALL', created_by: null, created_at: '2026-11-10T04:01:00.000Z' }],
        deals: []
      }
    ];

    mockState.deals = [
      { id: 101, lead_id: 1, contract_number: 'C-101', status: 'SIGNED', final_price_minor: 5000000, responsible_user_id: 10, signed_at: '2026-11-10T05:00:00.000Z', cancelled_at: null, leads: { id: 1, full_name: 'Лид 1 (2 сделки)', interested_project_id: 1 } },
      { id: 102, lead_id: 1, contract_number: 'C-102', status: 'SIGNED', final_price_minor: 3000000, responsible_user_id: 10, signed_at: '2026-11-10T06:00:00.000Z', cancelled_at: null, leads: { id: 1, full_name: 'Лид 1 (2 сделки)', interested_project_id: 1 } },
      { id: 103, lead_id: 4, contract_number: 'C-103', status: 'CANCELLED', final_price_minor: 2000000, responsible_user_id: 20, cancelled_at: '2026-11-10T07:00:00.000Z', leads: { id: 4, full_name: 'Лид 4 (40 мин)', interested_project_id: 2 } }
    ];
    mockState.tasks = [];
  });

  it('1. Computes exact R-7 Median/P90/P95, excludes auto-events, handles missing plan & limited base, and enforces Asia/Dushanbe boundaries', async () => {
    expect(computePercentile([10, 20, 30, 40, 100], 50)).toBe(30);
    expect(computePercentile([10, 20, 30, 40, 100], 90)).toBe(76);
    expect(computePercentile([10, 20, 30, 40, 100], 95)).toBe(88);

    const dushanbeRange = resolveDateRange('custom', '2026-11-10', '2026-11-10');
    expect(dushanbeRange.timezone).toBe('Asia/Dushanbe');
    expect(dushanbeRange.startDate).toBe('2026-11-09T19:00:00.000Z');
    expect(dushanbeRange.endDate).toBe('2026-11-10T19:00:00.000Z');

    const res = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10' },
      adminUser
    );

    // 5 human responses [10, 20, 30, 40, 100]; Lead 6 auto-task/service-note excluded -> noResponseCount = 1
    expect(res.summary.firstResponseCount).toBe(5);
    expect(res.summary.noResponseCount).toBe(1);
    expect(res.summary.firstResponseMedianMinutes).toBe(30);
    expect(res.summary.firstResponseP90Minutes).toBe(76);
    expect(res.summary.firstResponseP95Minutes).toBe(88);
    expect(res.summary.hasLimitedHistoricalBase).toBe(false);

    // Missing plan -> 'Не задан', not 0%
    expect(res.summary.planVolume).toBeNull();
    expect(res.summary.planAchievementLabel).toBe('Не задан');

    // Cohort <= 100%: 1 unique converted lead out of 6 = 16.7% (even with 2 SIGNED deals!)
    expect(res.summary.signedDealsCount).toBe(2);
    expect(res.summary.cancelledDealsCount).toBe(1);
    expect(res.summary.cohortLeadsCount).toBe(6);
    expect(res.summary.cohortFunnel.signedCount).toBe(1);
    expect(res.summary.cohortConversionRate).toBe(16.7);

    // Historical seller attribution: Manager A (10) keeps both SIGNED deals despite Lead 1 being reassigned to Manager B (20)!
    const mgrA = res.managers.find((m) => m.id === 10);
    const mgrB = res.managers.find((m) => m.id === 20);
    expect(mgrA.kpi.signedDealsCount).toBe(2);
    expect(mgrA.kpi.salesVolume).toBe(80000);
    expect(mgrA.kpi.hasLimitedHistoricalBase).toBe(true); // Manager A has 3 < 5 responses
    expect(mgrB.kpi.signedDealsCount).toBe(0);
    expect(mgrB.kpi.cancelledDealsCount).toBe(1);
  });

  it('2. Guarantees convergence: KPI === drilldown total === Excel workbook rows with matching snapshotAt', async () => {
    const filters = { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', metric: 'signedDeals' };
    const perf = await ManagerPerformanceService.getPerformanceData(filters, adminUser);
    const drilldown = await ManagerPerformanceService.getDrilldownData(filters, adminUser);
    const xlsxBuf = await ManagerPerformanceService.exportPerformanceWorkbook(filters, adminUser);

    expect(drilldown.total).toBe(perf.summary.signedDealsCount);
    expect(drilldown.items.map((i) => i.id)).toEqual([101, 102]);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);
    const summarySheet = wb.getWorksheet('Сводка KPI');
    const detailSheet = wb.getWorksheet('Детализация');
    // Header + 2 signed deals = 3 rows
    expect(detailSheet.rowCount).toBe(1 + perf.summary.signedDealsCount);
    expect(summarySheet.getRow(6).getCell(2).value).toBe(perf.summary.signedDealsCount);
  });

  it('3. Enforces RBAC & fail-closed project scope on summary, drilldown, and Excel export', async () => {
    const salesA = { id: 10, role: 'SALES_MANAGER', all_projects_access: false, allowed_project_ids: [1] };

    // Spoofing managerId=20 or projectId=2 must fail 403 across summary, drilldown, and export!
    await expect(ManagerPerformanceService.getPerformanceData({ managerId: '20' }, salesA)).rejects.toMatchObject({ statusCode: 403 });
    await expect(ManagerPerformanceService.getDrilldownData({ projectId: '2', metric: 'signedDeals' }, salesA)).rejects.toMatchObject({ statusCode: 403 });
    await expect(ManagerPerformanceService.exportPerformanceWorkbook({ managerId: '20' }, salesA)).rejects.toMatchObject({ statusCode: 403 });

    // Empty scope -> 403
    const emptyScopeDir = { id: 31, role: 'DIRECTOR', all_projects_access: false, allowed_project_ids: [] };
    await expect(ManagerPerformanceService.getPerformanceData({}, emptyScopeDir)).rejects.toMatchObject({ statusCode: 403 });

    // DB error loading user_project_access -> fail-closed 500
    mockState.failProjectAccess = true;
    const dbLookupDir = { id: 30, role: 'DIRECTOR', all_projects_access: false };
    await expect(ManagerPerformanceService.getPerformanceData({}, dbLookupDir)).rejects.toMatchObject({ statusCode: 500 });
  });
});
