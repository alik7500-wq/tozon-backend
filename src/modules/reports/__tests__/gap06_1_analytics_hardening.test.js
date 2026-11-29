import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import ExcelJS from 'exceljs';

const mockState = vi.hoisted(() => ({
  users: [],
  leads: [],
  deals: [],
  tasks: [],
  lead_communications: [],
  lead_stage_history: [],
  sales_plans: [],
  user_project_access: [],
  failPlans: false,
  currentUser: { id: 1, role: 'ADMIN', all_projects_access: true }
}));

vi.mock('../../../db/connection.js', () => {
  const makeQuery = (table) => {
    const state = { filters: [], rangeFrom: null, rangeTo: null };
    const builder = {
      select: () => builder,
      is: () => builder,
      eq: (col, val) => { state.filters.push([col, val]); return builder; },
      order: () => builder,
      range: (from, to) => { state.rangeFrom = from; state.rangeTo = to; return builder; },
      async then(resolve) {
        if (table === 'sales_plans' && mockState.failPlans) {
          return resolve({ data: null, error: new Error('SALES_PLANS_DB_ERROR') });
        }
        let rows = [...(mockState[table] || [])];
        for (const [col, val] of state.filters) {
          rows = rows.filter((r) => String(r[col]) === String(val));
        }
        if (state.rangeFrom !== null && state.rangeTo !== null) {
          rows = rows.slice(state.rangeFrom, state.rangeTo + 1);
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

vi.mock('../../../middleware/auth.middleware.js', () => ({
  protect: (req, _res, next) => { req.user = mockState.currentUser; next(); },
  protectOptional: (req, _res, next) => { req.user = mockState.currentUser; next(); }
}));

import leadsRouter from '../../leads/leads.router.js';
import reportsRouter from '../reports.router.js';
import { ManagerPerformanceService } from '../managerPerformance.service.js';

describe('GAP-06.1: Scope, HTTP Routes, 9-Stage History, GAP-08 Tasks & >1000 Pagination', () => {
  let app;

  beforeEach(() => {
    vi.clearAllMocks();
    mockState.failPlans = false;
    mockState.currentUser = { id: 1, role: 'ADMIN', all_projects_access: true };
    mockState.users = [
      { id: 1, name: 'Админ', role: 'ADMIN', is_active: 1, is_sales_rep: false },
      { id: 10, name: 'Менеджер А', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true },
      { id: 20, name: 'Менеджер Б', role: 'SALES_MANAGER', is_active: 1, is_sales_rep: true }
    ];
    mockState.leads = [
      {
        id: 1, full_name: 'Лид А', status: 'LOST', stage: 'LOST',
        responsible_user_id: 20, interested_project_id: 1,
        created_at: '2026-11-10T04:00:00.000Z', updated_at: '2026-11-10T10:00:00.000Z',
        deals: []
      },
      {
        id: 2, full_name: 'Лид Б (микросекунды)', status: 'IN_PROGRESS', stage: 'IN_PROGRESS',
        responsible_user_id: 20, interested_project_id: 2,
        created_at: '2026-11-10T23:59:59.999999+05:00',
        first_response_at: '2026-11-11T03:15:00.000Z',
        first_contact_by_user_id: null, // Unknown actor -> must NOT credit Manager Б!
        deals: []
      }
    ];
    mockState.deals = [
      { id: 101, lead_id: 1, contract_number: 'C-101', status: 'SIGNED', final_price_minor: 1000000, responsible_user_id: 10, signed_at: '2026-11-10T05:00:00.000Z', leads: { id: 1, full_name: 'Лид А', interested_project_id: 1 } }
    ];
    mockState.lead_stage_history = [
      { id: 1, lead_id: 1, from_stage: 'NEW', to_stage: 'MEETING_SCHEDULED', actor_user_id: 10, created_at: '2026-11-10T04:30:00.000Z' },
      { id: 2, lead_id: 1, from_stage: 'MEETING_SCHEDULED', to_stage: 'LOST', actor_user_id: 20, created_at: '2026-11-10T09:00:00.000Z' }
    ];
    mockState.lead_communications = [];
    mockState.tasks = [];
    mockState.sales_plans = [
      { id: 1, period: '2026-11', scope_type: 'DEPARTMENT', target_volume_minor: 5000000, status: 'APPROVED' }
    ];

    app = express();
    app.use('/api/leads', leadsRouter);
    app.use('/api/reports', reportsRouter);
    app.use((err, _req, res, _next) => res.status(err.statusCode || 500).json({ status: 'error', message: err.message }));
  });

  it('1. HTTP tests on BOTH /api/leads/performance and /api/reports/manager-performance + SALES_MANAGER personal-only scope + 404 unknown manager', async () => {
    mockState.currentUser = { id: 10, role: 'SALES_MANAGER', all_projects_access: false, allowed_project_ids: [1] };

    // Both route families work for own personal analytics (never leaking Manager B's lead 2 in project 2!)
    const r1 = await request(app).get('/api/leads/performance?period=custom&startDate=2026-11-10&endDate=2026-11-10');
    const r2 = await request(app).get('/api/reports/manager-performance?period=custom&startDate=2026-11-10&endDate=2026-11-10');
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(r1.body.data.summary.signedDealsCount).toBe(1);
    expect(r1.body.data.systemWide.activeLeadsTotal).toBe(0);
    expect(r1.body.data.funnel).toHaveLength(9);

    // Foreign managerId or projectId -> 403 on summary, drilldown, and Excel on BOTH route families
    expect((await request(app).get('/api/leads/performance?managerId=20')).status).toBe(403);
    expect((await request(app).get('/api/reports/manager-performance/drilldown?managerId=20')).status).toBe(403);
    expect((await request(app).get('/api/reports/manager-performance/export.xlsx?projectId=2')).status).toBe(403);

    // Unknown managerId by ADMIN -> 404 (never falls back to team drilldown!)
    mockState.currentUser = { id: 1, role: 'ADMIN', all_projects_access: true };
    expect((await request(app).get('/api/leads/performance/drilldown?managerId=99999')).status).toBe(404);
  });

  it('2. History-based 9-stage cohort, unknown responder not attributed, [from, to) microseconds, and snapshotChanged', async () => {
    const perf = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10' },
      mockState.currentUser
    );

    // Lead 2 at 2026-11-10T23:59:59.999999+05:00 IS included in 2026-11-10 [from, to)
    expect(perf.summary.newLeadsPeriod).toBe(2);
    // Lead 1 reached MEETING_SCHEDULED in history before moving to LOST!
    const meetingStage = perf.summary.cohortFunnel.stages.find((s) => s.stage === 'MEETING_SCHEDULED');
    expect(meetingStage.count).toBe(1);

    // Lead 2 had unknown responder (first_contact_by_user_id: null) -> NOT credited to Manager B (20)
    const mgrB = perf.managers.find((m) => m.id === 20);
    expect(mgrB.kpi.firstResponseCount).toBe(0);

    // Snapshot change detection between summary and drilldown
    mockState.leads[0].stage = 'SIGNED';
    mockState.leads[0].updated_at = '2026-11-10T11:00:00.000Z';
    const dd = await ManagerPerformanceService.getDrilldownData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10', metric: 'signedDeals', expectedSnapshotHash: perf.snapshotHash },
      mockState.currentUser
    );
    expect(dd.snapshotChanged).toBe(true);
  });

  it('3. GAP-08 task discipline (exact due_at, date-only 18:00 Dushanbe, no-due excluded) & sales_plans error != missing plan', async () => {
    mockState.tasks = [
      // Exact due_at: completed 10 min BEFORE due_at -> on time
      { id: 1, assigned_user_id: 10, status: 'COMPLETED', due_date_only: false, due_at: '2026-11-10T10:00:00.000Z', completed_at: '2026-11-10T09:50:00.000Z' },
      // Date-only 2026-11-10 -> deadline 18:00+05:00 (13:00Z); completed at 13:05Z -> LATE!
      { id: 2, assigned_user_id: 10, status: 'COMPLETED', due_date_only: true, due_date: '2026-11-10', completed_at: '2026-11-10T13:05:00.000Z' },
      // Task WITHOUT deadline -> NOT counted as on-time!
      { id: 3, assigned_user_id: 10, status: 'COMPLETED', due_date: null, due_at: null, completed_at: '2026-11-10T08:00:00.000Z' }
    ];

    mockState.failPlans = true;
    const res = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10' },
      mockState.currentUser
    );
    expect(res.summary.tasksCompletedOnTime).toBe(1);
    expect(res.summary.tasksCompletedLate).toBe(1);
    expect(res.summary.tasksCompletedWithoutDue).toBe(1);
    expect(res.summary.taskDisciplineRate).toBe(50);
    expect(res.summary.planReadError).toBeTruthy();
    expect(res.summary.planAchievementLabel).toBe('Ошибка чтения планов');
  });

  it('4. Paginated fetch processes >1000 leads without silent truncation', async () => {
    mockState.leads = Array.from({ length: 1205 }, (_, i) => ({
      id: i + 1,
      full_name: `Лид ${i + 1}`,
      status: 'NEW',
      stage: 'NEW',
      responsible_user_id: 10,
      interested_project_id: 1,
      created_at: '2026-11-10T05:00:00.000Z',
      deals: []
    }));

    const res = await ManagerPerformanceService.getPerformanceData(
      { period: 'custom', startDate: '2026-11-10', endDate: '2026-11-10' },
      mockState.currentUser
    );
    expect(res.summary.newLeadsPeriod).toBe(1205);
  });
});
