import { describe, it, expect, vi, beforeEach } from 'vitest';
import ExcelJS from 'exceljs';

const mockState = vi.hoisted(() => ({
  users: [],
  leads: [],
  deals: [],
  tasks: [],
  lead_communications: [],
  lead_stage_history: [],
  sales_plans: []
}));

vi.mock('../../../db/connection.js', () => {
  const makeQuery = (table) => {
    const state = { eqFilters: [], inFilters: [], gtId: null, limitVal: null };
    const builder = {
      select: () => builder,
      is: () => builder,
      eq: (col, val) => { state.eqFilters.push([col, val]); return builder; },
      in: (col, vals) => { state.inFilters.push([col, vals]); return builder; },
      gt: (col, val) => { if (col === 'id') state.gtId = Number(val); return builder; },
      order: () => builder,
      limit: (n) => { state.limitVal = Number(n); return builder; },
      async then(resolve) {
        let rows = [...(mockState[table] || [])].sort((a, b) => Number(a.id) - Number(b.id));
        for (const [col, val] of state.eqFilters) {
          rows = rows.filter((r) => String(r[col]) === String(val));
        }
        for (const [col, vals] of state.inFilters) {
          const set = new Set((vals || []).map(String));
          rows = rows.filter((r) => set.has(String(r[col])));
        }
        if (state.gtId !== null) {
          rows = rows.filter((r) => Number(r.id) > state.gtId);
        }
        if (state.limitVal !== null) {
          rows = rows.slice(0, state.limitVal);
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

import { ManagerPerformanceService } from '../managerPerformance.service.js';

describe('GAP-06.2: Selected Manager Consistency, Confirmed History, Hash Sensitivity & Keyset Limit', () => {
  const adminUser = { id: 1, role: 'ADMIN', all_projects_access: true };

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.users = [
      { id: 1, name: 'Админ', role: 'ADMIN', is_active: 1, is_sales_rep: false },
      { id: 10, name: 'Менеджер А', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true },
      { id: 20, name: 'Менеджер Б', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true }
    ];
    mockState.leads = [
      {
        id: 1, full_name: 'Прямой договор', status: 'WON', stage: 'SIGNED',
        responsible_user_id: 10, interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z', updated_at: '2026-11-10T06:00:00.000Z',
        deals: [{ id: 101, status: 'SIGNED', contract_number: 'C-101', final_price_minor: 5000000, responsible_user_id: 10, signed_at: '2026-11-10T06:00:00.000Z', cancelled_at: null }]
      },
      {
        id: 2, full_name: 'Старый LOST (отредактирован в ноябре)', status: 'LOST', stage: 'LOST',
        responsible_user_id: 20, // reassigned later
        interested_project_id: 1,
        created_at: '2026-10-01T04:00:00.000Z', updated_at: '2026-11-10T08:00:00.000Z',
        deals: []
      }
    ];
    mockState.deals = [
      { id: 101, lead_id: 1, contract_number: 'C-101', status: 'SIGNED', final_price_minor: 5000000, responsible_user_id: 10, signed_at: '2026-11-10T06:00:00.000Z', leads: { id: 1, full_name: 'Прямой договор', interested_project_id: 1 } }
    ];
    mockState.lead_stage_history = [
      // Lead 1 jumped NEW -> SIGNED directly (no MEETING_SCHEDULED / SHOWING_DONE!)
      { id: 1, lead_id: 1, from_stage: 'NEW', to_stage: 'SIGNED', actor_user_id: 10, created_at: '2026-11-10T06:00:00.000Z' },
      // Lead 2 became LOST in October by Manager 10 (even though updated_at is in November!)
      { id: 2, lead_id: 2, from_stage: 'NEW', to_stage: 'LOST', actor_user_id: 10, created_at: '2026-10-05T08:00:00.000Z' }
    ];
    mockState.lead_communications = [
      { id: 1, lead_id: 1, actor_user_id: 10, event_type: 'CONNECTED_CALL', occurred_at: '2026-11-10T04:15:00.000Z' }
    ];
    mockState.tasks = [
      { id: 1, lead_id: 1, assigned_user_id: 10, status: 'OPEN', due_date: '2026-11-12', due_at: null, due_date_only: true }
    ];
    mockState.sales_plans = [
      { id: 1, period: '2026-11', scope_type: 'MANAGER', manager_id: 10, target_volume_minor: 10000000, status: 'APPROVED' }
    ];
  });

  it('1. Selected managerId aligns summary, funnel, systemWide, drilldown, and Excel (teamWide kept separate)', async () => {
    const filters = { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', managerId: '10', metric: 'signedDeals' };
    const perf = await ManagerPerformanceService.getPerformanceData(filters, adminUser);
    const dd = await ManagerPerformanceService.getDrilldownData(filters, adminUser);
    const xlsxBuf = await ManagerPerformanceService.exportPerformanceWorkbook(filters, adminUser);

    expect(perf.summary.signedDealsCount).toBe(1);
    expect(perf.systemWide.scope).toBe('SELECTED_MANAGER');
    expect(perf.systemWide.activeLeadsTotal).toBe(0);
    expect(perf.teamWide.scope).toBe('TEAM');
    expect(perf.funnel.find((s) => s.status === 'SIGNED').count).toBe(1);
    expect(perf.funnel.find((s) => s.status === 'LOST').count).toBe(0); // Lead 2 belongs to Manager 20!

    expect(dd.total).toBe(perf.summary.signedDealsCount);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(xlsxBuf);
    expect(wb.getWorksheet('Сводка KPI').getRow(6).getCell(2).value).toBe(perf.summary.signedDealsCount);
    expect(wb.getWorksheet('Детализация').rowCount).toBe(1 + perf.summary.signedDealsCount);
  });

  it('2. Direct NEW->SIGNED transition does NOT synthetically backfill MEETING_SCHEDULED or SHOWING_DONE', async () => {
    const perf = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', managerId: '10' },
      adminUser
    );
    const stages = perf.summary.cohortFunnel.stages;
    expect(stages.find((s) => s.stage === 'NEW').count).toBe(1);
    expect(stages.find((s) => s.stage === 'SIGNED').count).toBe(1);
    expect(stages.find((s) => s.stage === 'MEETING_SCHEDULED').count).toBe(0);
    expect(stages.find((s) => s.stage === 'SHOWING_DONE').count).toBe(0);
  });

  it('3. Editing an old LOST lead does NOT create a new loss in current period; October query attributes it to historical actor (10)', async () => {
    const nov = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-01', endDate: '2026-11-30' },
      adminUser
    );
    expect(nov.summary.lostLeadsCount).toBe(0);

    const oct = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-10-01', endDate: '2026-10-31' },
      adminUser
    );
    expect(oct.summary.lostLeadsCount).toBe(1);
    expect(oct.managers.find((m) => m.id === 10).kpi.lostLeadsCount).toBe(1);
    expect(oct.managers.find((m) => m.id === 20).kpi.lostLeadsCount).toBe(0);
  });

  it('4. Changing ONLY a communication, plan, or task deadline triggers snapshotChanged', async () => {
    const baseFilters = { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', managerId: '10' };
    const p1 = await ManagerPerformanceService.getPerformanceData(baseFilters, adminUser);

    // Mutate only communication
    mockState.lead_communications.push({ id: 2, lead_id: 1, actor_user_id: 10, event_type: 'OUTBOUND_MESSAGE', occurred_at: '2026-11-10T04:20:00.000Z' });
    const d1 = await ManagerPerformanceService.getDrilldownData({ ...baseFilters, expectedSnapshotHash: p1.snapshotHash }, adminUser);
    expect(d1.snapshotChanged).toBe(true);

    // Mutate only plan
    mockState.sales_plans[0].target_volume_minor = 20000000;
    const d2 = await ManagerPerformanceService.getDrilldownData({ ...baseFilters, expectedSnapshotHash: d1.snapshotHash }, adminUser);
    expect(d2.snapshotChanged).toBe(true);

    // Mutate only task deadline
    mockState.tasks[0].due_date = '2026-11-15';
    const d3 = await ManagerPerformanceService.getDrilldownData({ ...baseFilters, expectedSnapshotHash: d2.snapshotHash }, adminUser);
    expect(d3.snapshotChanged).toBe(true);
  });

  it('5. Keyset pagination handles multi-page reads and throws explicit 413 ANALYTICS_LIMIT_EXCEEDED when defensive limit is exceeded', async () => {
    mockState.leads = Array.from({ length: 5 }, (_, i) => ({
      id: i + 1, full_name: `L${i + 1}`, status: 'NEW', stage: 'NEW',
      responsible_user_id: 10, interested_project_id: 1, created_at: '2026-11-10T05:00:00.000Z', deals: []
    }));

    // Multi-page keyset read (_pageSize=2, _maxRows=5) succeeds with all 5 rows
    const ok = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', _pageSize: 2, _maxRows: 5 },
      adminUser
    );
    expect(ok.summary.newLeadsPeriod).toBe(5);

    // Exceeding defensive limit (_maxRows=4 when 5 rows exist) throws explicit 413 instead of silent truncation!
    await expect(
      ManagerPerformanceService.getPerformanceData(
        { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', _pageSize: 2, _maxRows: 4 },
        adminUser
      )
    ).rejects.toMatchObject({ statusCode: 413, code: 'ANALYTICS_LIMIT_EXCEEDED' });
  });
});
