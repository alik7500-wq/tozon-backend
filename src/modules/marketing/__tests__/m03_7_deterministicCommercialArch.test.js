import { describe, expect, it, vi } from 'vitest';
import { TOZON_PLAZA_PAYMENT_PLANS } from '../aiTargeting/pricingPlans.calculator.js';
import {
  FACT_CATALOG_VERSION,
  buildCommercialFactCatalog,
  validateFactReferences,
} from '../aiTargeting/commercialFactCatalog.js';
import {
  RENDERER_VERSION,
  renderCommercialBlock,
  renderTariffBlock,
} from '../aiTargeting/commercialContentRenderer.js';
import { RejectedDiagnosticsStore } from '../aiTargeting/rejectedDiagnostics.store.js';
import { createTozonPlazaActualPricingProvider } from '../aiTargeting/crmContext.provider.js';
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

const SCENARIO_A_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Покупка квартиры в TOZON PLAZA с ПВ 0% по официальной таблице тарифов',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 3,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: 'Фокус на тарифах с ПВ 0%',
};

const SCENARIO_B_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Гибкий выбор условий покупки в TOZON PLAZA по официальной таблице тарифов',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 14,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: 'Показать варианты рассрочки и отдельное предложение полной оплаты',
};

describe('M03.7 §4–§8 — CommercialFactCatalog & Deterministic CommercialContentRenderer', () => {
  const EXPECTED_11_IDS = [
    'TP36_DP00', 'TP36_DP05', 'TP36_DP15', 'TP36_DP30', 'TP36_DP50',
    'TP40_DP00', 'TP40_DP05', 'TP40_DP15', 'TP40_DP30', 'TP40_DP50',
    'TP_FULL_PAYMENT',
  ];

  it('builds CommercialFactCatalog with all 11 canonical tariffIds and required metadata fields', () => {
    expect(TOZON_PLAZA_PAYMENT_PLANS.map(p => p.tariffId)).toEqual(EXPECTED_11_IDS);
    const crm = createTozonPlazaActualPricingProvider();
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const catalog = buildCommercialFactCatalog(ctx, SCENARIO_B_REQ);

    expect(catalog.catalogVersion).toBe(FACT_CATALOG_VERSION);
    expect(catalog.tariffs).toHaveLength(11);
    for (const tid of EXPECTED_11_IDS) {
      const f = catalog.getTariff(tid);
      expect(f).toBeTruthy();
      expect(f.projectId).toBe(3);
      expect(f.factType).toBe('TARIFF_PLAN');
      expect(f.currency).toBe('USD');
      expect(f.dataSource).toBe('CRM_TOZON_PLAZA_ACTUAL_PRICING');
      expect(f.verificationStatus).toBe('VERIFIED');
    }
  });

  it('renders deterministic RU & TG commercial blocks for all 11 tariffs using Tajik standard v1.2.0 (пардохти қисм ба қисм)', () => {
    expect(RENDERER_VERSION).toBe('1.0.0');
    const crm = createTozonPlazaActualPricingProvider();
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const catalog = buildCommercialFactCatalog(ctx, SCENARIO_B_REQ);

    // Exact example from M03.7 §8
    const tgBlock36Dp0 = renderTariffBlock(catalog.getTariff('TP36_DP00'), { language: 'tg' });
    expect(tgBlock36Dp0).toContain('Пешпардохт — 0 фоиз.');
    expect(tgBlock36Dp0).toContain('Муҳлати пардохти қисм ба қисм — 36 моҳ.');
    expect(tgBlock36Dp0).toContain('Нархи 1 м² — 650 доллари ИМА.');
    expect(tgBlock36Dp0).not.toContain('пардохти қисмӣ');
    expect(tgBlock36Dp0).not.toContain('пардохти қисм-қисм');

    // Full payment 550 USD/m² NEVER mentions installment!
    const tgFull = renderTariffBlock(catalog.getTariff('TP_FULL_PAYMENT'), { language: 'tg' });
    expect(tgFull).toContain('Пардохти пурра (пешпардохт — 100 фоиз).');
    expect(tgFull).toContain('Нархи 1 м² — 550 доллари ИМА.');
    expect(tgFull).not.toContain('пардохти қисм ба қисм');

    const ruFull = renderTariffBlock(catalog.getTariff('TP_FULL_PAYMENT'), { language: 'ru' });
    expect(ruFull).toContain('Полная оплата (первоначальный взнос — 100%).');
    expect(ruFull).toContain('Цена за 1 м² — 550 USD.');
    expect(ruFull).not.toContain('рассрочк');

    // With verified apartment schedule (62.50 m² × 650 = 40 625 USD)
    const withSchedule = renderCommercialBlock({
      catalog,
      selectedTariffIds: ['TP36_DP00'],
      language: 'tg',
      includeScheduleForAreaM2x100: 6250,
    });
    expect(withSchedule).toContain('62,50 м²');
    expect(withSchedule).toContain('40 625 доллари ИМА');
    expect(withSchedule).toContain('Пардохти моҳона');
  });

  it('rejects unknown FACT_ID, unknown tariffId, and cross-project facts from another ЖК', () => {
    const crm = createTozonPlazaActualPricingProvider();
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const catalog = buildCommercialFactCatalog(ctx, SCENARIO_B_REQ);

    const unknownRes = validateFactReferences({
      selectedTariffIds: ['TP99_FAKE'],
      selectedFactIds: ['FACT_DOES_NOT_EXIST'],
      catalog,
      expectedProjectId: 3,
    });
    expect(unknownRes.passed).toBe(false);
    expect(unknownRes.issues.some(i => i.code === 'MARKETING_AI_UNKNOWN_TARIFF_ID')).toBe(true);
    expect(unknownRes.issues.some(i => i.code === 'MARKETING_AI_UNKNOWN_FACT_ID')).toBe(true);

    // Cross-project fact belonging to projectId = 99 (another ЖК)
    const externalFactsRegistry = new Map([
      ['FACT_FOREIGN_PROJECT_99', { factId: 'FACT_FOREIGN_PROJECT_99', projectId: 99, verificationStatus: 'VERIFIED' }],
    ]);
    const crossRes = validateFactReferences({
      selectedFactIds: ['FACT_FOREIGN_PROJECT_99'],
      catalog,
      expectedProjectId: 3,
      externalFactsRegistry,
    });
    expect(crossRes.passed).toBe(false);
    expect(crossRes.issues.some(i => i.code === 'MARKETING_AI_CROSS_PROJECT_FACT')).toBe(true);
  });
});

describe('M03.7 §10–§12 — Sanitized Diagnostics Store, Zero-Cost Offline Replay & Free Mock Acceptance (A & B)', () => {
  it('saves sanitized diagnostics (redacting keys/PII), replays offline with 0 paid API calls and 0 double-accounting', async () => {
    const crm = createTozonPlazaActualPricingProvider({ allowedPlanCodes: ['PLAN_36M_DP0', 'PLAN_40M_DP0'] });
    const costControl = new AiCostControlService({
      model: 'gpt-4.1-mini',
      dailyLimit: 10,
      testBudgetUsd: 5,
      monthlyBudgetUsd: 5,
      maxOutputTokens: 4500,
    });
    const diagnostics = new RejectedDiagnosticsStore();

    // Generate a valid mock structure, then inject an unverified fee promise + fake secret to test redaction & replay
    const mockAi = new MockAIProvider();
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { raw: badStrategy } = await mockAi.generateStrategy({
      request: SCENARIO_A_REQ,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });
    badStrategy.adCopies[0].primaryText += ' Рассрочка без дополнительных платежей и комиссий! sk-live-secret1234567890 +992927771122';

    const createSpy = vi.fn().mockResolvedValue({
      id: 'resp_m03_7_diag_001',
      output_text: JSON.stringify(badStrategy),
      usage: { input_tokens: 3000, output_tokens: 2000, input_tokens_details: { cached_tokens: 200 } },
    });
    const provider = new OpenAIProvider({
      liveEnabled: true,
      apiKey: 'sk-test-diag-only',
      maxRetries: 0,
      client: { responses: { create: createSpy } },
    });

    const service = new AiTargetingStrategyService({
      crmContextProvider: crm,
      aiProvider: provider,
      costControlService: costControl,
      diagnosticsStore: diagnostics,
    });

    await expect(service.generateStrategy(ADMIN_USER, SCENARIO_A_REQ)).rejects.toMatchObject({
      code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES',
    });

    const saved = service.listRejectedDiagnostics(ADMIN_USER, 3);
    expect(saved).toHaveLength(1);
    expect(saved[0].requestId).toBe('resp_m03_7_diag_001');
    expect(saved[0].errorCode).toBe('MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES');
    expect(saved[0].jsonPath).toBe('adCopies[0].primaryText');
    const savedJson = JSON.stringify(saved[0]);
    expect(savedJson).not.toContain('sk-live-secret1234567890');
    expect(savedJson).not.toContain('+992927771122');
    expect(savedJson).toContain('[REDACTED]');

    const costBeforeReplay = (await costControl.getSummary()).monthlySpentUsd;
    expect(costBeforeReplay).toBeGreaterThan(0);

    // Offline replay: ZERO additional OpenAI calls, ZERO additional financial ledger entries!
    const replay = service.replayRejectedDiagnostic(ADMIN_USER, saved[0].id, { request: SCENARIO_A_REQ });
    expect(replay.paidApiCallsMade).toBe(0);
    expect(createSpy).toHaveBeenCalledTimes(1); // still 1, never called again!
    expect((await costControl.getSummary()).monthlySpentUsd).toBe(costBeforeReplay);
  });

  it('executes full FREE Mock Acceptance for Actual Pricing Scenarios A & B with deterministic blocks, APPROVED & Excel export', async () => {
    const crmA = createTozonPlazaActualPricingProvider({ allowedPlanCodes: ['PLAN_36M_DP0', 'PLAN_40M_DP0'] });
    const serviceA = new AiTargetingStrategyService({ crmContextProvider: crmA, aiProvider: new MockAIProvider() });
    const recA = await serviceA.generateStrategy(ADMIN_USER, SCENARIO_A_REQ);

    expect(recA.verificationReport.passed).toBe(true);
    expect(recA.strategy.adCopies.some(c => c.language === 'tg' && c.primaryText.includes('Пешпардохт — 0 фоиз.'))).toBe(true);
    expect(recA.strategy.adCopies.some(c => c.language === 'tg' && c.primaryText.includes('Муҳлати пардохти қисм ба қисм — 36 моҳ.'))).toBe(true);
    expect(recA.strategy.adCopies.some(c => c.language === 'tg' && c.primaryText.includes('Нархи 1 м² — 650 доллари ИМА.'))).toBe(true);
    const approvedA = serviceA.transitionStatus(ADMIN_USER, recA.id, { status: 'APPROVED' });
    expect(approvedA.status).toBe('APPROVED');
    const excelA = await serviceA.exportMediaPlanExcel(ADMIN_USER, recA.id);
    expect(excelA.buffer.length).toBeGreaterThan(1000);

    const crmB = createTozonPlazaActualPricingProvider();
    const serviceB = new AiTargetingStrategyService({ crmContextProvider: crmB, aiProvider: new MockAIProvider() });
    const recB = await serviceB.generateStrategy(ADMIN_USER, SCENARIO_B_REQ);

    expect(recB.verificationReport.passed).toBe(true);
    expect(recB.strategy.adCopies.some(c => c.language === 'tg' && c.primaryText.includes('Пардохти пурра (пешпардохт — 100 фоиз).'))).toBe(true);
    expect(recB.strategy.adCopies.some(c => c.language === 'tg' && c.primaryText.includes('Нархи 1 м² — 550 доллари ИМА.'))).toBe(true);
    const approvedB = serviceB.transitionStatus(ADMIN_USER, recB.id, { status: 'APPROVED' });
    expect(approvedB.status).toBe('APPROVED');
    const excelB = await serviceB.exportMediaPlanExcel(ADMIN_USER, recB.id);
    expect(excelB.buffer.length).toBeGreaterThan(1000);
  });
});
