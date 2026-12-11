import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { formatTajikPublicText } from '../aiTargeting/commercialDataNormalizer.js';
import {
  VALIDATOR_VERSION,
  auditStrategyCommercialTruth,
  verifyAndEnforceStrategyTruth,
} from '../aiTargeting/commercialTruth.verifier.js';
import { SandboxCrmContextProvider } from '../aiTargeting/crmContext.provider.js';
import { MockAIProvider } from '../aiTargeting/mockAiProvider.js';
import { OpenAIProvider } from '../aiTargeting/openAiProvider.js';
import { AiCostControlService } from '../aiTargeting/costControl.service.js';
import { AiTargetingStrategyService } from '../aiTargeting/strategy.service.js';
import { MARKETING_PERMISSIONS } from '../rbac/marketingAccess.js';

const ADMIN_USER = {
  id: 1,
  name: 'Admin TOZON',
  role: 'ADMIN',
  is_active: true,
  allowed_project_ids: [3],
  permissions: Object.values(MARKETING_PERMISSIONS),
};

const crm = new SandboxCrmContextProvider();
const mockAi = new MockAIProvider();

const BASE_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'SLOW_MOVING',
  selectedUnitIds: [],
  offer: 'Квартиры в рассрочку до 24 мес., ПВ от 30%',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 3,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: '',
};

async function makeStrategy(ctxOverride = null) {
  const commercialContext = ctxOverride || crm.resolveCommercialContext({
    projectId: 3,
    unitSelectionMode: 'SLOW_MOVING',
  });
  const res = await mockAi.generateStrategy({
    request: BASE_REQ,
    commercialContext,
    policyReport: { housingCategoryRequired: false },
  });
  return { strategy: res.raw, commercialContext };
}

describe('M03.5 §3 — Contextual Fee Validation (RU & TG)', () => {
  it('allows neutral buyer fears, objections, questions, and manager checks in RU & TG', async () => {
    const { strategy, commercialContext } = await makeStrategy();
    strategy.buyerPersonas[0].objections = [
      'Беспокойство о скрытых платежах и дополнительных расходах',
      'Сомнения насчёт скрытых комиссий при оформлении',
      'Нигаронӣ аз пардохтҳои пинҳонӣ',
    ];
    strategy.leadForm.qualifyingQuestions.push('Есть ли скрытые комиссии?');
    strategy.leadHandlingPlan.steps.push('Менеджеру уточнить отсутствие скрытых платежей по договору.');

    const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext });
    expect(report.validatorVersion).toBe('2.4.0');
    expect(VALIDATOR_VERSION).toBe('2.4.0');
    expect(report.passed).toBe(true);
  });

  it('blocks affirmative unverified fee/no-extra-fee promises in ANY section including buyerPersonas & videoScripts', async () => {
    const affirmativeViolations = [
      { target: 'videoScripts', text: 'Рассрочка без процентов и дополнительных платежей.', code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES' },
      { target: 'videoScripts', text: 'Рассрочка без переплат и комиссий.', code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES' },
      { target: 'adCopiesTg', text: 'Пардохти қисмӣ бидуни фоиз ва пардохтҳои изофӣ.', code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES' },
      { target: 'buyerPersonas', text: 'Обязательная комиссия 5% при оформлении.', code: 'MARKETING_AI_UNVERIFIED_FEES' },
      { target: 'buyerPersonas', text: 'Покупатель получает рассрочку без дополнительных платежей.', code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES' },
    ];

    for (const v of affirmativeViolations) {
      const { strategy, commercialContext } = await makeStrategy();
      if (v.target === 'videoScripts') strategy.videoScripts[0].body += ` ${v.text}`;
      else if (v.target === 'adCopiesTg') strategy.adCopies.find(c => c.language === 'tg').primaryText += ` ${v.text}`;
      else strategy.buyerPersonas[0].need += ` ${v.text}`;

      const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext });
      expect(report.passed).toBe(false);
      expect(report.blockingIssues.some(i => i.code === v.code)).toBe(true);
    }
  });
});

describe('M03.5 §4 — Strict Family Discount Validation & Historical Re-Validation', () => {
  it('allows plain "Тахфиф 3500 USD" when $3,500 standard discount is verified, but blocks "Тахфифи оилавӣ" and "Семейная скидка" without familyDiscountVerified', async () => {
    const { strategy, commercialContext } = await makeStrategy();
    expect(commercialContext.verifiedDiscounts[0].discountMinor).toBe(350000);
    expect(commercialContext.verifiedDiscounts[0].familyDiscountVerified).toBe(false);

    // 1. Plain "Тахфиф 3500 USD" -> PASS
    const plainTg = structuredClone(strategy);
    plainTg.adCopies.find(c => c.language === 'tg').headline = 'Хонаи 3-ҳуҷрагӣ дар TOZON PLAZA — тахфиф 3500 USD';
    plainTg.adCopies.find(c => c.language === 'ru').headline = 'Квартира 3-комнатная в TOZON PLAZA — скидка 3500 USD';
    expect(auditStrategyCommercialTruth(plainTg, { request: BASE_REQ, commercialContext }).passed).toBe(true);

    // 2. "Тахфифи оилавӣ 3500 USD" without familyDiscountVerified -> BLOCKED
    const familyTg = structuredClone(strategy);
    familyTg.adCopies.find(c => c.language === 'tg').headline = 'Тахфифи оилавӣ 3500 USD барои хонаҳои 3-ҳуҷрагӣ';
    const rFamilyTg = auditStrategyCommercialTruth(familyTg, { request: BASE_REQ, commercialContext });
    expect(rFamilyTg.passed).toBe(false);
    expect(rFamilyTg.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_FAMILY_DISCOUNT')).toBe(true);

    // 3. "Семейная скидка" without familyDiscountVerified -> BLOCKED
    const familyRu = structuredClone(strategy);
    familyRu.adCopies.find(c => c.language === 'ru').headline = 'Семейная скидка 3500 USD на 3-комнатные квартиры';
    const rFamilyRu = auditStrategyCommercialTruth(familyRu, { request: BASE_REQ, commercialContext });
    expect(rFamilyRu.passed).toBe(false);
    expect(rFamilyRu.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_FAMILY_DISCOUNT')).toBe(true);

    // 4. "Семейная скидка" / "Тахфифи оилавӣ" WITH familyDiscountVerified: true (bilingual parity) -> PASS
    const verifiedFamilyCtx = structuredClone(commercialContext);
    verifiedFamilyCtx.verifiedDiscounts[0].familyDiscountVerified = true;
    familyRu.adCopies.find(c => c.language === 'tg').headline = 'Тахфифи оилавӣ 3500 USD барои хонаҳои 3-ҳуҷрагӣ';
    const rAllowed = auditStrategyCommercialTruth(familyRu, { request: BASE_REQ, commercialContext: verifiedFamilyCtx });
    expect(rAllowed.passed).toBe(true);
  });

  it('re-validates previously saved strategies on APPROVED and Excel export without mutating historical record', async () => {
    const service = new AiTargetingStrategyService({ aiProvider: new MockAIProvider() });
    const rec = await service.generateStrategy(ADMIN_USER, BASE_REQ);

    // Simulate an older saved strategy from v2.1.0 that passed previously but contains unverified "Тахфифи оилавӣ"
    rec.strategy.adCopies.find(c => c.language === 'tg').description = 'Тахфифи оилавӣ 3500 USD';
    const origVersion = rec.version;
    const origReportRef = rec.verificationReport;

    expect(() => service.transitionStatus(ADMIN_USER, rec.id, { status: 'APPROVED' }))
      .toThrow(/актуальной версией валидатора/i);
    await expect(service.exportMediaPlanExcel(ADMIN_USER, rec.id))
      .rejects.toThrow(/актуальной версией валидатора/i);

    // Historical metadata must NOT be mutated
    expect(rec.version).toBe(origVersion);
    expect(rec.verificationReport).toBe(origReportRef);
    expect(rec.status).toBe('GENERATED');
  });
});

describe('M03.5 §5 — Rejected Generation Financial Accounting (Actual Usage + Idempotency + PGlite 084)', () => {
  it('records actual OpenAI tokens, cachedTokens, requestId, latencyMs and cost on REJECTED_BY_VALIDATOR without double counting', async () => {
    const db = new PGlite();
    const sql084 = readFileSync(
      new URL('../../../db/migrations/084_marketing_ai_usage_ledger.sql', import.meta.url),
      'utf8',
    );
    await db.exec(sql084);

    const costControl = new AiCostControlService(
      { model: 'gpt-4.1-mini', dailyLimit: 10, testBudgetUsd: 5, monthlyBudgetUsd: 5, maxOutputTokens: 4500 },
      { pgClient: db },
    );

    // Build a valid strategy structure, then inject an unverified "Семейная скидка" so CommercialTruthVerifier rejects it AFTER OpenAI returns
    const { strategy } = await makeStrategy();
    strategy.adCopies[0].headline = 'Семейная скидка 3500 USD на квартиры!';

    const fakeClient = {
      responses: {
        create: vi.fn().mockResolvedValue({
          id: 'resp_m03_5_rejected_001',
          output_text: JSON.stringify(strategy),
          usage: {
            input_tokens: 4000,
            output_tokens: 3000,
            input_tokens_details: { cached_tokens: 512 },
          },
        }),
      },
    };

    const provider = new OpenAIProvider({
      liveEnabled: true,
      apiKey: 'sk-test-m03-5-only',
      maxRetries: 0,
      client: fakeClient,
    });

    const service = new AiTargetingStrategyService({ aiProvider: provider, costControlService: costControl });
    await expect(service.generateStrategy(ADMIN_USER, BASE_REQ)).rejects.toMatchObject({
      code: 'MARKETING_AI_UNCONFIRMED_FAMILY_DISCOUNT',
    });

    const rows = await db.query(
      'SELECT id, status, input_tokens, output_tokens, cached_tokens, actual_cost_usd, provider_request_id, generation_outcome, validation_outcome, rejection_reason FROM public.mkt_ai_usage_ledger',
    );
    expect(rows.rows).toHaveLength(1);
    const row = rows.rows[0];
    expect(row.status).toBe('REJECTED_BY_VALIDATOR');
    expect(row.input_tokens).toBe(4000);
    expect(row.output_tokens).toBe(3000);
    expect(row.cached_tokens).toBe(512);
    expect(Number(row.actual_cost_usd)).toBeCloseTo(0.0064, 5); // (4000*0.40 + 3000*1.60)/1e6 = 0.0064
    expect(row.provider_request_id).toBe('resp_m03_5_rejected_001');
    expect(row.generation_outcome).toBe('SUCCESS');
    expect(row.validation_outcome).toBe('REJECTED_BY_VALIDATOR');
    expect(row.rejection_reason).toContain('семейная скидка');

    // Summary MUST include rejected generation actual cost and daily count
    const summary1 = await costControl.getSummary();
    expect(summary1.dailyUsed).toBe(1);
    expect(summary1.monthlySpentUsd).toBeCloseTo(0.0064, 5);

    // Idempotency: re-settling the same reservation must NOT double-account or overwrite
    await costControl.settle(row.id, { outcomeStatus: 'COMPLETED', actualCostUsd: 9.99 });
    const summary2 = await costControl.getSummary();
    expect(summary2.monthlySpentUsd).toBeCloseTo(0.0064, 5);

    await db.close();
  }, 20000);

  it('retains conservative reserved cost when REJECTED_BY_VALIDATOR has zero/missing usage', async () => {
    const costControl = new AiCostControlService({
      model: 'gpt-4.1-mini',
      dailyLimit: 10,
      testBudgetUsd: 5,
      monthlyBudgetUsd: 5,
      maxOutputTokens: 4500,
    });
    const res = await costControl.reserve({
      userId: 1,
      projectId: 3,
      provider: 'OPENAI_PROVIDER',
      model: 'gpt-4.1-mini',
      isMock: false,
      requestHash: 'hash_missing_usage',
    });
    await costControl.settle(res.id, {
      success: false,
      outcomeStatus: 'REJECTED_BY_VALIDATOR',
      actualCostUsd: 0,
      rejectionReason: 'Malformed output without usage',
    });
    const summary = await costControl.getSummary();
    expect(summary.dailyUsed).toBe(1);
    expect(summary.monthlySpentUsd).toBeCloseTo(res.reservedCostUsd, 6);
  });
});

describe('M03.5 §6 — Deterministic Public Tajik Formatting', () => {
  it('formats area, USD amounts, and percentages deterministically without changing canonical USD fields', async () => {
    expect(formatTajikPublicText('Масоҳати хона 64.20 м², нархи хона 69454.00 USD, тахфиф 3500 USD, пешпардохт аз 30%.'))
      .toBe('Масоҳати хона 64,20 м², нархи хона 69 454 доллари ИМА, тахфиф 3 500 доллари ИМА, пешпардохт аз 30 фоиз.');

    const { strategy, commercialContext } = await makeStrategy();
    const verified = verifyAndEnforceStrategyTruth(strategy, { request: BASE_REQ, commercialContext });
    const tgCopy = verified.adCopies.find(c => c.language === 'tg');
    expect(tgCopy.primaryText).toContain('доллари ИМА');
    expect(tgCopy.primaryText).toContain('фоиз');
    expect(tgCopy.primaryText).toMatch(/\d+,\d{2}\s*м²/);
    // Machine-readable fields remain canonical USD integers
    expect(verified.mediaPlan.currency).toBe('USD');
    expect(verified.mediaPlan.totalBudgetMinor).toBe(6000);
  });
});
