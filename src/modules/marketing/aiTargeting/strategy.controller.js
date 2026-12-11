import { MarketingApiError } from '../errors/marketingErrors.js';
import { AiTargetingStrategyService } from './strategy.service.js';

function handleError(err, res) {
  if (err instanceof MarketingApiError) {
    return res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
  }
  return res.status(500).json({
    success: false,
    error: { code: 'MARKETING_STRATEGY_INTERNAL_ERROR', message: 'Внутренняя ошибка AI Таргетолога' },
  });
}

function sanitizeStrategyForUser(record, user) {
  if (!record || typeof record !== 'object') return record;
  const isPrivileged = Boolean(user && ['ADMIN', 'DIRECTOR'].includes(user.role));
  if (isPrivileged) return record;
  const { tokenUsage: _tu, usage: _u, ...publicRecord } = record;
  return publicRecord;
}

export function createStrategyController(service = new AiTargetingStrategyService()) {
  return {
    getAiStatus: async (req, res) => {
      try {
        const projectId = Number(req.query?.project_id || 3);
        const data = await service.getAiStatus(req.user, projectId);
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    updateAiConfig: async (req, res) => {
      try {
        const data = await service.updateAiConfig(req.user, req.body || {});
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    getCatalog: (req, res) => {
      try {
        const projectId = Number(req.query?.project_id || 3);
        const data = service.getCatalog(req.user, projectId);
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    listStrategies: (req, res) => {
      try {
        const projectId = Number(req.query?.project_id || 3);
        const data = service.listStrategies(req.user, { projectId });
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    getStrategyById: (req, res) => {
      try {
        const data = service.getStrategyById(req.user, req.params.id);
        return res.status(200).json({ success: true, data: sanitizeStrategyForUser(data, req.user) });
      } catch (err) {
        return handleError(err, res);
      }
    },

    generateStrategy: async (req, res) => {
      try {
        const data = await service.generateStrategy(req.user, req.body);
        return res.status(201).json({ success: true, data: sanitizeStrategyForUser(data, req.user) });
      } catch (err) {
        return handleError(err, res);
      }
    },

    updateStrategy: (req, res) => {
      try {
        const data = service.updateStrategy(req.user, req.params.id, req.body || {});
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    transitionStatus: (req, res) => {
      try {
        const data = service.transitionStatus(req.user, req.params.id, req.body || {});
        return res.status(200).json({ success: true, data });
      } catch (err) {
        return handleError(err, res);
      }
    },

    exportMediaPlanExcel: async (req, res) => {
      try {
        const { buffer, filename } = await service.exportMediaPlanExcel(req.user, req.params.id);
        res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
        return res.status(200).send(Buffer.from(buffer));
      } catch (err) {
        return handleError(err, res);
      }
    },
  };
}
