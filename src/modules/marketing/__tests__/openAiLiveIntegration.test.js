import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import request from 'supertest';
import { PGlite } from '@electric-sql/pglite';
import { OpenAIProvider } from '../aiTargeting/openAiProvider.js';
import { MockAIProvider } from '../aiTargeting/mockAiProvider.js';
import {
  AiCostControlService,
  computeRequestHash,
} from '../aiTargeting/costControl.service.js';
import {
  calculateTokenCostUsd,
  resolveAiMarketingConfig,
} from '../aiTargeting/aiConfig.js';
import { AiTargetingStrategyService } from '../aiTargeting/strategy.service.js';
import { SandboxCrmContextProvider } from '../aiTargeting/crmContext.provider.js';
import { createMarketingRouter } from '../marketing.router.js';
import { MockMetaPlatformAdapter } from '../adapters/meta/mockMetaPlatform.adapter.js';
import { MarketingService } from '../marketing.service.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATION_084 = path.resolve(__dirname, '../../../db/migrations/084_marketing_ai_usage_ledger.sql');
const ROLLBACK_084 = path.resolve(__dirname, '../../../db/migrations/rollback_084_marketing_ai_usage_ledger.sql');

const FAKE_OPENAI_KEY = 'sk-proj-FAKE_SANDBOX_KEY_NEVER_REAL_1234567890';

const SCENARIO_A_SLOW_3D = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'SLOW_MOVING',
  selectedUnitIds: [],
  offer: 'Квартиры в рассрочку до 24 месяцев от застройщика ТОЗОН',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000, // $20/day
  durationDays: 3, // $60 total
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: 'Ускорить продажи квартир с низким темпом',
};

const SCENARIO_B_14D = {
  ...SCENARIO_A_SLOW_3D,
  unitSelectionMode: 'AVAILABLE',
  durationDays: 14, // $280 total
};

const directorUser = {
  id: 2, name: 'Директор ТОЗОН', role: 'DIRECTOR', is_active: 1,
  permissions: ['*'], all_projects_access: true, allowed_project_ids: [],
};

async function buildValidStrategyJson(req) {
  const crm = new SandboxCrmContextProvider();
  const ctx = crm.resolveCommercialContext(req);
  const mock = new MockAIProvider();
  const out = await mock.generateStrategy({ request: req, commercialContext: ctx, policyReport: { housingCategoryRequired: false } });
  return out.raw;
}

describe('M03.1 OpenAIProvider, Cost Control, Commercial Truthfulness & PGlite Ledger', () => {
  it('defaults liveEnabled to false and blocks OpenAI when key or liveEnabled is missing', async () => {
    const defaultCfg = resolveAiMarketingConfig({});
    expect(defaultCfg.provider).toBe('mock');
    expect(defaultCfg.liveEnabled).toBe(false);
    expect(defaultCfg.dailyLimit).toBe(10);
    expect(defaultCfg.testBudgetUsd).toBe(5);
    expect(defaultCfg.monthlyBudgetUsd).toBe(20);

    const blockedProvider = new OpenAIProvider({ liveEnabled: false, apiKey: '' });
    await expect(blockedProvider.generateStrategy({ request: SCENARIO_A_SLOW_3D, commercialContext: {} }))
      .rejects.toMatchObject({ code: 'AI_LIVE_BLOCKED', statusCode: 503 });
  });

  it('calls OpenAI Responses API with Structured Outputs, store: false, zero tools, and calculates exact cost (Scenario A $60)', async () => {
    const validStrategy = await buildValidStrategyJson(SCENARIO_A_SLOW_3D);
    // Deliberately put wrong LLM math into budget to prove server-side deterministic recalculation overwrites it!
    validStrategy.mediaPlan.totalBudgetMinor = 999999;

    const createMock = vi.fn(async (params) => {
      expect(params.model).toBe('gpt-4.1-mini');
      expect(params.store).toBe(false);
      expect(params.tools).toBeUndefined();
      expect(params.text.format.type).toBe('json_schema');
      expect(params.text.format.strict).toBe(true);
      expect(params.max_output_tokens).toBe(4500);

      return {
        output_text: JSON.stringify(validStrategy),
        usage: { input_tokens: 2800, output_tokens: 3400 },
      };
    });

    const provider = new OpenAIProvider({
      liveEnabled: true,
      apiKey: FAKE_OPENAI_KEY,
      model: 'gpt-4.1-mini',
      maxOutputTokens: 4500,
      client: { responses: { create: createMock } },
      sleepFn: async () => {},
    });

    const service = new AiTargetingStrategyService({
      aiProvider: provider,
      aiConfig: resolveAiMarketingConfig({
        MARKETING_AI_PROVIDER: 'openai',
        MARKETING_AI_LIVE_ENABLED: 'true',
        OPENAI_API_KEY: FAKE_OPENAI_KEY,
        OPENAI_MODEL: 'gpt-4.1-mini',
      }),
    });

    const rec = await service.generateStrategy(directorUser, SCENARIO_A_SLOW_3D);
    expect(createMock).toHaveBeenCalledTimes(1);
    expect(rec.isMockAi).toBe(false);
    expect(rec.aiProvider).toBe('OPENAI_PROVIDER');
    expect(rec.aiModel).toBe('gpt-4.1-mini');
    // Server deterministically fixed budget to exact $60.00 (6000 minor), never trusting LLM 999999!
    expect(rec.strategy.mediaPlan.totalBudgetMinor).toBe(6000);
    expect(rec.strategy.mediaPlan.dailyBudgetMinor).toBe(2000);
    expect(rec.strategy.budgetAllocation.reduce((s, b) => s + b.amountMinor, 0)).toBe(6000);
    // Exact cost: (2800/1M)*0.40 + (3400/1M)*1.60 = 0.00112 + 0.00544 = 0.00656 USD
    expect(rec.tokenUsage.estimatedCostUsd).toBe(calculateTokenCostUsd('gpt-4.1-mini', 2800, 3400));
    expect(rec.tokenUsage.estimatedCostUsd).toBe(0.00656);

    const status = await service.getAiStatus(directorUser, 3);
    expect(status.usage.dailyUsed).toBe(1);
    expect(status.usage.monthlySpentUsd).toBe(0.00656);
    expect(JSON.stringify(status)).not.toContain(FAKE_OPENAI_KEY);
  });

  it('rejects hallucinated discount from LLM when CRM has no verified discounts for chosen unit', async () => {
    const reqNoDiscount = {
      ...SCENARIO_B_14D,
      unitSelectionMode: 'CUSTOM',
      selectedUnitIds: [302], // unit 302 has discountMinor: 0
      offer: 'Квартиры в рассрочку до 24 месяцев от застройщика ТОЗОН',
    };
    const strategy = await buildValidStrategyJson(reqNoDiscount);
    strategy.adCopies[0].primaryText = 'Только сегодня секретная скидка -30% на все квартиры!';

    const provider = new OpenAIProvider({
      liveEnabled: true,
      apiKey: FAKE_OPENAI_KEY,
      client: { responses: { create: vi.fn(async () => ({ output_text: JSON.stringify(strategy), usage: { input_tokens: 1000, output_tokens: 1000 } })) } },
      sleepFn: async () => {},
    });

    const service = new AiTargetingStrategyService({ aiProvider: provider });
    await expect(service.generateStrategy(directorUser, reqNoDiscount))
      .rejects.toMatchObject({ code: 'MARKETING_AI_HALLUCINATED_DISCOUNT', statusCode: 502 });

    // M03.5 §5: Billed provider response rejected by validator MUST record actual token cost ($0.002) and daily count (1)
    const status = await service.getAiStatus(directorUser, 3);
    expect(status.usage.monthlySpentUsd).toBeCloseTo(0.002, 5);
    expect(status.usage.dailyUsed).toBe(1);
  });

  it('handles OpenAI 401 auth error, 429 rate limit, timeout, malformed JSON, and model refusal without leaking key', async () => {
    const makeSvc = (createFn) => new AiTargetingStrategyService({
      aiProvider: new OpenAIProvider({
        liveEnabled: true,
        apiKey: FAKE_OPENAI_KEY,
        maxRetries: 1,
        client: { responses: { create: createFn } },
        sleepFn: async () => {},
      }),
    });

    // 1. Auth 401 (no retry)
    const authFn = vi.fn(async () => { const e = new Error(`Invalid key ${FAKE_OPENAI_KEY}`); e.status = 401; throw e; });
    await expect(makeSvc(authFn).generateStrategy(directorUser, SCENARIO_B_14D))
      .rejects.toMatchObject({ code: 'MARKETING_AI_AUTH_ERROR', statusCode: 401 });
    expect(authFn).toHaveBeenCalledTimes(1);

    // 2. Rate limit 429 (retries once then throws 429)
    const rlFn = vi.fn(async () => { const e = new Error('Rate limit'); e.status = 429; throw e; });
    await expect(makeSvc(rlFn).generateStrategy(directorUser, SCENARIO_B_14D))
      .rejects.toMatchObject({ code: 'MARKETING_AI_RATE_LIMITED', statusCode: 429 });
    expect(rlFn).toHaveBeenCalledTimes(2);

    // 3. Timeout
    const toFn = vi.fn(async () => { const e = new Error('timeout'); e.name = 'APIConnectionTimeoutError'; throw e; });
    await expect(makeSvc(toFn).generateStrategy(directorUser, SCENARIO_B_14D))
      .rejects.toMatchObject({ code: 'MARKETING_AI_TIMEOUT', statusCode: 504 });

    // 4. Malformed JSON
    const badFn = vi.fn(async () => ({ output_text: '{not-valid-json', usage: {} }));
    await expect(makeSvc(badFn).generateStrategy(directorUser, SCENARIO_B_14D))
      .rejects.toMatchObject({ code: 'MARKETING_AI_SCHEMA_INVALID', statusCode: 502 });

    // 5. Model Refusal
    const refFn = vi.fn(async () => ({
      output: [{ content: [{ type: 'refusal', refusal: `Cannot comply ${FAKE_OPENAI_KEY}` }] }],
    }));
    try {
      await makeSvc(refFn).generateStrategy(directorUser, SCENARIO_B_14D);
      expect.unreachable('should throw refusal');
    } catch (err) {
      expect(err.code).toBe('MARKETING_AI_REFUSAL');
      expect(err.statusCode).toBe(422);
      expect(err.message).not.toContain(FAKE_OPENAI_KEY);
    }
  });

  it('enforces budget cap, daily limit, duplicate in-flight lock, and parallel concurrency reservation', async () => {
    const costControl = new AiCostControlService({
      dailyLimit: 2,
      testBudgetUsd: 0.012, // allows 1 reservation (~$0.0084) but blocks 2nd concurrent reservation!
      monthlyBudgetUsd: 20,
      activeBudgetCapUsd: 0.012,
      maxOutputTokens: 4500,
    });

    const hash1 = computeRequestHash({ projectId: 3, request: SCENARIO_A_SLOW_3D, commercialSnapshot: {} });
    const hash2 = computeRequestHash({ projectId: 3, request: SCENARIO_B_14D, commercialSnapshot: {} });

    const r1 = await costControl.reserve({
      userId: 2, projectId: 3, provider: 'OPENAI_PROVIDER', model: 'gpt-4.1-mini', isMock: false, requestHash: hash1,
    });

    // Identical concurrent request -> 409 duplicate in-flight
    await expect(costControl.reserve({
      userId: 2, projectId: 3, provider: 'OPENAI_PROVIDER', model: 'gpt-4.1-mini', isMock: false, requestHash: hash1,
    })).rejects.toMatchObject({ code: 'MARKETING_AI_DUPLICATE_IN_FLIGHT', statusCode: 409 });

    // Parallel different request -> blocked by budget reservation (0.0084 + 0.0084 > 0.012)
    await expect(costControl.reserve({
      userId: 2, projectId: 3, provider: 'OPENAI_PROVIDER', model: 'gpt-4.1-mini', isMock: false, requestHash: hash2,
    })).rejects.toMatchObject({ code: 'MARKETING_AI_BUDGET_EXCEEDED', statusCode: 429 });

    await costControl.settle(r1.id, { success: true, inputTokens: 1000, outputTokens: 1000, actualCostUsd: 0.002, requestHash: hash1 });
  });

  it('persists AI usage ledger in isolated PGlite (084 + rollback) and enforces admin-only ai-config RBAC', { timeout: 20000 }, async () => {
    const db = new PGlite();
    await db.exec(fs.readFileSync(MIGRATION_084, 'utf8'));

    const ledger = new AiCostControlService({ dailyLimit: 10, testBudgetUsd: 5, monthlyBudgetUsd: 20 }, { pgClient: db });
    const r = await ledger.reserve({
      userId: 2, projectId: 3, provider: 'OPENAI_PROVIDER', model: 'gpt-4.1-mini', isMock: false, requestHash: 'hash-pg-1',
    });
    await ledger.settle(r.id, { success: true, inputTokens: 2000, outputTokens: 3000, actualCostUsd: 0.0056, requestHash: 'hash-pg-1' });

    const summary = await ledger.getSummary();
    expect(summary.dailyUsed).toBe(1);
    expect(summary.monthlySpentUsd).toBe(0.0056);
    expect(summary.recentHistory).toHaveLength(1);

    await db.exec(fs.readFileSync(ROLLBACK_084, 'utf8'));
    const check = await db.query(`SELECT to_regclass('public.mkt_ai_usage_ledger') AS tbl`);
    expect(check.rows[0].tbl).toBeNull();
    await db.close();

    // Admin-only AI config RBAC check
    const app = express();
    app.use(express.json());
    const marketingSvc = new MarketingService({ adapter: new MockMetaPlatformAdapter(), config: { mode: 'mock', projectId: 3, adAccountId: 'act_9000000001' } });
    const marketer = { id: 15, role: 'MARKETING_MANAGER', is_active: 1, permissions: ['access.v2', 'marketing.view', 'marketing.strategy.view'], all_projects_access: true };
    app.use('/api/marketing', createMarketingRouter({
      service: marketingSvc,
      authMiddleware: (req, _res, next) => { req.user = marketer; next(); },
    }));

    const statusOk = await request(app).get('/api/marketing/strategies/ai-status');
    expect(statusOk.status).toBe(200);
    expect(statusOk.body.data.liveStatus).toBe('AI_LIVE_BLOCKED');

    const configDenied = await request(app).patch('/api/marketing/strategies/ai-config').send({ dailyLimit: 5 });
    expect(configDenied.status).toBe(403);
  });
});
