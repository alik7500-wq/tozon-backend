import { z } from 'zod';

export const AD_PLATFORMS = Object.freeze(['META']);
export const ALLOCATION_MODES = Object.freeze(['EXCLUSIVE', 'CAMPAIGN_MAPPED']);
export const SYNC_STATUSES = Object.freeze(['RUNNING', 'SUCCESS', 'PARTIAL', 'FAILED']);
export const TOKEN_STATUSES = Object.freeze(['ACTIVE', 'EXPIRING', 'EXPIRED', 'REVOKED', 'ERROR']);

export const TokenHealthSchema = z.object({
  platform: z.enum(AD_PLATFORMS),
  isValid: z.boolean(),
  status: z.enum(TOKEN_STATUSES),
  appId: z.string().min(1),
  expiresAt: z.string().datetime().nullable(),
  grantedScopes: z.array(z.string()),
  missingRequiredScopes: z.array(z.string()).default([]),
  checkedAt: z.string().datetime(),
  isMock: z.boolean().default(false),
});

export const AdAccountSchema = z.object({
  externalAccountId: z.string().regex(/^act_[0-9A-Za-z_]+$/, 'Meta Ad Account ID must start with act_'),
  platform: z.enum(AD_PLATFORMS).default('META'),
  organizationId: z.number().int().positive().default(1),
  name: z.string().min(1).max(200),
  currency: z.string().length(3).toUpperCase(),
  timezoneName: z.string().min(1).default('Asia/Dushanbe'),
  accountStatus: z.enum(['ACTIVE', 'DISABLED', 'UNSETTLED', 'PENDING_REVIEW', 'UNKNOWN']),
  isActive: z.boolean().default(true),
});

export const AdAccountBindingSchema = z.object({
  adAccountId: z.number().int().positive(),
  externalAccountId: z.string().min(1),
  projectId: z.number().int().positive(),
  organizationId: z.number().int().positive().default(1),
  allocationMode: z.enum(ALLOCATION_MODES).default('EXCLUSIVE'),
  isDefaultProject: z.boolean().default(true),
});

export const CampaignSchema = z.object({
  externalCampaignId: z.string().min(1),
  externalAccountId: z.string().min(1),
  platform: z.enum(AD_PLATFORMS).default('META'),
  organizationId: z.number().int().positive().default(1),
  name: z.string().min(1).max(255),
  objective: z.string().min(1),
  specialAdCategories: z.array(z.string()).default([]),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']),
  effectiveStatus: z.string().min(1),
  dailyBudgetMinor: z.number().int().nonnegative().nullable(),
  lifetimeBudgetMinor: z.number().int().nonnegative().nullable(),
  currency: z.string().length(3).toUpperCase(),
  startTime: z.string().datetime().nullable().optional(),
  stopTime: z.string().datetime().nullable().optional(),
});

export const AdSetSchema = z.object({
  externalAdSetId: z.string().min(1),
  externalCampaignId: z.string().min(1),
  externalAccountId: z.string().min(1),
  platform: z.enum(AD_PLATFORMS).default('META'),
  organizationId: z.number().int().positive().default(1),
  name: z.string().min(1).max(255),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']),
  effectiveStatus: z.string().min(1),
  optimizationGoal: z.string().nullable().optional(),
  dailyBudgetMinor: z.number().int().nonnegative().nullable(),
  currency: z.string().length(3).toUpperCase(),
});

export const AdSchema = z.object({
  externalAdId: z.string().min(1),
  externalAdSetId: z.string().min(1),
  externalCampaignId: z.string().min(1),
  externalAccountId: z.string().min(1),
  platform: z.enum(AD_PLATFORMS).default('META'),
  organizationId: z.number().int().positive().default(1),
  name: z.string().min(1).max(255),
  status: z.enum(['ACTIVE', 'PAUSED', 'ARCHIVED', 'DELETED']),
  effectiveStatus: z.string().min(1),
});

export const DailyInsightSchema = z.object({
  externalAccountId: z.string().min(1),
  externalCampaignId: z.string().min(1),
  externalAdSetId: z.string().min(1).nullable().optional(),
  externalAdId: z.string().min(1).nullable().optional(),
  grain: z.enum(['ACCOUNT', 'CAMPAIGN', 'ADSET', 'AD']).default('CAMPAIGN'),
  metricDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'metricDate must be YYYY-MM-DD'),
  currency: z.string().length(3).toUpperCase(),
  spendMinor: z.number().int().nonnegative(),
  impressions: z.number().int().nonnegative(),
  reach: z.number().int().nonnegative(),
  frequency: z.number().nonnegative().nullable().optional(),
  clicks: z.number().int().nonnegative(),
  inlineLinkClicks: z.number().int().nonnegative().default(0),
  platformLeads: z.number().int().nonnegative().default(0),
  resultsCount: z.number().int().nonnegative().default(0),
});

export const PageSummarySchema = z.object({
  externalPageId: z.string().min(1),
  name: z.string().min(1),
  instagramBusinessAccountId: z.string().min(1).nullable().optional(),
});

export const SyncLogEntrySchema = z.object({
  organizationId: z.number().int().positive().default(1),
  adAccountId: z.number().int().positive().nullable().optional(),
  syncType: z.enum(['ACCOUNTS', 'CAMPAIGNS', 'INSIGHTS', 'HEALTH_CHECK']),
  triggerSource: z.enum(['MANUAL', 'CRON']),
  status: z.enum(SYNC_STATUSES),
  recordsUpserted: z.number().int().nonnegative().default(0),
  rateLimitUsagePct: z.number().int().min(0).max(100).nullable().optional(),
  errorCode: z.string().nullable().optional(),
  errorMessage: z.string().nullable().optional(),
});

/**
 * Deterministic backend KPI calculator using integer minor units.
 * Accuracy rules (M02):
 * - NEVER sums unique `reach` across multiple days or campaigns.
 *   Uses Meta's period-aggregated `aggregatedReach` when provided;
 *   only falls back to `rows[0].reach` if there is exactly 1 row (single day/entity).
 * - Calculates CTR, Link CTR, CPC, Link CPC, CPM, CPL, Cost/Result strictly from
 *   aggregated base totals (never averaging pre-computed ratios).
 * - Distinguishes all clicks (`clicks`) from link clicks (`inlineLinkClicks`).
 * - Returns null when denominator is 0 (never zero cost or NaN).
 * - Calculates CPL strictly when reliable `platformLeads > 0`.
 */
export function computeMarketingKpis(rows = [], {
  aggregatedReach = null,
  aggregatedFrequency = null,
  activeCampaignsCount = null,
} = {}) {
  let spendMinor = 0;
  let impressions = 0;
  let clicks = 0;
  let inlineLinkClicks = 0;
  let platformLeads = 0;
  let resultsCount = 0;

  const parsedRows = rows.map(row => DailyInsightSchema.parse(row));
  for (const parsed of parsedRows) {
    spendMinor += parsed.spendMinor;
    impressions += parsed.impressions;
    clicks += parsed.clicks;
    inlineLinkClicks += parsed.inlineLinkClicks;
    platformLeads += parsed.platformLeads;
    resultsCount += parsed.resultsCount > 0 ? parsed.resultsCount : parsed.platformLeads;
  }

  let reach = null;
  if (aggregatedReach !== null && aggregatedReach !== undefined) {
    reach = Math.max(0, Math.round(Number(aggregatedReach)));
  } else if (parsedRows.length === 0) {
    reach = 0;
  } else if (parsedRows.length === 1) {
    reach = parsedRows[0].reach;
  } else {
    // Refuse to sum unique reach across multiple days/campaigns!
    reach = null;
  }

  let frequency = null;
  if (aggregatedFrequency !== null && aggregatedFrequency !== undefined && Number.isFinite(Number(aggregatedFrequency))) {
    frequency = Number(Number(aggregatedFrequency).toFixed(2));
  } else if (reach !== null && reach > 0 && impressions > 0) {
    frequency = Number((impressions / reach).toFixed(2));
  }

  const ctrPct = impressions > 0 ? Number(((clicks / impressions) * 100).toFixed(2)) : null;
  const linkCtrPct = impressions > 0 ? Number(((inlineLinkClicks / impressions) * 100).toFixed(2)) : null;
  const cpcMinor = clicks > 0 ? Math.round(spendMinor / clicks) : null;
  const linkCpcMinor = inlineLinkClicks > 0 ? Math.round(spendMinor / inlineLinkClicks) : null;
  const cpmMinor = impressions > 0 ? Math.round((spendMinor * 1000) / impressions) : null;
  const cplMinor = platformLeads > 0 ? Math.round(spendMinor / platformLeads) : null;
  const costPerResultMinor = resultsCount > 0 ? Math.round(spendMinor / resultsCount) : null;

  return {
    spendMinor,
    impressions,
    reach,
    frequency,
    clicks,
    inlineLinkClicks,
    platformLeads,
    resultsCount,
    ctrPct,
    linkCtrPct,
    cpcMinor,
    linkCpcMinor,
    cpmMinor,
    cplMinor,
    costPerResultMinor,
    ...(activeCampaignsCount !== null ? { activeCampaignsCount } : {}),
  };
}

/**
 * Computes percentage change between current and previous equal period.
 * Returns null if previous value is null, undefined, or 0.
 */
export function computeDeltaPct(current, previous) {
  if (current === null || current === undefined || previous === null || previous === undefined) return null;
  if (Number(previous) === 0) return null;
  return Number((((Number(current) - Number(previous)) / Number(previous)) * 100).toFixed(1));
}

export function computePeriodComparison(current, previous) {
  if (!current || !previous) return null;
  return {
    spendPct: computeDeltaPct(current.spendMinor, previous.spendMinor),
    leadsPct: computeDeltaPct(current.platformLeads, previous.platformLeads),
    cplPct: computeDeltaPct(current.cplMinor, previous.cplMinor),
    impressionsPct: computeDeltaPct(current.impressions, previous.impressions),
    reachPct: computeDeltaPct(current.reach, previous.reach),
    frequencyPct: computeDeltaPct(current.frequency, previous.frequency),
    linkClicksPct: computeDeltaPct(current.inlineLinkClicks, previous.inlineLinkClicks),
    ctrPct: computeDeltaPct(current.linkCtrPct ?? current.ctrPct, previous.linkCtrPct ?? previous.ctrPct),
    cpcPct: computeDeltaPct(current.linkCpcMinor ?? current.cpcMinor, previous.linkCpcMinor ?? previous.cpcMinor),
    cpmPct: computeDeltaPct(current.cpmMinor, previous.cpmMinor),
  };
}
