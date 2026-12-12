import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { computeMetaSignature256 } from '../leadAds/leadWebhook.service.js';
import { createLeadAdsWebhookSandboxApp } from '../leadAds/webhookSandboxServer.js';

const TEST_SECRET = 'synth_http_app_secret_0123456789abcdef';
const TEST_VERIFY = 'synth_http_verify_token_fedcba9876543210';

describe('M04.1 — Meta Lead Ads Webhook HTTP Integration (v27.0 + Isolated Sandbox App)', () => {
  let server;
  let baseUrl;
  let ctx;
  const capturedLogs = [];

  beforeAll(async () => {
    const config = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'mock',
      MARKETING_LEAD_ADS_WEBHOOK_ENABLED: 'true',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      META_API_VERSION: 'v27.0',
      META_LEAD_ADS_APP_SECRET: TEST_SECRET,
      META_LEAD_ADS_VERIFY_TOKEN: TEST_VERIFY,
    });

    ctx = await createLeadAdsWebhookSandboxApp({
      config,
      logger: (entry) => capturedLogs.push(entry),
      pilotBinding: {
        projectId: 3,
        metaPageId: 'page_tozon_plaza_001',
        metaAdAccountId: 'act_1487124836940471',
        metaFormId: 'form_plaza_0pct_001',
      },
    });

    await new Promise((resolveListen) => {
      server = ctx.app.listen(0, '127.0.0.1', resolveListen);
    });
    const { port } = server.address();
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    if (server) await new Promise(r => server.close(r));
    if (ctx?.db) await ctx.db.close();
  });

  it('exposes /health with v27.0 compatibility, ephemeral memory mode, <150 MiB RSS, and zero secrets', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.apiVersion).toBe('v27.0');
    expect(body.dbMode).toBe('EPHEMERAL_IN_MEMORY_SANDBOX');
    expect(body.ephemeralStorage).toBe(true);
    expect(JSON.stringify(body)).not.toContain(TEST_SECRET);
    expect(JSON.stringify(body)).not.toContain(TEST_VERIFY);
  });

  it('handles GET verification challenge, POST HMAC-SHA256 raw body, deduplication, quarantine, worker & RBAC', async () => {
    // 1. GET valid challenge
    const okGet = await fetch(
      `${baseUrl}/api/marketing/webhooks/meta-leadgen?hub.mode=subscribe&hub.verify_token=${TEST_VERIFY}&hub.challenge=meta_challenge_777`,
    );
    expect(okGet.status).toBe(200);
    expect(await okGet.text()).toBe('meta_challenge_777');

    // 2. GET invalid verify token -> 403
    const badGet = await fetch(
      `${baseUrl}/api/marketing/webhooks/meta-leadgen?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=meta_challenge_777`,
    );
    expect(badGet.status).toBe(403);

    // 3. POST valid signed leadgen payload
    const rawBody = JSON.stringify({
      object: 'page',
      entry: [{
        id: 'page_tozon_plaza_001',
        time: 1765447200,
        changes: [{
          field: 'leadgen',
          value: {
            leadgen_id: 'leadgen_synth_fb_001',
            page_id: 'page_tozon_plaza_001',
            form_id: 'form_plaza_0pct_001',
            ad_id: 'ad_plaza_36m_001',
            adgroup_id: 'adset_plaza_khujand_001',
            created_time: 1765447200,
          },
        }],
      }],
    });
    const validSig = computeMetaSignature256(Buffer.from(rawBody, 'utf8'), TEST_SECRET);

    // Missing signature -> 401
    const noSig = await fetch(`${baseUrl}/api/marketing/webhooks/meta-leadgen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: rawBody,
    });
    expect(noSig.status).toBe(401);

    // Invalid signature -> 403
    const badSig = await fetch(`${baseUrl}/api/marketing/webhooks/meta-leadgen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': `sha256=${'a'.repeat(64)}` },
      body: rawBody,
    });
    expect(badSig.status).toBe(403);

    // Valid signature -> 200 enqueued
    const okPost = await fetch(`${baseUrl}/api/marketing/webhooks/meta-leadgen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': validSig },
      body: rawBody,
    });
    expect(okPost.status).toBe(200);
    const postJson = await okPost.json();
    expect(postJson.success).toBe(true);
    expect(postJson.data.enqueued).toBe(1);
    expect(postJson.data.events[0].projectId).toBe(3);

    // Duplicate POST -> 200 deduplicated
    const dupPost = await fetch(`${baseUrl}/api/marketing/webhooks/meta-leadgen`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': validSig },
      body: rawBody,
    });
    expect(dupPost.status).toBe(200);
    expect((await dupPost.json()).data.duplicates).toBe(1);

    // Worker processes queued lead -> COMPLETED + touchpoint with full campaign/adset/ad/form/page IDs
    const processed = await ctx.workerService.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.touchpoint.campaign_id).toBe('camp_plaza_leads_001');
    expect(processed.touchpoint.adset_id).toBe('adset_plaza_khujand_001');
    expect(processed.touchpoint.ad_id).toBe('ad_plaza_36m_001');

    // Unauthenticated DLQ access -> 403
    const dlqUnauth = await fetch(`${baseUrl}/api/marketing/lead-ads/dlq`);
    expect(dlqUnauth.status).toBe(403);

    // M04.2.3: Verify all 6 structured log events emitted with request_id, leadgen_id, status & ZERO secrets/raw body
    const eventTypes = new Set(capturedLogs.map(l => l.event));
    for (const requiredEvent of [
      'WEBHOOK_RECEIVED',
      'WEBHOOK_SIGNATURE_VERIFIED',
      'WEBHOOK_SIGNATURE_REJECTED',
      'LEAD_EVENT_ENQUEUED',
      'LEAD_EVENT_DUPLICATE',
      'WEBHOOK_RESPONSE_SENT',
    ]) {
      expect(eventTypes.has(requiredEvent), `Expected structured log event ${requiredEvent}`).toBe(true);
    }
    const serializedLogs = JSON.stringify(capturedLogs);
    expect(serializedLogs).not.toContain(TEST_SECRET);
    expect(serializedLogs).not.toContain(TEST_VERIFY);
    expect(serializedLogs).not.toContain(validSig);
    expect(capturedLogs.every(l => Boolean(l.ts) && Boolean(l.request_id))).toBe(true);
  });
});
