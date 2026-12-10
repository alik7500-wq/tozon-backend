import { describe, it, expect } from 'vitest';
import {
  AdAccountSchema,
  AdAccountBindingSchema,
  CampaignSchema,
  DailyInsightSchema,
  SyncLogEntrySchema,
  computeMarketingKpis,
} from '../contracts/marketing.contracts.js';
import {
  SANDBOX_BINDINGS,
  SANDBOX_CAMPAIGNS,
  SANDBOX_INSIGHTS_DAILY,
  SANDBOX_TOZON_PLAZA_ACCOUNT,
} from '../fixtures/metaSandbox.fixtures.js';

describe('Marketing M01 Contracts', () => {
  it('validates synthetic TOZON PLAZA ad account and binding', () => {
    const acc = AdAccountSchema.parse(SANDBOX_TOZON_PLAZA_ACCOUNT);
    expect(acc.externalAccountId).toBe('act_9000000001');
    expect(acc.organizationId).toBe(1);

    const binding = AdAccountBindingSchema.parse(SANDBOX_BINDINGS[0]);
    expect(binding.projectId).toBe(3);
    expect(binding.allocationMode).toBe('EXCLUSIVE');
  });

  it('rejects malformed Meta Ad Account ID without act_ prefix', () => {
    expect(() => AdAccountSchema.parse({
      ...SANDBOX_TOZON_PLAZA_ACCOUNT,
      externalAccountId: '9000000001',
    })).toThrow();
  });

  it('validates campaigns and daily insights with integer minor units', () => {
    for (const c of SANDBOX_CAMPAIGNS) {
      expect(CampaignSchema.parse(c).currency).toBe('USD');
    }
    for (const row of SANDBOX_INSIGHTS_DAILY) {
      expect(DailyInsightSchema.parse(row).spendMinor).toBeGreaterThanOrEqual(0);
    }
  });

  it('rejects floating-point or negative spendMinor', () => {
    expect(() => DailyInsightSchema.parse({
      ...SANDBOX_INSIGHTS_DAILY[0],
      spendMinor: 48.2,
    })).toThrow();
    expect(() => DailyInsightSchema.parse({
      ...SANDBOX_INSIGHTS_DAILY[0],
      spendMinor: -100,
    })).toThrow();
  });

  it('computes KPIs deterministically in minor units and handles zero denominators safely', () => {
    const summary = computeMarketingKpis(SANDBOX_INSIGHTS_DAILY);
    expect(summary.spendMinor).toBe(11430);
    expect(summary.impressions).toBe(30500);
    expect(summary.clicks).toBe(585);
    expect(summary.platformLeads).toBe(27);
    expect(summary.ctrPct).toBe(1.92);
    expect(summary.cpcMinor).toBe(20); // Math.round(11430 / 585)
    expect(summary.cplMinor).toBe(423); // Math.round(11430 / 27)

    const empty = computeMarketingKpis([]);
    expect(empty.spendMinor).toBe(0);
    expect(empty.ctrPct).toBeNull();
    expect(empty.cpcMinor).toBeNull();
    expect(empty.cplMinor).toBeNull();
    expect(empty.cpmMinor).toBeNull();
  });

  it('validates sync log entry schema', () => {
    const entry = SyncLogEntrySchema.parse({
      adAccountId: 101,
      syncType: 'INSIGHTS',
      triggerSource: 'MANUAL',
      status: 'SUCCESS',
      recordsUpserted: 3,
      rateLimitUsagePct: 12,
    });
    expect(entry.organizationId).toBe(1);
  });
});
