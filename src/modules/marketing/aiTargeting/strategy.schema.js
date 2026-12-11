import { z } from 'zod';

export const STRATEGY_STATUSES = Object.freeze([
  'DRAFT',
  'GENERATED',
  'REVIEW_REQUIRED',
  'APPROVED',
  'REJECTED',
  'ARCHIVED',
]);

export const StrategyRequestSchema = z.object({
  projectId: z.number().int().positive().default(3),
  objective: z.enum(['OUTCOME_LEADS', 'OUTCOME_TRAFFIC', 'OUTCOME_AWARENESS']).default('OUTCOME_LEADS'),
  unitSelectionMode: z.enum(['AVAILABLE', 'DISCOUNTED', 'SLOW_MOVING', 'CUSTOM']).default('AVAILABLE'),
  selectedUnitIds: z.array(z.number().int().positive()).max(50).default([]),
  offer: z.string().min(3, 'Укажите рекламное предложение').max(500),
  geography: z.string().min(2, 'Укажите географию показа').max(200),
  countries: z.array(z.string().length(2).toUpperCase()).min(1).max(10).default(['TJ']),
  languages: z.array(z.enum(['ru', 'tg'])).min(1, 'Выберите минимум один язык').default(['ru', 'tg']),
  budgetType: z.enum(['DAILY', 'TOTAL']).default('DAILY'),
  budgetAmountMinor: z.number().int().min(100, 'Минимальный бюджет — $1.00').max(100000000),
  durationDays: z.number().int().min(1, 'Минимальная длительность — 1 день').max(180),
  placements: z.array(z.enum([
    'INSTAGRAM_FEED',
    'INSTAGRAM_REELS',
    'INSTAGRAM_STORIES',
    'FACEBOOK_FEED',
    'FACEBOOK_REELS',
  ])).min(1).default(['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED']),
  managerWishes: z.string().max(800).optional().default(''),
});

const ForecastScenarioSchema = z.object({
  label: z.string(),
  isHypothesis: z.literal(true),
  estimatedImpressions: z.number().int().nonnegative(),
  estimatedLinkClicks: z.number().int().nonnegative(),
  estimatedLeads: z.number().int().nonnegative(),
  estimatedCplMinor: z.number().int().nonnegative().nullable(),
  estimatedCpcMinor: z.number().int().nonnegative().nullable(),
  assumptions: z.string(),
});

/**
 * Full 17-section JSON Schema for AI-generated Real Estate Ad Strategy (M03).
 */
export const MarketingStrategyOutputSchema = z.object({
  schemaVersion: z.literal('1.0'),
  promptVersion: z.string().min(1),
  isMock: z.boolean(),
  aiProvider: z.string().min(1),

  // 1. Product & commercial offer analysis
  productAnalysis: z.object({
    projectName: z.string(),
    verifiedFacts: z.array(z.string()).min(1),
    uniqueSellingPoints: z.array(z.string()).min(1),
    commercialConstraints: z.array(z.string()),
    noInventedTermsVerified: z.literal(true),
  }),

  // 2. Buyer personas (non-discriminatory)
  buyerPersonas: z.array(z.object({
    name: z.string(),
    need: z.string(),
    motivations: z.array(z.string()).min(1),
    objections: z.array(z.string()).min(1),
  })).min(2),

  // 3. Recommended geography
  recommendedGeography: z.object({
    primaryLocation: z.string(),
    radiusKm: z.number().int().min(1).max(100),
    countries: z.array(z.string()).min(1),
    housingCategoryApplicable: z.boolean(),
    notes: z.string(),
  }),

  // 4. Allowed audience settings
  audienceSettings: z.object({
    ageRange: z.string(),
    gender: z.string(),
    interests: z.array(z.string()).min(1),
    exclusions: z.array(z.string()),
    complianceNote: z.string(),
  }),

  // 5. Campaign / AdSet / Ads structure
  campaignStructure: z.object({
    campaignName: z.string(),
    objective: z.string(),
    specialAdCategories: z.array(z.string()),
    adSets: z.array(z.object({
      name: z.string(),
      audienceFocus: z.string(),
      budgetSharePct: z.number().int().min(1).max(100),
      placements: z.array(z.string()).min(1),
      ads: z.array(z.string()).min(1),
    })).min(1),
  }),

  // 6. Media plan
  mediaPlan: z.object({
    currency: z.string().length(3),
    budgetType: z.enum(['DAILY', 'TOTAL']),
    dailyBudgetMinor: z.number().int().positive(),
    totalBudgetMinor: z.number().int().positive(),
    durationDays: z.number().int().positive(),
    rows: z.array(z.object({
      phase: z.string(),
      adSetName: z.string(),
      days: z.number().int().positive(),
      dailyBudgetMinor: z.number().int().nonnegative(),
      totalBudgetMinor: z.number().int().nonnegative(),
      sharePct: z.number().min(0).max(100),
      goal: z.string(),
    })).min(1),
  }),

  // 7. Budget allocation (sums to 100%)
  budgetAllocation: z.array(z.object({
    bucket: z.string(),
    sharePct: z.number().int().min(1).max(100),
    amountMinor: z.number().int().nonnegative(),
    rationale: z.string(),
  })).min(1),

  // 8. At least 3 creative concepts
  creativeConcepts: z.array(z.object({
    id: z.string(),
    title: z.string(),
    angle: z.string(),
    visualHook: z.string(),
    targetSegment: z.string(),
  })).min(3),

  // 9. Ad copies on selected languages (creative copy + structured fact/tariff IDs for deterministic rendering)
  adCopies: z.array(z.object({
    language: z.enum(['ru', 'tg']),
    conceptId: z.string(),
    headline: z.string(),
    primaryText: z.string(),
    description: z.string(),
    cta: z.string(),
    selectedTariffIds: z.array(z.string()).optional(),
    selectedFactIds: z.array(z.string()).optional(),
    commercialBlockOrder: z.enum(['BEFORE_COPY', 'AFTER_COPY']).optional(),
    renderedCommercialBlock: z.string().optional(),
  })).min(1),

  // 10. Video scripts
  videoScripts: z.array(z.object({
    language: z.enum(['ru', 'tg']),
    title: z.string(),
    durationSec: z.number().int().positive(),
    hook: z.string(),
    body: z.string(),
    offerCallout: z.string(),
    cta: z.string(),
  })).min(1),

  // 11. Photo & banner recommendations
  visualRecommendations: z.array(z.object({
    format: z.string(),
    ratio: z.string(),
    guidance: z.string(),
    crmAssetRef: z.string().nullable(),
  })).min(2),

  // 12. Lead Form
  leadForm: z.object({
    formName: z.string(),
    introTitle: z.string(),
    introBody: z.string(),
    fields: z.array(z.string()).min(2),
    qualifyingQuestions: z.array(z.string()).min(1),
    privacyPolicyRequired: z.literal(true),
    thankYouHeadline: z.string(),
    thankYouCta: z.string(),
  }),

  // 13. Manager lead handling plan
  leadHandlingPlan: z.object({
    slaFirstResponseMinutes: z.number().int().positive(),
    steps: z.array(z.string()).min(3),
    crmStageMapping: z.string(),
  }),

  // 14. KPIs (explicitly hypotheses)
  kpis: z.object({
    isHypothesis: z.literal(true),
    targetCtrPct: z.number().positive(),
    targetCpcMinor: z.number().int().positive(),
    targetCplMinor: z.number().int().positive(),
    targetLeadToVisitPct: z.number().positive(),
    notes: z.string(),
  }),

  // 15. Forecast scenarios (pessimistic / base / optimistic)
  forecastScenarios: z.object({
    disclaimer: z.string(),
    pessimistic: ForecastScenarioSchema,
    base: ForecastScenarioSchema,
    optimistic: ForecastScenarioSchema,
  }),

  // 16. Control & optimization plan
  optimizationPlan: z.array(z.object({
    checkpoint: z.string(),
    action: z.string(),
    triggerCondition: z.string(),
  })).min(3),

  // 17. Step-by-step manual launch guide in Meta Ads Manager
  manualLaunchGuide: z.array(z.string()).min(5),

  // Optional top-level selected tariff & commercial fact IDs (M03.7 §6)
  selectedTariffIds: z.array(z.string()).optional(),
  selectedFactIds: z.array(z.string()).optional(),
});
