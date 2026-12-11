import { describe, expect, it } from 'vitest';
import {
  STATEMENT_INTENTS,
  VALIDATOR_VERSION,
  auditStrategyCommercialTruth,
  classifyStatementIntent,
} from '../aiTargeting/commercialTruth.verifier.js';
import { createTozonPlazaActualPricingProvider } from '../aiTargeting/crmContext.provider.js';
import { MockAIProvider } from '../aiTargeting/mockAiProvider.js';
import { assertNoRawMinorFields, normalizeCommercialContextForAi } from '../aiTargeting/commercialDataNormalizer.js';
import { SYSTEM_INSTRUCTIONS } from '../aiTargeting/openAiProvider.js';

const mockAi = new MockAIProvider();

const ACTUAL_SCENARIO_A_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Покупка квартиры с ПВ 0%: 36 месяцев — 650 USD/м², 40 месяцев — 700 USD/м²',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 3,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: 'Фокус на покупке без первоначального взноса (ПВ 0%)',
};

const ACTUAL_SCENARIO_B_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
  selectedUnitIds: [],
  offer: 'Гибкий выбор условий покупки: рассрочка на 36 и 40 месяцев или полная оплата 100% по 550 USD/м²',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 14,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: 'Показать варианты с низким ПВ, 36/40 месяцев и отдельное предложение 100% оплаты 550 USD/м²',
};

describe('M03.6 §5 — Structured Statement Intent Classification (MKT-TD-01 Resolved)', () => {
  it('classifies buyer objections, questions, concerns, manager guidance, and commercial claims accurately in RU & TG', () => {
    expect(classifyStatementIntent('Скрытые платежи', 'BUYER_OBJECTION')).toBe(STATEMENT_INTENTS.BUYER_OBJECTION);
    expect(classifyStatementIntent('Пардохтҳои пинҳонӣ', 'BUYER_OBJECTION')).toBe(STATEMENT_INTENTS.BUYER_OBJECTION);
    expect(classifyStatementIntent('Есть ли скрытые комиссии?', 'AD_COPY')).toBe(STATEMENT_INTENTS.BUYER_QUESTION);
    expect(classifyStatementIntent('Оё пардохтҳои пинҳонӣ ҳастанд?', 'AD_COPY')).toBe(STATEMENT_INTENTS.BUYER_QUESTION);
    expect(classifyStatementIntent('Опасение скрытых платежей', 'AD_COPY')).toBe(STATEMENT_INTENTS.BUYER_CONCERN);
    expect(classifyStatementIntent('Уточнить отсутствие скрытых платежей по договору', 'MANAGER_GUIDANCE')).toBe(STATEMENT_INTENTS.MANAGER_GUIDANCE);

    // Affirmative commercial claims are ALWAYS COMMERCIAL_CLAIM even inside buyerPersonas.objections!
    expect(classifyStatementIntent('Рассрочка без дополнительных платежей', 'BUYER_OBJECTION')).toBe(STATEMENT_INTENTS.COMMERCIAL_CLAIM);
    expect(classifyStatementIntent('Обязательная комиссия 5% при оформлении', 'BUYER_OBJECTION')).toBe(STATEMENT_INTENTS.COMMERCIAL_CLAIM);
    expect(classifyStatementIntent('Пардохти қисм ба қисм бидуни пардохтҳои изофӣ', 'BUYER_OBJECTION')).toBe(STATEMENT_INTENTS.COMMERCIAL_CLAIM);
  });

  it('reproduces M03.4/M03.5 Scenario B short buyer objections locally (0 paid API calls) and passes neutral objections while blocking affirmative claims', async () => {
    const crm = createTozonPlazaActualPricingProvider();
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const mockReqB = {
      ...ACTUAL_SCENARIO_B_REQ,
      offer: 'Гибкий выбор условий покупки по официальной таблице TOZON PLAZA',
    };
    const { raw: strategy } = await mockAi.generateStrategy({
      request: mockReqB,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });

    // Exact reproduction of short 2-word buyer objections that triggered MKT-TD-01 in M03.4/M03.5
    strategy.buyerPersonas[0].objections = [
      'Скрытые платежи',
      'Скрытые комиссии',
      'Пардохтҳои пинҳонӣ',
    ];
    const cleanReport = auditStrategyCommercialTruth(strategy, { request: mockReqB, commercialContext: ctx });
    expect(cleanReport.validatorVersion).toBe('2.3.0');
    expect(VALIDATOR_VERSION).toBe('2.3.0');
    expect(cleanReport.passed).toBe(true);

    // Affirmative claim placed inside buyerPersonas.objections MUST still be blocked!
    const badStrategy = structuredClone(strategy);
    badStrategy.buyerPersonas[0].objections.push('Рассрочка без дополнительных платежей и комиссий');
    const badReport = auditStrategyCommercialTruth(badStrategy, { request: ACTUAL_SCENARIO_B_REQ, commercialContext: ctx });
    expect(badReport.passed).toBe(false);
    expect(badReport.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES')).toBe(true);
    expect(badReport.blockingIssues[0].matchedSnippet).toContain('дополнительных платежей');
  });
});

describe('M03.6 §3 & §6 — Actual TOZON PLAZA Pricing Provider (Zero 24m / Zero Synthetic $2500-$3500 Discounts)', () => {
  it('provides actual 0% DP plans for Scenario A and all 11 plans for Scenario B with zero legacy 24m or synthetic discounts', () => {
    const crmA = createTozonPlazaActualPricingProvider({ allowedPlanCodes: ['PLAN_36M_DP0', 'PLAN_40M_DP0'] });
    const ctxA = crmA.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    expect(ctxA.source).toBe('CRM_TOZON_PLAZA_ACTUAL_PRICING');
    expect(ctxA.paymentPlans).toHaveLength(2);
    expect(ctxA.verifiedDiscounts).toHaveLength(0);
    expect(ctxA.installmentTerms.downPaymentMinPct).toBe(0);
    expect(ctxA.installmentTerms.maxMonths).toBe(40);
    expect(ctxA.installmentTerms.markupPct).toBeNull();

    const { normalized: normA } = normalizeCommercialContextForAi(ctxA, ACTUAL_SCENARIO_A_REQ);
    expect(() => assertNoRawMinorFields(normA)).not.toThrow();
    expect(normA.paymentPlans.map(p => p.pricePerM2Formatted)).toEqual(['650.00 USD/м²', '700.00 USD/м²']);

    const crmB = createTozonPlazaActualPricingProvider();
    const ctxB = crmB.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    expect(ctxB.paymentPlans).toHaveLength(11);
    expect(ctxB.verifiedDiscounts).toHaveLength(0);
    expect(SYSTEM_INSTRUCTIONS).not.toContain('650 USD');
    expect(SYSTEM_INSTRUCTIONS).not.toContain('550 USD');
  });

  it('allows valid 100% full-payment 550 USD/м² offer alongside 36/40m installment, while blocking 550 USD/м² as installment', async () => {
    const crmB = createTozonPlazaActualPricingProvider();
    const ctxB = crmB.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { raw: strategy } = await mockAi.generateStrategy({
      request: ACTUAL_SCENARIO_B_REQ,
      commercialContext: ctxB,
      policyReport: { housingCategoryRequired: false },
    });

    // Valid separate full-payment mention (explicitly 100% full payment) -> PASS
    strategy.adCopies[0].primaryText = 'Полная оплата 100% — 550 USD/м². Также доступна рассрочка на 36 и 40 месяцев.';
    strategy.adCopies.find(c => c.language === 'tg').primaryText = 'Пардохти пурра 100 фоиз — 550 доллари ИМА/м². Инчунин пардохти қисм ба қисм ба муҳлати 36 ва 40 моҳ мавҷуд аст.';
    // Align months in RU & TG copies for bilingual parity check
    strategy.adCopies[0].headline = 'TOZON PLAZA — рассрочка 36 и 40 мес.';
    strategy.adCopies.find(c => c.language === 'tg').headline = 'TOZON PLAZA — пардохти қисм ба қисм 36 ва 40 моҳ';
    strategy.videoScripts[0].offerCallout = 'Рассрочка 36 и 40 мес., ПВ от 0%, полная оплата 100% — 550 USD/м².';
    strategy.videoScripts.find(v => v.language === 'tg').offerCallout = 'Пардохти қисм ба қисм 36 ва 40 моҳ, пешпардохт аз 0 фоиз, пардохти пурра 100 фоиз — 550 доллари ИМА/м².';
    strategy.adCopies[1].primaryText = 'Условия рассрочки на 36 и 40 месяцев от застройщика TOZON.';
    strategy.adCopies.filter(c => c.language === 'tg')[1].primaryText = 'Шартҳои пардохти қисм ба қисм ба 36 ва 40 моҳ аз ширкати сохтмонии TOZON.';

    const validReport = auditStrategyCommercialTruth(strategy, { request: ACTUAL_SCENARIO_B_REQ, commercialContext: ctxB });
    expect(validReport.passed).toBe(true);

    // Invalid: advertising 550 USD/м² as installment -> BLOCKED
    const invalid = structuredClone(strategy);
    invalid.adCopies[0].headline = 'Рассрочка на 36 мес. от 550 USD/м²!';
    const invalidReport = auditStrategyCommercialTruth(invalid, { request: ACTUAL_SCENARIO_B_REQ, commercialContext: ctxB });
    expect(invalidReport.passed).toBe(false);
    expect(invalidReport.blockingIssues.some(i => i.code === 'MARKETING_AI_FULL_PAYMENT_AS_INSTALLMENT')).toBe(true);
  });

  it('parses all 6 §3 apartment/area/price-per-m2/total patterns separately without merging while still blocking real 100x distortions', async () => {
    const crmA = createTozonPlazaActualPricingProvider({ allowedPlanCodes: ['PLAN_36M_DP0', 'PLAN_40M_DP0'] });
    const ctxA = crmA.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const mockReqA = { ...ACTUAL_SCENARIO_A_REQ, offer: 'Покупка квартиры с ПВ 0% по официальной таблице TOZON PLAZA' };
    const { raw: strategy } = await mockAi.generateStrategy({
      request: mockReqA,
      commercialContext: ctxA,
      policyReport: { housingCategoryRequired: false },
    });

    strategy.productAnalysis.verifiedFacts.push(
      'А-501 40625.00 USD',
      'А-501 — 40 625 USD',
      'А-501: 40 625 доллари ИМА',
      'Б-704 34375.00 USD',
      '62,50 м² × 650 USD/м² = 40 625 USD',
      '62,50 м² × 550 USD/м² = 34 375 USD',
    );
    const report = auditStrategyCommercialTruth(strategy, { request: mockReqA, commercialContext: ctxA });
    expect(report.passed).toBe(true);

    // Real distorted monetary values MUST still be blocked!
    const distorted = structuredClone(strategy);
    distorted.productAnalysis.verifiedFacts.push('Квартира А-501 стоит 350 000 USD');
    const badReport = auditStrategyCommercialTruth(distorted, { request: mockReqA, commercialContext: ctxA });
    expect(badReport.passed).toBe(false);
    expect(badReport.blockingIssues.some(i => i.code === 'MARKETING_AI_AMOUNT_DISTORTION')).toBe(true);
  });
});
