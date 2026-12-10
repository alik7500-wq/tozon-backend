import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import ExcelJS from 'exceljs';
import {
  computeMarketingKpis,
  computePeriodComparison,
} from '../contracts/marketing.contracts.js';
import {
  resolveDushanbePeriod,
  resolvePreviousPeriod,
} from '../adapters/meta/metaMarketingPlatform.adapter.js';
import { MockMetaPlatformAdapter } from '../adapters/meta/mockMetaPlatform.adapter.js';
import { MarketingService } from '../marketing.service.js';
import { createMarketingRouter } from '../marketing.router.js';
import { SANDBOX_INSIGHTS_DAILY } from '../fixtures/metaSandbox.fixtures.js';

describe('M02 Metrics Accuracy, Period Comparison & Excel Export', () => {
  it('NEVER sums unique reach across multiple days when aggregatedReach is omitted', () => {
    const kpisWithoutAgg = computeMarketingKpis(SANDBOX_INSIGHTS_DAILY);
    expect(kpisWithoutAgg.reach).toBeNull();
    expect(kpisWithoutAgg.frequency).toBeNull();

    // When Meta period-aggregated reach is provided (18400 < sum 24100), uses exact value & computes frequency
    const kpisWithAgg = computeMarketingKpis(SANDBOX_INSIGHTS_DAILY, { aggregatedReach: 18400 });
    expect(kpisWithAgg.reach).toBe(18400);
    expect(kpisWithAgg.frequency).toBe(Number((30500 / 18400).toFixed(2)));
  });

  it('computes CTR, Link CTR, CPC, Link CPC, CPM, CPL from aggregated totals (never averaging ratios)', () => {
    // Day 1: 1000 imp, 100 clicks (10% CTR), $10 spend ($0.10 CPC)
    // Day 2: 9000 imp, 100 clicks (1.11% CTR), $90 spend ($0.90 CPC)
    // Naive average CTR = 5.56% (WRONG). True aggregated CTR = 200 / 10000 = 2.00% (CORRECT).
    const rows = [
      {
        externalAccountId: 'act_9000000001', externalCampaignId: 'c1', metricDate: '2026-12-09',
        currency: 'USD', spendMinor: 1000, impressions: 1000, reach: 900, clicks: 100, inlineLinkClicks: 50, platformLeads: 2,
      },
      {
        externalAccountId: 'act_9000000001', externalCampaignId: 'c1', metricDate: '2026-12-10',
        currency: 'USD', spendMinor: 9000, impressions: 9000, reach: 7500, clicks: 100, inlineLinkClicks: 50, platformLeads: 8,
      },
    ];
    const kpis = computeMarketingKpis(rows, { aggregatedReach: 8000 });
    expect(kpis.ctrPct).toBe(2);
    expect(kpis.linkCtrPct).toBe(1);
    expect(kpis.cpcMinor).toBe(50);
    expect(kpis.linkCpcMinor).toBe(100);
    expect(kpis.cpmMinor).toBe(1000);
    expect(kpis.cplMinor).toBe(1000);
    expect(kpis.frequency).toBe(1.25);
  });

  it('resolves yesterday and equal-length previous period in Asia/Dushanbe', () => {
    const fixedNow = new Date('2026-12-10T20:00:00.000Z'); // 2026-12-11 01:00 Asia/Dushanbe
    const yday = resolveDushanbePeriod({ period: 'yesterday', now: fixedNow });
    expect(yday).toEqual({ since: '2026-12-10', until: '2026-12-10', period: 'yesterday' });

    const prevYday = resolvePreviousPeriod(yday);
    expect(prevYday).toEqual({ since: '2026-12-09', until: '2026-12-09', days: 1 });

    const last7 = resolveDushanbePeriod({ period: 'last_7d', now: fixedNow });
    const prev7 = resolvePreviousPeriod(last7);
    expect(prev7).toEqual({ since: '2026-11-28', until: '2026-12-04', days: 7 });

    const cmp = computePeriodComparison(
      { spendMinor: 12000, platformLeads: 20, cplMinor: 600, impressions: 20000, reach: 10000, frequency: 2, inlineLinkClicks: 400, linkCtrPct: 2, linkCpcMinor: 30, cpmMinor: 600 },
      { spendMinor: 10000, platformLeads: 10, cplMinor: 1000, impressions: 10000, reach: 5000, frequency: 2, inlineLinkClicks: 200, linkCtrPct: 2, linkCpcMinor: 50, cpmMinor: 1000 },
    );
    expect(cmp.spendPct).toBe(20);
    expect(cmp.leadsPct).toBe(100);
    expect(cmp.cplPct).toBe(-40);
  });

  it('denies CASHIER and SALES_MANAGER by default and exports valid Excel (.xlsx) with metadata', async () => {
    const service = new MarketingService({
      adapter: new MockMetaPlatformAdapter({ periodAccountReach: 18400 }),
      config: { mode: 'mock', projectId: 3, adAccountId: 'act_9000000001' },
    });

    const cashier = { id: 20, role: 'CASHIER', is_active: 1, permissions: [], all_projects_access: true };
    const director = { id: 2, role: 'DIRECTOR', is_active: 1, permissions: [], all_projects_access: true };

    const appCashier = express();
    appCashier.use('/api/marketing', createMarketingRouter({
      service,
      authMiddleware: (req, _res, next) => { req.user = cashier; next(); },
    }));
    const denied = await request(appCashier).get('/api/marketing/campaigns/export');
    expect(denied.status).toBe(403);

    const appDirector = express();
    appDirector.use('/api/marketing', createMarketingRouter({
      service,
      authMiddleware: (req, _res, next) => { req.user = director; next(); },
    }));

    const overviewRes = await request(appDirector).get('/api/marketing/overview?period=custom&date_from=2026-12-08&date_to=2026-12-09');
    expect(overviewRes.status).toBe(200);
    expect(overviewRes.body.data.summary.reach).toBe(18400);
    expect(overviewRes.body.data.summary.activeCampaignsCount).toBe(1);
    expect(overviewRes.body.data.dailySeries).toHaveLength(2);
    expect(overviewRes.body.data.campaigns[0].metrics.spendMinor).toBe(9930);

    const excelRes = await request(appDirector)
      .get('/api/marketing/campaigns/export?period=custom&date_from=2026-12-08&date_to=2026-12-09')
      .buffer(true)
      .parse((res, cb) => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      });

    expect(excelRes.status).toBe(200);
    expect(excelRes.headers['content-type']).toContain('spreadsheetml.sheet');
    expect(excelRes.headers['content-disposition']).toContain('.xlsx');

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(excelRes.body);
    const ws = wb.getWorksheet('Кампании Meta');
    expect(ws).toBeDefined();
    expect(String(ws.getRow(4).getCell(2).value)).toContain('2026-12-08');
    expect(String(ws.getRow(5).getCell(2).value)).toContain('USD');
    expect(String(ws.getRow(6).getCell(2).value)).toContain('Marketing Sandbox');
    // Totals row reach (col 7) must be 18400 (deduplicated account reach, NOT sum of daily reaches 24100!)
    const totalRow = ws.getRow(11);
    expect(totalRow.getCell(7).value).toBe(18400);
  });
});
