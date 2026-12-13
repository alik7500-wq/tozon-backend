import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { LiveMetaLeadAdsProvider } from '../leadAds/liveMetaLeadAds.provider.js';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import {
  TOZON_META_APP_ID,
  TOZON_PLAZA_PAGE_ID,
  runPageLeadgenSubscription,
} from '../leadAds/pageSubscription.service.js';

let server;
let baseUrl;
let postCalls = [];
let mockTokenValid = true;
let mockSubscribedFields = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    res.setHeader('Content-Type', 'application/json');

    let rawBody = '';
    req.on('data', chunk => { rawBody += chunk; });
    req.on('end', () => {
      if (req.method === 'POST') {
        postCalls.push({ path: url.pathname, auth: req.headers.authorization, body: rawBody });
        if (url.pathname.endsWith(`/${TOZON_PLAZA_PAGE_ID}/subscribed_apps`)) {
          if (req.headers.authorization !== 'Bearer EAA_PAGE_TOKEN_RESOLVED_C2') {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: { code: 210, message: 'A page access token is required' } }));
            return;
          }
          const params = new URLSearchParams(rawBody);
          mockSubscribedFields = (params.get('subscribed_fields') || '').split(',').filter(Boolean);
          res.end(JSON.stringify({ success: true }));
          return;
        }
      }

      if (url.pathname.endsWith('/debug_token')) {
        res.end(JSON.stringify({
          data: {
            app_id: TOZON_META_APP_ID,
            type: 'SYSTEM_USER',
            is_valid: mockTokenValid,
            expires_at: 1802384223,
            scopes: ['ads_read', 'leads_retrieval', 'pages_manage_ads', 'pages_manage_metadata', 'pages_read_engagement', 'pages_show_list', 'public_profile'],
          },
        }));
        return;
      }
      if (url.pathname.endsWith(`/${TOZON_PLAZA_PAGE_ID}`)) {
        if (url.searchParams.get('fields')?.includes('access_token')) {
          res.end(JSON.stringify({ id: TOZON_PLAZA_PAGE_ID, name: 'TOZON PLAZA', access_token: 'EAA_PAGE_TOKEN_RESOLVED_C2' }));
        } else {
          res.end(JSON.stringify({ id: TOZON_PLAZA_PAGE_ID, name: 'TOZON PLAZA' }));
        }
        return;
      }
      if (url.pathname.endsWith(`/${TOZON_PLAZA_PAGE_ID}/subscribed_apps`)) {
        res.end(JSON.stringify({
          data: mockSubscribedFields.length
            ? [{ id: TOZON_META_APP_ID, name: 'TOZON AI Marketing', subscribed_fields: mockSubscribedFields }]
            : [],
        }));
        return;
      }

      res.statusCode = 404;
      res.end(JSON.stringify({ error: { code: 100, message: 'Not found' } }));
    });
  });

  await new Promise(r => server.listen(0, '127.0.0.1', r));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  if (server) await new Promise(r => server.close(r));
});

function makeProvider() {
  const cfg = resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'live',
    META_API_VERSION: 'v27.0',
  });
  return new LiveMetaLeadAdsProvider({
    config: cfg,
    pageAccessToken: 'EAA_SYSTEM_USER_C2_SECRET_TOKEN',
    baseUrl,
  });
}

describe('M04.4C Phase C2 — Controlled Page Leadgen Subscription', () => {
  it('1. dry-run (default) sends ZERO POST requests, preserves existing fields & leaks zero secrets', async () => {
    postCalls = [];
    mockTokenValid = true;
    mockSubscribedFields = ['feed'];

    const res = await runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: TOZON_PLAZA_PAGE_ID,
      appId: TOZON_META_APP_ID,
      appSecret: 'SUPER_SECRET_APP_C2',
      baseUrl,
    });

    expect(res.status).toBe('DRY_RUN_READY');
    expect(res.mode).toBe('dry-run');
    expect(res.postExecuted).toBe(false);
    expect(res.plannedRequest.subscribed_fields).toBe('feed,leadgen');
    expect(postCalls).toHaveLength(0);
    expect(JSON.stringify(res)).not.toContain('EAA_SYSTEM_USER_C2_SECRET_TOKEN');
    expect(JSON.stringify(res)).not.toContain('EAA_PAGE_TOKEN_RESOLVED_C2');
    expect(JSON.stringify(res)).not.toContain('SUPER_SECRET_APP_C2');
  });

  it('2. rejects wrong or deprecated Page ID (2641662619923473) and wrong App ID before any POST', async () => {
    postCalls = [];
    mockTokenValid = true;

    await expect(runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: '2641662619923473',
      appId: TOZON_META_APP_ID,
      appSecret: 'SUPER_SECRET_APP_C2',
      mode: 'execute',
      baseUrl,
    })).rejects.toMatchObject({ code: 'SUBSCRIPTION_INVALID_PAGE_ID' });

    await expect(runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: TOZON_PLAZA_PAGE_ID,
      appId: '999999999999',
      appSecret: 'SUPER_SECRET_APP_C2',
      mode: 'execute',
      baseUrl,
    })).rejects.toMatchObject({ code: 'SUBSCRIPTION_INVALID_APP_ID' });

    expect(postCalls).toHaveLength(0);
  });

  it('3. rejects invalid token before any POST', async () => {
    postCalls = [];
    mockTokenValid = false;

    await expect(runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: TOZON_PLAZA_PAGE_ID,
      appId: TOZON_META_APP_ID,
      appSecret: 'SUPER_SECRET_APP_C2',
      mode: 'execute',
      baseUrl,
    })).rejects.toMatchObject({ code: 'INVALID_TOKEN' });

    expect(postCalls).toHaveLength(0);
  });

  it('4. executes single POST in execute mode preserving existing fields, verifies via GET, and skips duplicate POST on repeat', async () => {
    postCalls = [];
    mockTokenValid = true;
    mockSubscribedFields = ['feed'];

    const execRes = await runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: TOZON_PLAZA_PAGE_ID,
      appId: TOZON_META_APP_ID,
      appSecret: 'SUPER_SECRET_APP_C2',
      mode: 'execute',
      baseUrl,
    });

    expect(execRes.status).toBe('SUBSCRIBED_AND_VERIFIED');
    expect(execRes.postExecuted).toBe(true);
    expect(execRes.verified).toBe(true);
    expect(execRes.afterSubscription.appSubscribed).toBe(true);
    expect(execRes.afterSubscription.leadgenSubscribed).toBe(true);
    expect(execRes.afterSubscription.subscribedFields).toEqual(['feed', 'leadgen']);
    expect(postCalls).toHaveLength(1);

    // Repeat call -> ALREADY_SUBSCRIBED with ZERO additional POST
    const repeatRes = await runPageLeadgenSubscription({
      provider: makeProvider(),
      pageId: TOZON_PLAZA_PAGE_ID,
      appId: TOZON_META_APP_ID,
      appSecret: 'SUPER_SECRET_APP_C2',
      mode: 'execute',
      baseUrl,
    });
    expect(repeatRes.status).toBe('ALREADY_SUBSCRIBED');
    expect(repeatRes.postExecuted).toBe(false);
    expect(postCalls).toHaveLength(1);
  });
});
