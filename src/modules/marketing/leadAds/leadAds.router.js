import express from 'express';
import { randomUUID } from 'node:crypto';
import { MarketingApiError } from '../errors/marketingErrors.js';
import {
  MARKETING_PERMISSIONS,
  getAllowedMarketingProjectIds,
  hasLeadAdsPermission,
} from '../rbac/marketingAccess.js';

const defaultRouterLogger = (entry) => {
  console.log(JSON.stringify(entry));
};

function sendError(res, err) {
  if (err instanceof MarketingApiError) {
    return res.status(err.statusCode).json({
      success: false,
      error: { code: err.code, message: err.message },
    });
  }
  return res.status(500).json({
    success: false,
    error: { code: 'MARKETING_LEAD_ADS_INTERNAL_ERROR', message: 'Внутренняя ошибка модуля рекламных заявок' },
  });
}

/**
 * Creates isolated Meta Lead Ads Webhook + Queue/DLQ Admin Router (M04.1 §5–§7 + M04.2.3 structured logging).
 * Strictly separated from Instagram Direct Webhook.
 */
export function createLeadAdsRouter({
  webhookService,
  workerService,
  queueRepo,
  recoveryService = null,
  sandboxIntakeService = null,
  maxBodyBytes = 262144,
  triggerMinIntervalMs = 500,
  logger = defaultRouterLogger,
}) {
  const router = express.Router();
  const log = typeof logger === 'function' ? logger : defaultRouterLogger;
  const jsonParser = express.json({ limit: '64kb' });
  let workerRunInFlight = false;
  let lastWorkerTriggerAt = 0;
  let lastRecoveryTriggerAt = 0;

  // Public Meta Webhook verification challenge (GET)
  router.get('/webhooks/meta-leadgen', (req, res) => {
    const requestId = randomUUID();
    log({
      ts: new Date().toISOString(),
      event: 'WEBHOOK_RECEIVED',
      request_id: requestId,
      method: 'GET',
      path: '/api/marketing/webhooks/meta-leadgen',
      hub_mode: req.query['hub.mode'] || null,
    });
    try {
      const challenge = webhookService.verifyChallenge({
        mode: req.query['hub.mode'],
        verifyToken: req.query['hub.verify_token'],
        challenge: req.query['hub.challenge'],
      });
      log({
        ts: new Date().toISOString(),
        event: 'WEBHOOK_RESPONSE_SENT',
        request_id: requestId,
        method: 'GET',
        http_status: 200,
      });
      return res.status(200).type('text/plain').send(challenge);
    } catch (err) {
      const status = err instanceof MarketingApiError ? err.statusCode : 500;
      log({
        ts: new Date().toISOString(),
        event: 'WEBHOOK_RESPONSE_SENT',
        request_id: requestId,
        method: 'GET',
        http_status: status,
        error_code: err?.code || 'MARKETING_LEAD_ADS_INTERNAL_ERROR',
      });
      return sendError(res, err);
    }
  });

  // Public Meta Webhook event receiver (POST) with raw body capture for HMAC-SHA256
  router.post(
    '/webhooks/meta-leadgen',
    express.raw({ type: 'application/json', limit: maxBodyBytes }),
    async (req, res) => {
      const requestId = randomUUID();
      const rawBody = Buffer.isBuffer(req.body)
        ? req.body
        : Buffer.from(typeof req.body === 'string' ? req.body : JSON.stringify(req.body || {}), 'utf8');

      log({
        ts: new Date().toISOString(),
        event: 'WEBHOOK_RECEIVED',
        request_id: requestId,
        method: 'POST',
        path: '/api/marketing/webhooks/meta-leadgen',
        content_length: rawBody.length,
        has_signature: Boolean(req.headers['x-hub-signature-256']),
      });

      try {
        let payload = null;
        try {
          payload = JSON.parse(rawBody.toString('utf8'));
        } catch {
          throw new MarketingApiError('Некорректный JSON в теле Webhook', {
            code: 'WEBHOOK_INVALID_JSON',
            statusCode: 400,
          });
        }

        const result = await webhookService.receiveWebhook({
          rawBody,
          signatureHeader: req.headers['x-hub-signature-256'],
          payload,
          requestId,
        });
        log({
          ts: new Date().toISOString(),
          event: 'WEBHOOK_RESPONSE_SENT',
          request_id: requestId,
          method: 'POST',
          http_status: 200,
          received: result.received,
          enqueued: result.enqueued,
          duplicates: result.duplicates,
          quarantined: result.quarantined,
          ignored: result.ignored,
        });
        return res.status(200).json({ success: true, data: result });
      } catch (err) {
        const status = err instanceof MarketingApiError ? err.statusCode : 500;
        log({
          ts: new Date().toISOString(),
          event: 'WEBHOOK_RESPONSE_SENT',
          request_id: requestId,
          method: 'POST',
          http_status: status,
          error_code: err?.code || 'MARKETING_LEAD_ADS_INTERNAL_ERROR',
        });
        return sendError(res, err);
      }
    },
  );

  // Authenticated Queue / DLQ inspection (project-scoped RBAC)
  router.get('/lead-ads/dlq', async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_VIEW)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.view)' },
        });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      const projectIds = allowed === null ? null : [...allowed];
      const rows = await queueRepo.listQueue({
        projectIds,
        statuses: ['DEAD_LETTER', 'QUARANTINED'],
        limit: Number(req.query.limit || 50),
      });
      return res.status(200).json({ success: true, data: rows });
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.post('/lead-ads/dlq/:id/replay', async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_MANAGE)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.manage)' },
        });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      const allowedProjectIds = allowed === null ? null : [...allowed];
      const replayed = await workerService.replayDeadLetter(req.params.id, {
        actorId: req.user?.id,
        allowedProjectIds,
      });
      return res.status(200).json({ success: true, data: replayed });
    } catch (err) {
      return sendError(res, err);
    }
  });

  // M04.4A §2 — Channel Bindings Management (Page/Form -> Project, RBAC + project scope + audit)
  router.get('/lead-ads/bindings', async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_VIEW)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.view)' },
        });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      const projectIds = allowed === null ? null : [...allowed];
      const isActive = req.query.isActive === 'true' ? true : (req.query.isActive === 'false' ? false : null);
      const rows = await queueRepo.listBindings({ projectIds, isActive, limit: Number(req.query.limit || 100) });
      return res.status(200).json({ success: true, data: rows });
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.post('/lead-ads/bindings', jsonParser, async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_MANAGE)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.manage)' },
        });
      }
      const projectId = Number(req.body?.projectId);
      const allowed = getAllowedMarketingProjectIds(req.user);
      if (allowed !== null && !allowed.has(projectId)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_PROJECT_FORBIDDEN', message: 'Нет доступа к выбранному ЖК' },
        });
      }
      const created = await queueRepo.upsertChannelBinding({
        projectId,
        channelType: req.body?.channelType || 'META_LEAD_ADS',
        metaPageId: req.body?.metaPageId,
        metaAdAccountId: req.body?.metaAdAccountId || null,
        metaFormId: req.body?.metaFormId || null,
        authConfigRef: req.body?.authConfigRef || null,
        slaFirstContactMinutes: req.body?.slaFirstContactMinutes ?? 15,
        isActive: req.body?.isActive !== false,
        actorId: req.user?.id ?? null,
      });
      log({
        ts: new Date().toISOString(),
        event: 'LEAD_BINDING_CREATED',
        binding_id: created?.id || null,
        project_id: projectId,
        meta_page_id: created?.meta_page_id || null,
        meta_form_id: created?.meta_form_id || null,
        actor_id: req.user?.id ?? null,
      });
      return res.status(201).json({ success: true, data: created });
    } catch (err) {
      return sendError(res, err);
    }
  });

  router.patch('/lead-ads/bindings/:id', jsonParser, async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_MANAGE)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.manage)' },
        });
      }
      const existing = await queueRepo.getBindingById(req.params.id);
      if (!existing) {
        return res.status(404).json({
          success: false,
          error: { code: 'MARKETING_BINDING_NOT_FOUND', message: 'Привязка не найдена' },
        });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      if (allowed !== null && !allowed.has(Number(existing.project_id))) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_PROJECT_FORBIDDEN', message: 'Нет доступа к изменению привязки другого ЖК' },
        });
      }
      const updated = await queueRepo.updateBinding(req.params.id, {
        isActive: typeof req.body?.isActive === 'boolean' ? req.body.isActive : undefined,
        slaFirstContactMinutes: req.body?.slaFirstContactMinutes,
        metaAdAccountId: req.body?.metaAdAccountId,
        authConfigRef: req.body?.authConfigRef,
        actorId: req.user?.id ?? null,
      });
      log({
        ts: new Date().toISOString(),
        event: 'LEAD_BINDING_UPDATED',
        binding_id: updated.id,
        project_id: Number(updated.project_id),
        is_active: updated.is_active,
        actor_id: req.user?.id ?? null,
      });
      return res.status(200).json({ success: true, data: updated });
    } catch (err) {
      return sendError(res, err);
    }
  });

  // M04.4A §8 — Controlled Worker Run-Once Trigger (RBAC + feature flag + rate limit + concurrency guard)
  router.post('/lead-ads/worker/run-once', async (req, res) => {
    const requestId = randomUUID();
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_MANAGE)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.manage)' },
        });
      }
      const now = Date.now();
      if (triggerMinIntervalMs > 0 && (now - lastWorkerTriggerAt) < triggerMinIntervalMs) {
        return res.status(429).json({
          success: false,
          error: { code: 'MARKETING_WORKER_RATE_LIMITED', message: 'Слишком частый запуск обработчика очереди' },
        });
      }
      if (workerRunInFlight) {
        return res.status(409).json({
          success: false,
          error: { code: 'MARKETING_WORKER_IN_FLIGHT', message: 'Обработчик очереди уже выполняется' },
        });
      }
      lastWorkerTriggerAt = now;
      workerRunInFlight = true;
      try {
        const result = await workerService.processNextJob();
        log({
          ts: new Date().toISOString(),
          event: 'LEAD_WORKER_RUN_ONCE',
          request_id: requestId,
          actor_id: req.user?.id ?? null,
          outcome: result?.outcome || 'QUEUE_EMPTY',
          queue_event_id: result?.job?.id || null,
          project_id: result?.job?.project_id ? Number(result.job.project_id) : null,
        });
        return res.status(200).json({
          success: true,
          data: result
            ? {
              outcome: result.outcome,
              queueEventId: result.job?.id || null,
              projectId: result.job?.project_id ? Number(result.job.project_id) : null,
              crmLeadId: result.intakeResult?.crmLeadId ?? null,
              intakeStatus: result.intakeResult?.intakeStatus ?? null,
              intakeAction: result.intakeResult?.action ?? null,
            }
            : { outcome: 'QUEUE_EMPTY', queueEventId: null },
        });
      } finally {
        workerRunInFlight = false;
      }
    } catch (err) {
      log({
        ts: new Date().toISOString(),
        event: 'LEAD_WORKER_RUN_FAILED',
        request_id: requestId,
        error_code: err?.code || 'MARKETING_LEAD_ADS_INTERNAL_ERROR',
      });
      return sendError(res, err);
    }
  });

  // M04.4A §8 — Controlled Recovery Sync Trigger (RBAC + feature flag + rate limit + project scope)
  router.post('/lead-ads/recovery/sync', jsonParser, async (req, res) => {
    const requestId = randomUUID();
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_MANAGE)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.manage)' },
        });
      }
      if (!recoveryService) {
        return res.status(503).json({
          success: false,
          error: { code: 'MARKETING_RECOVERY_UNAVAILABLE', message: 'Сервис Recovery Sync не инициализирован' },
        });
      }
      const now = Date.now();
      if (triggerMinIntervalMs > 0 && (now - lastRecoveryTriggerAt) < triggerMinIntervalMs) {
        return res.status(429).json({
          success: false,
          error: { code: 'MARKETING_RECOVERY_RATE_LIMITED', message: 'Слишком частый запуск Recovery Sync' },
        });
      }
      const metaPageId = String(req.body?.metaPageId || '').trim();
      const formId = String(req.body?.formId || '').trim();
      if (!metaPageId || !formId) {
        return res.status(400).json({
          success: false,
          error: { code: 'MARKETING_RECOVERY_INVALID_PARAMS', message: 'Обязательны metaPageId и formId' },
        });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      if (allowed !== null) {
        const bindingRes = await queueRepo.resolveActiveBinding({ channelType: 'META_LEAD_ADS', metaPageId, metaFormId: formId });
        if (bindingRes.status === 'MATCHED' && !allowed.has(Number(bindingRes.binding.project_id))) {
          return res.status(403).json({
            success: false,
            error: { code: 'MARKETING_LEADS_PROJECT_FORBIDDEN', message: 'Нет доступа к Recovery Sync другого ЖК' },
          });
        }
      }
      lastRecoveryTriggerAt = now;
      const report = await recoveryService.syncForm({
        metaPageId,
        formId,
        windowDays: req.body?.windowDays,
        maxPages: req.body?.maxPages,
      });
      log({
        ts: new Date().toISOString(),
        event: 'LEAD_RECOVERY_SYNC_COMPLETED',
        request_id: requestId,
        actor_id: req.user?.id ?? null,
        project_id: report.projectId,
        form_id: report.formId,
        new_enqueued: report.newEnqueued,
        duplicates: report.duplicates,
      });
      return res.status(200).json({ success: true, data: report });
    } catch (err) {
      log({
        ts: new Date().toISOString(),
        event: 'LEAD_RECOVERY_SYNC_FAILED',
        request_id: requestId,
        error_code: err?.code || 'MARKETING_LEAD_ADS_INTERNAL_ERROR',
      });
      return sendError(res, err);
    }
  });

  // M04.4A §7 — Project-Scoped Sandbox CRM Leads Read (masked PII)
  router.get('/lead-ads/sandbox-leads', async (req, res) => {
    try {
      if (!hasLeadAdsPermission(req.user, MARKETING_PERMISSIONS.LEADS_VIEW)) {
        return res.status(403).json({
          success: false,
          error: { code: 'MARKETING_LEADS_FORBIDDEN', message: 'Недостаточно прав (marketing.leads.view)' },
        });
      }
      if (!sandboxIntakeService) {
        return res.status(200).json({ success: true, data: [] });
      }
      const allowed = getAllowedMarketingProjectIds(req.user);
      const projectIds = allowed === null ? null : [...allowed];
      const rows = await sandboxIntakeService.listSandboxLeads({ projectIds, limit: Number(req.query.limit || 50) });
      return res.status(200).json({ success: true, data: rows });
    } catch (err) {
      return sendError(res, err);
    }
  });

  return router;
}
