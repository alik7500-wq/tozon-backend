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
export function createLeadAdsRouter({ webhookService, workerService, queueRepo, maxBodyBytes = 262144, logger = defaultRouterLogger }) {
  const router = express.Router();
  const log = typeof logger === 'function' ? logger : defaultRouterLogger;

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

  return router;
}
