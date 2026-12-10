import { describe, it, expect } from 'vitest';
import { AdPlatformAdapter } from '../adapters/adPlatform.interface.js';
import { MockMetaPlatformAdapter } from '../adapters/meta/mockMetaPlatform.adapter.js';
import {
  MarketingAuthError,
  MarketingNotImplementedError,
  MarketingPermissionError,
  MarketingRateLimitError,
  classifyMetaGraphError,
  parseMetaRateLimitHeaders,
} from '../errors/marketingErrors.js';

describe('AdPlatformAdapter & MockMetaPlatformAdapter (M01 Sandbox)', () => {
  it('blocks write operations on base AdPlatformAdapter in M01 read-only stage', async () => {
    const adapter = new MockMetaPlatformAdapter();
    expect(adapter).toBeInstanceOf(AdPlatformAdapter);
    expect(adapter.getPlatform()).toBe('META');
    expect(adapter.isMock).toBe(true);

    await expect(adapter.createCampaign()).rejects.toBeInstanceOf(MarketingNotImplementedError);
    await expect(adapter.updateCampaignBudget()).rejects.toBeInstanceOf(MarketingNotImplementedError);
    await expect(adapter.setCampaignStatus()).rejects.toBeInstanceOf(MarketingNotImplementedError);
  });

  it('returns valid read-only token health, accounts, campaigns, insights, and pages', async () => {
    const adapter = new MockMetaPlatformAdapter();

    const health = await adapter.checkTokenHealth();
    expect(health.isValid).toBe(true);
    expect(health.isMock).toBe(true);
    expect(health.grantedScopes).toContain('ads_read');
    expect(health.grantedScopes).not.toContain('ads_management');

    const accounts = await adapter.listAdAccounts();
    expect(accounts.items).toHaveLength(1);
    expect(accounts.items[0].externalAccountId).toBe('act_9000000001');
    expect(accounts.rateLimit.maxUsagePct).toBe(12);
    expect(accounts.rateLimit.shouldBackoff).toBe(false);

    const campaigns = await adapter.listCampaigns('act_9000000001');
    expect(campaigns.items).toHaveLength(2);

    const insights = await adapter.getDailyInsights('act_9000000001', {
      dateFrom: '2026-12-09',
      dateTo: '2026-12-09',
    });
    expect(insights.items).toHaveLength(1);
    expect(insights.items[0].spendMinor).toBe(5110);

    const pages = await adapter.listPages();
    expect(pages.items).toHaveLength(1);
  });

  it('flags missing required M01 scopes in token health check', async () => {
    const adapter = new MockMetaPlatformAdapter({ grantedScopes: ['pages_show_list'] });
    const health = await adapter.checkTokenHealth();
    expect(health.isValid).toBe(false);
    expect(health.status).toBe('ERROR');
    expect(health.missingRequiredScopes).toEqual(['ads_read']);
  });

  it('classifies Meta rate-limit, expired token, and permission errors deterministically', async () => {
    const rateLimited = new MockMetaPlatformAdapter({ simulateFailure: 'RATE_LIMIT' });
    await expect(rateLimited.listCampaigns('act_9000000001')).rejects.toBeInstanceOf(MarketingRateLimitError);

    const expired = new MockMetaPlatformAdapter({ simulateFailure: 'EXPIRED_TOKEN' });
    await expect(expired.checkTokenHealth()).rejects.toBeInstanceOf(MarketingAuthError);

    const denied = new MockMetaPlatformAdapter({ simulateFailure: 'PERMISSION_DENIED' });
    await expect(denied.listAdAccounts()).rejects.toBeInstanceOf(MarketingPermissionError);

    const err613 = classifyMetaGraphError({ httpStatus: 400, metaError: { code: 613 } });
    expect(err613).toBeInstanceOf(MarketingRateLimitError);
    expect(err613.retryable).toBe(true);
  });

  it('parses Meta rate-limit headers and signals backoff at >= 75%', () => {
    const high = parseMetaRateLimitHeaders({
      'X-Ad-Account-Usage': JSON.stringify({ acc_id_util_pct: 82 }),
      'X-FB-Ads-Insights-Throttle': JSON.stringify({ app_id_util_pct: 40, acc_id_util_pct: 79 }),
    });
    expect(high.adAccountUsagePct).toBe(82);
    expect(high.insightsThrottlePct).toBe(79);
    expect(high.maxUsagePct).toBe(82);
    expect(high.shouldBackoff).toBe(true);

    const malformed = parseMetaRateLimitHeaders({ 'X-Ad-Account-Usage': '{bad-json' });
    expect(malformed.maxUsagePct).toBeNull();
    expect(malformed.shouldBackoff).toBe(false);
  });
});
