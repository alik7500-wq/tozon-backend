import { describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { createMarketingRouter } from '../marketing.router.js';

function createTestApp(user = null) {
  const app = express();
  app.use(express.json());
  const authMiddleware = (req, res, next) => {
    if (!user) return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Auth required' } });
    req.user = user;
    return next();
  };
  app.use('/api/marketing', createMarketingRouter({ authMiddleware }));
  return app;
}

describe('M05.2 — Financial Analytics Dashboard API, RBAC, FX & 7-Sheet Excel Export', () => {
  it('1. enforces auth (401), project isolation on forged project_id (403), invalid filter validation (400) & read-only (405)', async () => {
    const anonApp = createTestApp(null);
    const anonRes = await request(anonApp).get('/api/marketing/analytics/dashboard');
    expect(anonRes.status).toBe(401);

    const scopedApp = createTestApp({ id: 7, role: 'SALES_MANAGER', is_active: true, allowed_project_ids: [101] });
    const okRes = await request(scopedApp).get('/api/marketing/analytics/dashboard?projectId=101');
    expect(okRes.status).toBe(200);
    expect(okRes.body.data.meta.accessibleProjects.map(p => p.projectId)).toEqual([101]);

    // Forged projectId=202 must fail closed with 403
    const forgedRes = await request(scopedApp).get('/api/marketing/analytics/dashboard?projectId=202');
    expect(forgedRes.status).toBe(403);
    expect(forgedRes.body.error.code).toBe('MARKETING_PROJECT_FORBIDDEN');

    // Invalid currency -> 400
    const badCur = await request(scopedApp).get('/api/marketing/analytics/dashboard?projectId=101&currency=EUR');
    expect(badCur.status).toBe(400);

    // Non-GET -> 405
    const postRes = await request(scopedApp).post('/api/marketing/analytics/dashboard').send({});
    expect(postRes.status).toBe(405);
  });

  it('2. returns all 6 dashboard sections, USD/TJS historical FX, Plan-Fact (200/mo unallocated), Data Quality & Zero-PII', async () => {
    const adminApp = createTestApp({ id: 1, role: 'DIRECTOR', is_active: true, all_projects_access: true });

    const usdRes = await request(adminApp)
      .get('/api/marketing/analytics/dashboard?projectId=101&currency=USD&attributionModel=FIRST_TOUCH&reportMode=OPERATIONAL_PERIOD&groupBy=day');
    expect(usdRes.status).toBe(200);
    const d = usdRes.body.data;

    expect(d.meta.sandboxBadge).toBe('SYNTHETIC DATA / SANDBOX');
    expect(d.overview.metrics.adSpendMinor).toBe(150000);
    expect(d.overview.metrics.activeContractValueMinor).toBe(13800000);
    expect(d.overview.metrics.recognizedRevenueMinor).toBe(4000000);
    expect(d.overview.metrics.cashCollectedMinor).toBe(5900000);
    expect(d.overview.metrics.roi.display).toBe('N/A');
    expect(d.funnel.stages).toHaveLength(6);
    expect(d.campaigns.length).toBeGreaterThanOrEqual(2);
    expect(d.planFact.companyMonthlyTarget).toBe(200);
    expect(d.planFact.byProject[0].targetStatus).toBe('UNASSIGNED');
    expect(d.trends.length).toBeGreaterThan(0);
    expect(d.dataQuality.excludedTestRecords.total).toBe(4);
    expect(d.dataQuality.fxAudit.length).toBeGreaterThan(0);
    expect(JSON.stringify(d)).not.toMatch(/test@fb\.com|\+992|dummy data/i);

    // TJS currency uses historical FX rate (10.70 on 2026-11-15)
    const tjsRes = await request(adminApp)
      .get('/api/marketing/analytics/dashboard?projectId=101&currency=TJS');
    expect(tjsRes.status).toBe(200);
    expect(tjsRes.body.data.meta.reportCurrency).toBe('TJS');
    expect(tjsRes.body.data.overview.metrics.adSpendMinor).toBe(1605000); // $1,500 * 10.70 = 16,050 TJS
  });

  it('3. exports 7-sheet Excel workbook whose values match Dashboard API 1-to-1 and enforces project RBAC', async () => {
    const adminApp = createTestApp({ id: 1, role: 'FINANCE_MANAGER', is_active: true, allowed_project_ids: [101] });

    const jsonRes = await request(adminApp).get('/api/marketing/analytics/dashboard?projectId=101&currency=USD');
    const excelRes = await request(adminApp)
      .get('/api/marketing/analytics/export?projectId=101&currency=USD')
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(excelRes.status).toBe(200);
    expect(excelRes.headers['content-type']).toContain('spreadsheetml.sheet');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelRes.body);
    const sheetNames = wb.worksheets.map(ws => ws.name);
    expect(sheetNames).toEqual([
      'Финансовая сводка',
      'Воронка продаж',
      'Рекламные кампании',
      'Сравнение ЖК',
      'План-факт',
      'Качество данных',
      'Методология расчётов',
    ]);

    // Verify exact numeric match between Dashboard JSON and Excel Sheet 1
    const ws1 = wb.getWorksheet('Финансовая сводка');
    const rowsMap = new Map();
    ws1.eachRow((row) => {
      rowsMap.set(String(row.getCell(1).value || ''), row.getCell(2).value);
    });
    const m = jsonRes.body.data.overview.metrics;
    expect(rowsMap.get('Рекламные расходы (Ad Spend)')).toBe(m.adSpendMinor / 100);
    expect(rowsMap.get('Стоимость действующих договоров (Contract Value)')).toBe(m.activeContractValueMinor / 100);
    expect(rowsMap.get('Признанная выручка (Recognized Revenue)')).toBe(m.recognizedRevenueMinor / 100);
    expect(rowsMap.get('Фактические поступления (Cash Collected)')).toBe(m.cashCollectedMinor / 100);
    expect(rowsMap.get('ROI')).toBe('N/A');

    // Export blocks unauthorized project
    const forbiddenExport = await request(adminApp).get('/api/marketing/analytics/export?projectId=202');
    expect(forbiddenExport.status).toBe(403);
  });
});
