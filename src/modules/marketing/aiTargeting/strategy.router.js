import express from 'express';
import { createStrategyController } from './strategy.controller.js';
import { AiTargetingStrategyService } from './strategy.service.js';

export function createStrategyRouter({ service = null } = {}) {
  const router = express.Router();
  const controller = createStrategyController(service || new AiTargetingStrategyService());

  router.get('/ai-status', controller.getAiStatus);
  router.patch('/ai-config', controller.updateAiConfig);
  router.get('/catalog', controller.getCatalog);
  router.get('/', controller.listStrategies);
  router.post('/generate', controller.generateStrategy);
  router.get('/:id', controller.getStrategyById);
  router.patch('/:id', controller.updateStrategy);
  router.post('/:id/status', controller.transitionStatus);
  router.get('/:id/mediaplan.xlsx', controller.exportMediaPlanExcel);

  return router;
}
