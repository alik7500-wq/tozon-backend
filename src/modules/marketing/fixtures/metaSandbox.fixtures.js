/**
 * Synthetic Meta Marketing fixtures for isolated sandbox testing.
 * Contains ZERO real Meta IDs, ZERO real secrets, and ZERO client PII.
 */
export const SANDBOX_META_APP_ID = '900000000000001';

export const SANDBOX_TOZON_PLAZA_ACCOUNT = Object.freeze({
  externalAccountId: 'act_9000000001',
  platform: 'META',
  organizationId: 1,
  name: 'SANDBOX — ЖК TOZON PLAZA Ads',
  currency: 'USD',
  timezoneName: 'Asia/Dushanbe',
  accountStatus: 'ACTIVE',
  isActive: true,
});

export const SANDBOX_TOZON_PLAZA2_ACCOUNT = Object.freeze({
  externalAccountId: 'act_9000000002',
  platform: 'META',
  organizationId: 1,
  name: 'SANDBOX — ЖК TOZON PLAZA-2 Ads (Isolation Test Only)',
  currency: 'USD',
  timezoneName: 'Asia/Dushanbe',
  accountStatus: 'ACTIVE',
  isActive: true,
});

export const SANDBOX_BINDINGS = Object.freeze([
  {
    adAccountId: 101,
    externalAccountId: 'act_9000000001',
    projectId: 3, // ЖК TOZON PLAZA
    organizationId: 1,
    allocationMode: 'EXCLUSIVE',
    isDefaultProject: true,
  },
  {
    adAccountId: 102,
    externalAccountId: 'act_9000000002',
    projectId: 4, // ЖК TOZON PLAZA-2 (used for project RBAC isolation tests)
    organizationId: 1,
    allocationMode: 'EXCLUSIVE',
    isDefaultProject: true,
  },
]);

export const SANDBOX_PAGES = Object.freeze([
  {
    externalPageId: '910000000001',
    name: 'SANDBOX — TOZON PLAZA Official',
    instagramBusinessAccountId: '17841490000000001',
  },
]);

export const SANDBOX_CAMPAIGNS = Object.freeze([
  {
    externalCampaignId: '238500000001',
    externalAccountId: 'act_9000000001',
    platform: 'META',
    organizationId: 1,
    name: 'TOZON PLAZA | 2к квартиры | Рассрочка | Leads',
    objective: 'OUTCOME_LEADS',
    specialAdCategories: [],
    status: 'ACTIVE',
    effectiveStatus: 'ACTIVE',
    dailyBudgetMinor: 5000, // $50.00
    lifetimeBudgetMinor: null,
    currency: 'USD',
    startTime: '2026-12-01T00:00:00.000Z',
    stopTime: null,
  },
  {
    externalCampaignId: '238500000002',
    externalAccountId: 'act_9000000001',
    platform: 'META',
    organizationId: 1,
    name: 'TOZON PLAZA | Блок А Пентхаусы | Трафик',
    objective: 'OUTCOME_TRAFFIC',
    specialAdCategories: [],
    status: 'PAUSED',
    effectiveStatus: 'PAUSED',
    dailyBudgetMinor: 3000, // $30.00
    lifetimeBudgetMinor: null,
    currency: 'USD',
    startTime: '2026-12-01T00:00:00.000Z',
    stopTime: null,
  },
]);

export const SANDBOX_INSIGHTS_DAILY = Object.freeze([
  {
    externalAccountId: 'act_9000000001',
    externalCampaignId: '238500000001',
    grain: 'CAMPAIGN',
    metricDate: '2026-12-08',
    currency: 'USD',
    spendMinor: 4820, // $48.20
    impressions: 12400,
    reach: 9800,
    clicks: 248,
    inlineLinkClicks: 190,
    platformLeads: 12,
  },
  {
    externalAccountId: 'act_9000000001',
    externalCampaignId: '238500000001',
    grain: 'CAMPAIGN',
    metricDate: '2026-12-09',
    currency: 'USD',
    spendMinor: 5110, // $51.10
    impressions: 13100,
    reach: 10200,
    clicks: 262,
    inlineLinkClicks: 205,
    platformLeads: 15,
  },
  {
    externalAccountId: 'act_9000000001',
    externalCampaignId: '238500000002',
    grain: 'CAMPAIGN',
    metricDate: '2026-12-08',
    currency: 'USD',
    spendMinor: 1500, // $15.00
    impressions: 5000,
    reach: 4100,
    clicks: 75,
    inlineLinkClicks: 50,
    platformLeads: 0,
  },
]);
