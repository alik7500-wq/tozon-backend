import { describe, expect, it, vi } from 'vitest';
import { estimateReservationCostUsd, resolveAiMarketingConfig } from '../aiTargeting/aiConfig.js';
import { createTozonPlazaActualPricingProvider } from '../aiTargeting/crmContext.provider.js';
import { buildCommercialFactCatalog } from '../aiTargeting/commercialFactCatalog.js';
import { auditStrategyCommercialTruth } from '../aiTargeting/commercialTruth.verifier.js';
import { MockAIProvider } from '../aiTargeting/mockAiProvider.js';
import { OpenAIProvider, buildStrategyJsonSchema } from '../aiTargeting/openAiProvider.js';
import { AiCostControlService } from '../aiTargeting/costControl.service.js';
import { RejectedDiagnosticsStore } from '../aiTargeting/rejectedDiagnostics.store.js';
import { AiTargetingStrategyService } from '../aiTargeting/strategy.service.js';
import { createStrategyController } from '../aiTargeting/strategy.controller.js';
import { MARKETING_PERMISSIONS } from '../rbac/marketingAccess.js';

const ADMIN_USER = {
  id: 1,
  name: 'Admin TOZON',
  role: 'ADMIN',
  is_active: true,
  allowed_project_ids: [3],
  permissions: Object.values(MARKETING_PERMISSIONS),
};

const MARKETER_USER = {
  id: 5,
  name: 'Marketer TOZON',
  role: 'MARKETER',
  is_active: true,
  allowed_project_ids: [3],
  permissions: [
    MARKETING_PERMISSIONS.STRATEGY_VIEW,
    MARKETING_PERMISSIONS.STRATEGY_CREATE,
  ],
};

const REQ_A = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Покупка квартиры в ЖК TOZON PLAZA без первоначального взноса: рассрочка 36 месяцев (650 USD/м²) или 40 месяцев (700 USD/м²)',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 3,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
};

const REQ_B = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Квартиры в ЖК TOZON PLAZA: рассрочка 36 и 40 месяцев (ПВ 0%–50%) или полная оплата 100% по 550 USD/м²',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 14,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
};

describe('M03.7 Final Reliability Patch', () => {
  it('§3 fails closed on misspelled constructor keys (crmProvider, costControl) and missing explicit CRM provider', () => {
    expect(() => new AiTargetingStrategyService({
      crmProvider: createTozonPlazaActualPricingProvider(),
    })).toThrow(/Недопустимые параметры конфигурации.*crmProvider/);

    expect(() => new AiTargetingStrategyService({
      costControl: new AiCostControlService(),
    })).toThrow(/Недопустимые параметры конфигурации.*costControl/);

    expect(() => new AiTargetingStrategyService({
      requireExplicitCrmProvider: true,
    })).toThrow(/crmContextProvider/);

    const actualCrm = createTozonPlazaActualPricingProvider();
    const ctx = actualCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    expect(ctx.paymentPlans).toHaveLength(11);
    expect(ctx.verifiedDiscounts).toHaveLength(0);
    expect(ctx.source).toBe('CRM_TOZON_PLAZA_ACTUAL_PRICING');
    const catalog = buildCommercialFactCatalog(ctx, REQ_B);
    expect(catalog.tariffs).toHaveLength(11);
    expect(catalog.facts.every(f => f.projectId === 3)).toBe(true);
  });

  it('§4 blocks all 10 mandatory unverified RU/TG fee/markup/interest promises across public sections while allowing neutral buyer objections', async () => {
    const actualCrm = createTozonPlazaActualPricingProvider();
    const ctx = actualCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const mockAi = new MockAIProvider();
    const base = (await mockAi.generateStrategy({
      request: REQ_B,
      commercialContext: ctx,
      policyReport: { housingCategoryApplicable: false, specialAdCategories: [], violations: [] },
    })).raw;

    const cleanAudit = auditStrategyCommercialTruth(base, { request: REQ_B, commercialContext: ctx });
    expect(cleanAudit.passed).toBe(true);

    const forbiddenPhrases = [
      { label: 'Без переплат', text: 'Покупайте квартиру без переплат!', target: 'adCopies[0].headline' },
      { label: 'Без дополнительных комиссий', text: 'Оформление без\u00A0дополнительных комиссий.', target: 'adCopies[0].primaryText' },
      { label: 'Без переплат и дополнительных комиссий', text: 'Рассрочка без переплат и дополнительных комиссий.', target: 'videoScripts[0].body' },
      { label: 'Без скрытых платежей', text: 'Договор без скрытых платежей и сборов.', target: 'adCopies[0].description' },
      { label: 'Без процентов', text: 'Выгодная рассрочка без процентов.', target: 'adCopies[0].cta' },
      { label: 'Без наценки', text: 'Квартира без наценки от застройщика.', target: 'leadForm.introBody' },
      { label: 'Бе маблағи иловагӣ', text: 'Пардохти қисм ба қисм бе маблағи иловагӣ.', target: 'videoScripts[1].body' },
      { label: 'Бе фоиз', text: 'Хона бе\u00A0фоиз дар TOZON PLAZA.', target: 'adCopies[3].headline' },
      { label: 'Бе комиссия', text: 'Шартнома бе комиссия баста мешавад.', target: 'adCopies[3].description' },
      { label: 'Бидуни пардохтҳои иловагӣ', text: 'Харид бидуни пардохтҳои иловагӣ.', target: 'adCopies[3].primaryText' },
    ];

    for (const tc of forbiddenPhrases) {
      const mutated = JSON.parse(JSON.stringify(base));
      if (tc.target === 'adCopies[0].headline') mutated.adCopies[0].headline = tc.text;
      if (tc.target === 'adCopies[0].primaryText') mutated.adCopies[0].primaryText = tc.text;
      if (tc.target === 'videoScripts[0].body') mutated.videoScripts[0].body = tc.text;
      if (tc.target === 'adCopies[0].description') mutated.adCopies[0].description = tc.text;
      if (tc.target === 'adCopies[0].cta') mutated.adCopies[0].cta = tc.text;
      if (tc.target === 'leadForm.introBody') mutated.leadForm.introBody = tc.text;
      if (tc.target === 'videoScripts[1].body') mutated.videoScripts[1].body = tc.text;
      if (tc.target === 'adCopies[3].headline') mutated.adCopies[3].headline = tc.text;
      if (tc.target === 'adCopies[3].description') mutated.adCopies[3].description = tc.text;
      if (tc.target === 'adCopies[3].primaryText') mutated.adCopies[3].primaryText = tc.text;

      const res = auditStrategyCommercialTruth(mutated, { request: REQ_B, commercialContext: ctx });
      expect(res.passed, `Expected "${tc.label}" in ${tc.target} to be BLOCKED`).toBe(false);
    }

    // Neutral buyer objections & questions MUST remain allowed
    const neutral = JSON.parse(JSON.stringify(base));
    neutral.buyerPersonas[0].objections = [
      'Опасения по поводу скрытых комиссий и дополнительных платежей',
      'Вопрос: есть ли дополнительные платежи при оформлении?',
    ];
    const neutralAudit = auditStrategyCommercialTruth(neutral, { request: REQ_B, commercialContext: ctx });
    expect(neutralAudit.passed).toBe(true);
  });

  it('§5 & §8 enforces strict:true JSON Schema and blocks Планировкаҳо, Оред хонае, and в Хужанде', async () => {
    const schema = buildStrategyJsonSchema();
    const checkStrict = (node) => {
      if (!node || typeof node !== 'object') return;
      if (node.type === 'object' && node.properties) {
        expect(node.additionalProperties).toBe(false);
        expect(new Set(node.required)).toEqual(new Set(Object.keys(node.properties)));
        for (const v of Object.values(node.properties)) checkStrict(v);
      }
      if (node.items) checkStrict(node.items);
    };
    checkStrict(schema);

    const actualCrm = createTozonPlazaActualPricingProvider();
    const ctx = actualCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const mockAi = new MockAIProvider();
    const base = (await mockAi.generateStrategy({
      request: REQ_B,
      commercialContext: ctx,
      policyReport: { housingCategoryApplicable: false, specialAdCategories: [], violations: [] },
    })).raw;

    const tgPlanirovka = JSON.parse(JSON.stringify(base));
    tgPlanirovka.adCopies.find(c => c.language === 'tg').primaryText += ' Планировкаҳо дастрасанд.';
    expect(auditStrategyCommercialTruth(tgPlanirovka, { request: REQ_B, commercialContext: ctx }).passed).toBe(false);

    const tgOred = JSON.parse(JSON.stringify(base));
    tgOred.videoScripts.find(v => v.language === 'tg').hook = 'Оред хонае дар Хуҷанд гиред?';
    expect(auditStrategyCommercialTruth(tgOred, { request: REQ_B, commercialContext: ctx }).passed).toBe(false);

    const ruTypo = JSON.parse(JSON.stringify(base));
    ruTypo.adCopies.find(c => c.language === 'ru').primaryText += ' Новые квартиры в Хужанде.';
    const ruTypoRes = auditStrategyCommercialTruth(ruTypo, { request: REQ_B, commercialContext: ctx });
    expect(ruTypoRes.passed).toBe(false);
    expect(ruTypoRes.blockingIssues.some(i => i.code === 'MARKETING_AI_RU_SPELLING_ERROR')).toBe(true);
  });

  it('§6 & §7 handles status:incomplete and invalid JSON with usage accounting, conservative fallback, diagnostics, and RBAC usage redaction', async () => {
    // 1. Reservation math for maxOutputTokens=8000 on gpt-4.1-mini
    const cfg = resolveAiMarketingConfig({ MARKETING_AI_MAX_OUTPUT_TOKENS: '8000', MARKETING_AI_MONTHLY_BUDGET_USD: '5' });
    expect(cfg.maxOutputTokens).toBe(8000);
    expect(cfg.liveEnabled).toBe(false);
    expect(estimateReservationCostUsd('gpt-4.1-mini', 3000, 8000)).toBe(0.014);

    // 2. Mock OpenAI status:incomplete WITH usage -> INCOMPLETE_OUTPUT + exact cost + diagnostics
    const costControl = new AiCostControlService({ monthlyBudgetUsd: 5, testBudgetUsd: 5, dailyLimit: 10, maxOutputTokens: 8000 });
    const diagnostics = new RejectedDiagnosticsStore({ maxEntries: 20 });
    const incompleteClient = {
      responses: {
        create: vi.fn().mockResolvedValue({
          id: 'resp_incomplete_001',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output_text: '{"schemaVersion":"1.0","truncated":',
          usage: { input_tokens: 3200, output_tokens: 4500, input_tokens_details: { cached_tokens: 500 } },
        }),
      },
    };
    const providerIncomplete = new OpenAIProvider({
      liveEnabled: true,
      apiKey: 'sk-test-redacted-key',
      model: 'gpt-4.1-mini',
      maxOutputTokens: 8000,
      maxRetries: 0,
      client: incompleteClient,
    });
    const svcIncomplete = new AiTargetingStrategyService({
      crmContextProvider: createTozonPlazaActualPricingProvider(),
      aiProvider: providerIncomplete,
      costControlService: costControl,
      diagnosticsStore: diagnostics,
      requireExplicitCrmProvider: true,
    });

    await expect(svcIncomplete.generateStrategy(ADMIN_USER, REQ_B)).rejects.toMatchObject({
      code: 'MARKETING_AI_INCOMPLETE_OUTPUT',
    });

    const sum1 = await costControl.getSummary();
    expect(sum1.dailyUsed).toBe(1);
    expect(sum1.monthlySpentUsd).toBeCloseTo(0.00848, 5);
    expect(sum1.recentHistory[0].status).toBe('INCOMPLETE_OUTPUT');
    expect(diagnostics.list()).toHaveLength(1);
    expect(diagnostics.list()[0].requestId).toBe('resp_incomplete_001');

    // 3. Mock OpenAI invalid JSON WITH usage -> SCHEMA_INVALID + exact cost + diagnostics
    const badJsonClient = {
      responses: {
        create: vi.fn().mockResolvedValue({
          id: 'resp_badjson_002',
          status: 'completed',
          output_text: '{not valid json',
          usage: { input_tokens: 2500, output_tokens: 1000, input_tokens_details: { cached_tokens: 0 } },
        }),
      },
    };
    const svcBadJson = new AiTargetingStrategyService({
      crmContextProvider: createTozonPlazaActualPricingProvider(),
      aiProvider: new OpenAIProvider({
        liveEnabled: true,
        apiKey: 'sk-test-redacted-key',
        model: 'gpt-4.1-mini',
        maxOutputTokens: 8000,
        maxRetries: 0,
        client: badJsonClient,
      }),
      costControlService: costControl,
      diagnosticsStore: diagnostics,
      requireExplicitCrmProvider: true,
    });

    await expect(svcBadJson.generateStrategy(ADMIN_USER, REQ_A)).rejects.toMatchObject({
      code: 'MARKETING_AI_SCHEMA_INVALID',
    });
    const sum2 = await costControl.getSummary();
    expect(sum2.dailyUsed).toBe(2);
    expect(sum2.monthlySpentUsd).toBeCloseTo(0.00848 + 0.0026, 5);
    expect(sum2.recentHistory[0].status).toBe('SCHEMA_INVALID');

    // 4. Mock OpenAI incomplete WITHOUT usage -> conservative reservation ($0.014) retained!
    const noUsageClient = {
      responses: {
        create: vi.fn().mockResolvedValue({
          id: 'resp_nousage_003',
          status: 'incomplete',
          incomplete_details: { reason: 'max_output_tokens' },
          output_text: '{"partial":',
          usage: null,
        }),
      },
    };
    const costNoUsage = new AiCostControlService({ monthlyBudgetUsd: 5, testBudgetUsd: 5, dailyLimit: 10, maxOutputTokens: 8000 });
    const svcNoUsage = new AiTargetingStrategyService({
      crmContextProvider: createTozonPlazaActualPricingProvider(),
      aiProvider: new OpenAIProvider({
        liveEnabled: true,
        apiKey: 'sk-test-redacted-key',
        model: 'gpt-4.1-mini',
        maxOutputTokens: 8000,
        maxRetries: 0,
        client: noUsageClient,
      }),
      costControlService: costNoUsage,
      requireExplicitCrmProvider: true,
    });
    await expect(svcNoUsage.generateStrategy(ADMIN_USER, REQ_A)).rejects.toMatchObject({
      code: 'MARKETING_AI_INCOMPLETE_OUTPUT',
    });
    const sumNoUsage = await costNoUsage.getSummary();
    expect(sumNoUsage.monthlySpentUsd).toBe(0.014);

    // 5. Controller strips internal usage/tokenUsage for non-ADMIN/DIRECTOR users
    const mockSvc = new AiTargetingStrategyService({
      crmContextProvider: createTozonPlazaActualPricingProvider({ allowedPlanCodes: ['PLAN_36M_DP0', 'PLAN_40M_DP0'] }),
      aiProvider: new MockAIProvider(),
      requireExplicitCrmProvider: true,
    });
    const ctrl = createStrategyController(mockSvc);
    const makeRes = () => {
      const r = { statusCode: 200, body: null };
      r.status = (c) => { r.statusCode = c; return r; };
      r.json = (b) => { r.body = b; return r; };
      return r;
    };

    const marketerRes = makeRes();
    await ctrl.generateStrategy({ user: MARKETER_USER, body: REQ_A }, marketerRes);
    expect(marketerRes.statusCode, JSON.stringify(marketerRes.body)).toBe(201);
    expect(marketerRes.body.data.tokenUsage).toBeUndefined();
    expect(marketerRes.body.data.usage).toBeUndefined();

    const adminRes = makeRes();
    await ctrl.generateStrategy({ user: ADMIN_USER, body: REQ_A }, adminRes);
    expect(adminRes.statusCode).toBe(201);
    expect(adminRes.body.data.usage).toBeDefined();
    expect(adminRes.body.data.tokenUsage).toBeDefined();
  });

  it('§3 Final Closure: distinguishes internal prohibitions from commercial promises & mixed RU/TG statements without exempting commercialConstraints or AD_COPY', async () => {
    const actualCrm = createTozonPlazaActualPricingProvider();
    const ctx = actualCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const mockAi = new MockAIProvider();
    const base = (await mockAi.generateStrategy({
      request: REQ_B,
      commercialContext: ctx,
      policyReport: { housingCategoryApplicable: false, specialAdCategories: [], violations: [] },
    })).raw;

    // 1. Positive RU/TG internal prohibition constraints -> PASS
    const allowedProhibitions = [
      'Без обещаний нулевого процента или без переплат',
      'Запрещено обещать рассрочку без процентов и без комиссий',
      'Бидуни ваъдаи бе фоиз ва бе маблағи иловагӣ',
      'Ваъдаи бе комиссия надиҳед',
    ];
    for (const note of allowedProhibitions) {
      const s = JSON.parse(JSON.stringify(base));
      s.productAnalysis.commercialConstraints = [note];
      const audit = auditStrategyCommercialTruth(s, { request: REQ_B, commercialContext: ctx });
      expect(audit.passed, `Expected internal prohibition "${note}" to PASS`).toBe(true);
    }

    // 2. Negative direct promises inside commercialConstraints -> BLOCKED (section NOT exempted)
    const directPromisesInConstraints = [
      'Рассрочка предоставляется без переплат и без комиссий',
      'Пардохти қисм ба қисм бе фоиз ва бе комиссия аст',
    ];
    for (const claim of directPromisesInConstraints) {
      const s = JSON.parse(JSON.stringify(base));
      s.productAnalysis.commercialConstraints = [claim];
      const audit = auditStrategyCommercialTruth(s, { request: REQ_B, commercialContext: ctx });
      expect(audit.passed, `Expected direct promise "${claim}" in commercialConstraints to be BLOCKED`).toBe(false);
    }

    // 3. Mixed statements (prohibition + adversative unverified promise) -> BLOCKED (RU & TG)
    const mixedStatements = [
      'Не обещать скидки, но рассрочка без переплат и без процентов',
      'Без обещаний акций; оформление без скрытых комиссий',
      'Ваъдаи тахфиф надиҳед, аммо пардохти қисм ба қисм бе фоиз аст',
    ];
    for (const mixed of mixedStatements) {
      const s = JSON.parse(JSON.stringify(base));
      s.productAnalysis.commercialConstraints = [mixed];
      const audit = auditStrategyCommercialTruth(s, { request: REQ_B, commercialContext: ctx });
      expect(audit.passed, `Expected mixed statement "${mixed}" to be BLOCKED`).toBe(false);
    }

    // 4. Public AD_COPY is NEVER exempted even with prohibition wording -> BLOCKED
    const sPublic = JSON.parse(JSON.stringify(base));
    sPublic.adCopies[0].primaryText += ' Без обещаний нулевого процента или без переплат.';
    expect(auditStrategyCommercialTruth(sPublic, { request: REQ_B, commercialContext: ctx }).passed).toBe(false);
  });
});
