import express from 'express';
import { protect } from '../../middleware/auth.middleware.js';
import { createMarketingController } from './marketing.controller.js';
import { MarketingService } from './marketing.service.js';
import { createStrategyRouter } from './aiTargeting/strategy.router.js';
import { AiTargetingStrategyService } from './aiTargeting/strategy.service.js';
import { createFinancialAnalyticsRouter } from './analytics/financialAnalytics.router.js';

export function createMarketingRouter({ service = null, strategyService = null, authMiddleware = protect } = {}) {
  const router = express.Router();
  const marketingSvc = service || new MarketingService();
  const controller = createMarketingController(marketingSvc);
  const stratSvc = strategyService || new AiTargetingStrategyService({ marketingService: marketingSvc });

  router.use(authMiddleware);

  // M03 AI Targeting Assistant routes (CRM-internal strategies only — NEVER writes to Meta!)
  router.use('/strategies', createStrategyRouter({ service: stratSvc }));

  // M05.2 Financial Analytics Read-Only API (Sandbox fixtures / project-isolated RBAC / Excel 7-sheet export)
  router.use('/analytics', createFinancialAnalyticsRouter());

  // Strictly Read-Only GET endpoints in M01–M02.
  router.get('/status', controller.getStatus);
  router.get('/overview', controller.getOverview);
  router.get('/campaigns', controller.getCampaigns);
  router.get('/campaigns/export', controller.exportCampaignsExcel);
  router.get('/adsets', controller.getAdSets);
  router.get('/ads', controller.getAds);
  router.get('/insights', controller.getInsights);

  // Explicit 405 Method Not Allowed for any non-GET request on /api/marketing.
  router.use((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return res.status(405).json({
        success: false,
        error: {
          code: 'MARKETING_READ_ONLY_M01',
          message: 'Модуль маркетинга работает в режиме только чтение',
        },
      });
    }
    return res.status(404).json({
      success: false,
      error: {
        code: 'MARKETING_ROUTE_NOT_FOUND',
        message: 'Маршрут маркетинга не найден',
      },
    });
  });

  return router;
}

export const marketingRouter = createMarketingRouter();
