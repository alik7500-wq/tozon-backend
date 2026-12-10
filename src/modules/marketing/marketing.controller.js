import { MarketingApiError } from './errors/marketingErrors.js';
import { MarketingService } from './marketing.service.js';

function handleMarketingError(err, res) {
  if (err instanceof MarketingApiError) {
    return res.status(err.statusCode).json({
      success: false,
      error: {
        code: err.code,
        message: err.message,
      },
    });
  }
  return res.status(500).json({
    success: false,
    error: {
      code: 'MARKETING_INTERNAL_ERROR',
      message: 'Внутренняя ошибка модуля маркетинга',
    },
  });
}

export function createMarketingController(service = new MarketingService()) {
  const isRefresh = (req) => String(req.query?.refresh || '') === '1' || String(req.query?.refresh || '') === 'true';

  return {
    getStatus: async (req, res) => {
      try {
        const data = await service.getStatus(req.user, { forceRefresh: isRefresh(req) });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    getOverview: async (req, res) => {
      try {
        const data = await service.getOverview(req.user, {
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    getCampaigns: async (req, res) => {
      try {
        const data = await service.getCampaigns(req.user, {
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    exportCampaignsExcel: async (req, res) => {
      try {
        const { buffer, filename } = await service.exportCampaignsExcel(req.user, {
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        return res.status(200).send(Buffer.from(buffer));
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    getAdSets: async (req, res) => {
      try {
        const data = await service.getAdSets(req.user, {
          campaignId: req.query?.campaign_id || null,
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    getAds: async (req, res) => {
      try {
        const data = await service.getAds(req.user, {
          campaignId: req.query?.campaign_id || null,
          adSetId: req.query?.adset_id || null,
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },

    getInsights: async (req, res) => {
      try {
        const data = await service.getInsights(req.user, {
          period: req.query?.period || 'last_7d',
          dateFrom: req.query?.date_from || null,
          dateTo: req.query?.date_to || null,
          accountId: req.query?.account_id || null,
          forceRefresh: isRefresh(req),
        });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleMarketingError(err, res);
      }
    },
  };
}
