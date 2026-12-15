import express from 'express';
import { getAllowedMarketingProjectIds } from '../rbac/marketingAccess.js';
import { buildMarketingFinancialDashboard } from './financialDashboard.service.js';
import { buildFinancialAnalyticsExcelBuffer } from './financialAnalyticsExcel.service.js';

const ALLOWED_ANALYTICS_ROLES = new Set(['ADMIN', 'DIRECTOR', 'FINANCE_MANAGER', 'SALES_MANAGER', 'MARKETING_MANAGER']);

function assertAnalyticsAccess(req) {
  if (!req.user) {
    const err = new Error('Требуется авторизация');
    err.code = 'UNAUTHORIZED';
    err.statusCode = 401;
    throw err;
  }
  const role = String(req.user.role || '').toUpperCase();
  if (!ALLOWED_ANALYTICS_ROLES.has(role)) {
    const err = new Error('Недостаточно прав для просмотра финансовой аналитики маркетинга');
    err.code = 'MARKETING_ANALYTICS_FORBIDDEN';
    err.statusCode = 403;
    throw err;
  }
  const allowed = getAllowedMarketingProjectIds(req.user);
  return allowed === null ? null : [...allowed];
}

function parseQuery(req) {
  const q = req.query || {};
  return {
    projectId: q.projectId || q.project_id || 'ALL',
    currency: String(q.currency || 'USD').toUpperCase(),
    reportMode: String(q.reportMode || q.report_mode || 'OPERATIONAL_PERIOD').toUpperCase(),
    attributionModel: String(q.attributionModel || q.attribution_model || 'FIRST_TOUCH').toUpperCase(),
    periodFrom: q.from || '2026-11-01T00:00:00Z',
    periodTo: q.to || '2026-11-30T23:59:59Z',
    asOfDate: q.asOfDate || '2026-12-16',
    groupBy: ['day', 'week', 'month'].includes(String(q.groupBy || 'day').toLowerCase())
      ? String(q.groupBy || 'day').toLowerCase()
      : 'day',
    adAccountId: String(q.adAccountId || '').trim(),
    campaignId: String(q.campaignId || '').trim(),
    adsetId: String(q.adsetId || '').trim(),
    adId: String(q.adId || '').trim(),
    sourceCode: String(q.sourceCode || '').trim(),
    companyMonthlyTarget: Number(q.companyMonthlyTarget || 200),
  };
}

function sendError(res, err) {
  const status = err?.statusCode || 500;
  return res.status(status).json({
    success: false,
    error: {
      code: err?.code || 'MARKETING_ANALYTICS_ERROR',
      message: err?.message || 'Ошибка финансовой аналитики маркетинга',
    },
  });
}

/**
 * M05.2 — Strictly Read-Only Financial Analytics Router (/api/marketing/analytics/*).
 * Enforces RBAC, project isolation, filter validation, and Zero-PII responses.
 */
export function createFinancialAnalyticsRouter({ datasetProvider = null } = {}) {
  const router = express.Router();

  const resolveDashboard = (req) => {
    const allowedProjectIds = assertAnalyticsAccess(req);
    const params = parseQuery(req);
    const dataset = typeof datasetProvider === 'function' ? datasetProvider() : null;
    return buildMarketingFinancialDashboard({
      ...params,
      allowedProjectIds,
      dataset,
    });
  };

  router.get('/dashboard', (req, res) => {
    try {
      const data = resolveDashboard(req);
      return res.status(200).json({ success: true, data });
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.get('/summary', (req, res) => {
    try {
      const data = resolveDashboard(req);
      return res.status(200).json({
        success: true,
        data: {
          meta: data.meta,
          metrics: data.overview.metrics,
          dataQuality: data.dataQuality,
        },
      });
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.get('/export', async (req, res) => {
    try {
      const dashboard = resolveDashboard(req);
      const buffer = await buildFinancialAnalyticsExcelBuffer(dashboard);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="tozon-financial-analytics-${dashboard.meta.reportCurrency}.xlsx"`);
      return res.status(200).send(Buffer.from(buffer));
    } catch (err) {
      return sendError(res, err);
    }
  });

  return router;
}
