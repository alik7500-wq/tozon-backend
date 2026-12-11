import crypto from 'node:crypto';
import { MarketingApiError } from '../errors/marketingErrors.js';
import { resolveLeadAdsConfig, scrubSecretsAndPii } from './leadAds.config.js';

/**
 * Computes expected Meta X-Hub-Signature-256 header (`sha256=<hex>`) over rawBuffer.
 */
export function computeMetaSignature256(rawBodyBuffer, appSecret) {
  const buf = Buffer.isBuffer(rawBodyBuffer) ? rawBodyBuffer : Buffer.from(String(rawBodyBuffer || ''), 'utf8');
  return `sha256=${crypto.createHmac('sha256', String(appSecret)).update(buf).digest('hex')}`;
}

/**
 * Timing-safe verification of Meta X-Hub-Signature-256 header against raw request body.
 */
export function verifyMetaSignature256({ rawBody, signatureHeader, appSecret }) {
  if (!appSecret) {
    throw new MarketingApiError('META_LEAD_ADS_APP_SECRET не настроен на сервере (fail-closed)', {
      code: 'WEBHOOK_SECRET_NOT_CONFIGURED',
      statusCode: 503,
      retryable: false,
    });
  }
  if (!signatureHeader || typeof signatureHeader !== 'string' || !signatureHeader.startsWith('sha256=')) {
    throw new MarketingApiError('Отсутствует или некорректен заголовок подписи X-Hub-Signature-256', {
      code: 'WEBHOOK_SIGNATURE_MISSING',
      statusCode: 401,
      retryable: false,
    });
  }
  const providedHex = signatureHeader.slice('sha256='.length).trim();
  if (!/^[0-9a-fA-F]{64}$/.test(providedHex)) {
    throw new MarketingApiError('Неверный формат подписи X-Hub-Signature-256', {
      code: 'WEBHOOK_SIGNATURE_INVALID',
      statusCode: 403,
      retryable: false,
    });
  }

  const expectedHeader = computeMetaSignature256(rawBody, appSecret);
  const expectedBuf = Buffer.from(expectedHeader.slice('sha256='.length), 'hex');
  const providedBuf = Buffer.from(providedHex, 'hex');

  if (expectedBuf.length !== providedBuf.length || !crypto.timingSafeEqual(expectedBuf, providedBuf)) {
    throw new MarketingApiError('Подпись X-Hub-Signature-256 не прошла криптографическую проверку', {
      code: 'WEBHOOK_SIGNATURE_INVALID',
      statusCode: 403,
      retryable: false,
    });
  }
  return true;
}

/**
 * Meta Lead Ads Webhook Receiver Service (M04.1 §5).
 * Strictly isolated from Instagram Direct Webhook.
 */
export class MetaLeadWebhookService {
  constructor({ queueRepo, config = null } = {}) {
    if (!queueRepo) throw new Error('MetaLeadWebhookService requires queueRepo');
    this._repo = queueRepo;
    this._config = config || resolveLeadAdsConfig();
  }

  /**
   * Handles GET verification challenge (`hub.mode`, `hub.verify_token`, `hub.challenge`).
   */
  verifyChallenge({ mode, verifyToken, challenge }) {
    if (!this._config.webhookEnabled) {
      throw new MarketingApiError('Meta Lead Ads Webhook отключён (MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false)', {
        code: 'WEBHOOK_DISABLED',
        statusCode: 503,
        retryable: false,
      });
    }
    if (!this._config.verifyToken) {
      throw new MarketingApiError('META_LEAD_ADS_VERIFY_TOKEN не настроен (fail-closed)', {
        code: 'WEBHOOK_VERIFY_TOKEN_NOT_CONFIGURED',
        statusCode: 503,
        retryable: false,
      });
    }
    if (mode !== 'subscribe' || typeof verifyToken !== 'string' || !challenge) {
      throw new MarketingApiError('Некорректные параметры верификации Webhook', {
        code: 'WEBHOOK_VERIFY_INVALID_PARAMS',
        statusCode: 400,
        retryable: false,
      });
    }
    const expected = Buffer.from(this._config.verifyToken, 'utf8');
    const provided = Buffer.from(verifyToken, 'utf8');
    if (expected.length !== provided.length || !crypto.timingSafeEqual(expected, provided)) {
      throw new MarketingApiError('Неверный verify token Webhook', {
        code: 'WEBHOOK_VERIFY_TOKEN_MISMATCH',
        statusCode: 403,
        retryable: false,
      });
    }
    return String(challenge);
  }

  /**
   * Validates signature, parses multi-entry/multi-change leadgen events, resolves project_id
   * strictly from active mkt_lead_channel_bindings (NEVER trusting external project_id),
   * and durably enqueues events BEFORE returning ACK.
   */
  async receiveWebhook({ rawBody, signatureHeader, payload }) {
    if (!this._config.webhookEnabled) {
      throw new MarketingApiError('Meta Lead Ads Webhook отключён (MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false)', {
        code: 'WEBHOOK_DISABLED',
        statusCode: 503,
        retryable: false,
      });
    }

    const buf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody || ''), 'utf8');
    if (buf.length > this._config.maxBodyBytes) {
      throw new MarketingApiError(`Размер Webhook превышает допустимый лимит (${this._config.maxBodyBytes} байт)`, {
        code: 'WEBHOOK_PAYLOAD_TOO_LARGE',
        statusCode: 413,
        retryable: false,
      });
    }

    verifyMetaSignature256({
      rawBody: buf,
      signatureHeader,
      appSecret: this._config.appSecret,
    });

    if (!payload || payload.object !== 'page' || !Array.isArray(payload.entry)) {
      throw new MarketingApiError('Некорректная структура события Meta Lead Ads Webhook (ожидается object="page" и массив entry)', {
        code: 'WEBHOOK_INVALID_PAYLOAD',
        statusCode: 400,
        retryable: false,
      });
    }

    const summary = {
      received: 0,
      enqueued: 0,
      duplicates: 0,
      quarantined: 0,
      ignored: 0,
      events: [],
    };

    for (const entry of payload.entry) {
      const changes = Array.isArray(entry?.changes) ? entry.changes : [];
      for (const change of changes) {
        if (change?.field !== 'leadgen') {
          summary.ignored += 1;
          continue;
        }
        const val = change?.value || {};
        const leadgenId = val.leadgen_id ? String(val.leadgen_id).trim() : '';
        const pageId = String(val.page_id || entry?.id || '').trim();
        const formId = val.form_id ? String(val.form_id).trim() : null;
        const adId = val.ad_id ? String(val.ad_id).trim() : null;
        const adsetId = val.adgroup_id ? String(val.adgroup_id).trim() : (val.adset_id ? String(val.adset_id).trim() : null);

        if (!leadgenId || !pageId) {
          summary.ignored += 1;
          continue;
        }

        summary.received += 1;

        // NEVER trust external project_id — resolve strictly from verified active channel binding
        const bindingRes = await this._repo.resolveActiveBinding({
          channelType: 'META_LEAD_ADS',
          metaPageId: pageId,
          metaFormId: formId,
        });

        const isQuarantined = bindingRes.status !== 'MATCHED';
        const quarantineReason = bindingRes.status === 'NOT_FOUND'
          ? `UNKNOWN_OR_INACTIVE_PAGE:${pageId}`
          : (bindingRes.status === 'AMBIGUOUS' ? `AMBIGUOUS_BINDING:${pageId}` : null);

        // Sanitized metadata only (never store secrets or raw PII)
        const sanitizedPayload = {
          leadgen_id: leadgenId,
          page_id: pageId,
          form_id: formId,
          ad_id: adId,
          adset_id: adsetId,
          created_time: val.created_time || null,
          external_project_id_ignored: val.project_id !== undefined,
        };

        try {
          const enq = await this._repo.enqueueEvent({
            bindingId: bindingRes.binding?.id || null,
            projectId: bindingRes.binding ? Number(bindingRes.binding.project_id) : null,
            externalSource: 'META_LEAD_ADS',
            externalLeadId: leadgenId,
            metaPageId: pageId,
            metaAdAccountId: bindingRes.binding?.meta_ad_account_id || null,
            metaFormId: formId,
            metaAdId: adId,
            metaAdsetId: adsetId,
            status: isQuarantined ? 'QUARANTINED' : 'RECEIVED',
            maxAttempts: this._config.maxAttempts,
            quarantineReason,
            sanitizedPayload,
          });

          if (enq.duplicate) {
            summary.duplicates += 1;
            summary.events.push({ leadgenId, status: 'DUPLICATE' });
          } else if (isQuarantined) {
            summary.quarantined += 1;
            summary.events.push({ id: enq.event.id, leadgenId, status: 'QUARANTINED', quarantineReason });
          } else {
            summary.enqueued += 1;
            summary.events.push({ id: enq.event.id, leadgenId, projectId: Number(bindingRes.binding.project_id), status: 'RECEIVED' });
          }
        } catch (dbErr) {
          // Fail-closed: NEVER ACK 200 if durable persistence fails
          throw new MarketingApiError(
            `Ошибка сохранения входящего события в очередь: ${scrubSecretsAndPii(dbErr?.message, [this._config.appSecret, this._config.verifyToken])}`,
            { code: 'WEBHOOK_PERSISTENCE_FAILED', statusCode: 503, retryable: true },
          );
        }
      }
    }

    return summary;
  }
}
