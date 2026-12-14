import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createMarketingRouter } from '../marketing.router.js';
import { MarketingService } from '../marketing.service.js';
import { MockMetaPlatformAdapter } from '../adapters/meta/mockMetaPlatform.adapter.js';

function buildTestApp(user, adapterOptions = {}) {
  const app = express();
  app.use(express.json());
  const service = new MarketingService({
    adapter: new MockMetaPlatformAdapter(adapterOptions),
    config: {
      mode: 'mock',
      projectId: 3,
      adAccountId: 'act_9000000001',
    },
  });
  const fakeAuth = (req, res, next) => {
    if (!user) {
      return res.status(401).json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Login required' } });
    }
    req.user = user;
    next();
  };
  app.use('/api/marketing', createMarketingRouter({ service, authMiddleware: fakeAuth }));
  return app;
}

describe('Marketing Router HTTP Security, RBAC & Read-Only Enforcement', () => {
  const directorUser = {
    id: 2,
    role: 'DIRECTOR',
    is_active: 1,
    permissions: [],
    all_projects_access: true,
    allowed_project_ids: [],
  };

  it('rejects unauthenticated requests with 401', async () => {
    const app = buildTestApp(null);
    const res = await request(app).get('/api/marketing/overview');
    expect(res.status).toBe(401);
  });

  it('rejects users without marketing permission or without TOZON PLAZA project access (403)', async () => {
    const salesUser = {
      id: 10, role: 'SALES_MANAGER', is_active: 1,
      permissions: ['access.v2', 'leads.view'], all_projects_access: true,
    };
    const res1 = await request(buildTestApp(salesUser)).get('/api/marketing/overview');
    expect(res1.status).toBe(403);

    const plaza2Only = {
      id: 11, role: 'MARKETING_MANAGER', is_active: 1,
      permissions: ['access.v2', 'marketing.view'], all_projects_access: false, allowed_project_ids: [4],
    };
    const res2 = await request(buildTestApp(plaza2Only)).get('/api/marketing/overview');
    expect(res2.status).toBe(403);
    expect(res2.body.error.code).toBe('MARKETING_PROJECT_FORBIDDEN');
  });

  it('rejects foreign ad account queries with 403', async () => {
    const app = buildTestApp(directorUser);
    const res = await request(app).get('/api/marketing/overview?account_id=act_555555555');
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('MARKETING_ACCOUNT_NOT_ALLOWED');
  });

  it('blocks all non-GET write attempts with 405 Method Not Allowed', async () => {
    const app = buildTestApp(directorUser);
    const postRes = await request(app).post('/api/marketing/campaigns').send({ name: 'hack' });
    expect(postRes.status).toBe(405);
    expect(postRes.body.error.code).toBe('MARKETING_READ_ONLY_M01');

    const delRes = await request(app).delete('/api/marketing/campaigns/1');
    expect(delRes.status).toBe(405);
  });

  it('returns overview with KPIs and never exposes any token field', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-10T12:00:00+05:00'));
    try {
      const app = buildTestApp(directorUser);
      const res = await request(app).get('/api/marketing/overview?period=last_7d');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.account.externalAccountId).toBe('act_9000000001');
      expect(res.body.data.summary.spendMinor).toBe(11430);
      expect(res.body.data.summary.cplMinor).toBe(423);
      expect(JSON.stringify(res.body)).not.toContain('accessToken');
      expect(JSON.stringify(res.body)).not.toContain('access_token');
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles empty campaigns and empty insights cleanly', async () => {
    const app = buildTestApp(directorUser, { campaigns: [], insights: [] });
    const res = await request(app).get('/api/marketing/overview');
    expect(res.status).toBe(200);
    expect(res.body.data.isEmpty).toBe(true);
    expect(res.body.data.campaigns).toEqual([]);
    expect(res.body.data.summary.spendMinor).toBe(0);
    expect(res.body.data.summary.cplMinor).toBeNull();
  });
});
