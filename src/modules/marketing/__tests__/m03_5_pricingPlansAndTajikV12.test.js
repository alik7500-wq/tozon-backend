import { describe, expect, it } from 'vitest';
import {
  TOZON_PLAZA_PAYMENT_PLANS,
  calculatePaymentPlanSchedule,
} from '../aiTargeting/pricingPlans.calculator.js';
import {
  assertNoRawMinorFields,
  normalizeCommercialContextForAi,
} from '../aiTargeting/commercialDataNormalizer.js';
import {
  TAJIK_GLOSSARY_VERSION,
  auditStrategyCommercialTruth,
  getTajikGlossary,
} from '../aiTargeting/commercialTruth.verifier.js';
import { SandboxCrmContextProvider } from '../aiTargeting/crmContext.provider.js';
import { MockAIProvider } from '../aiTargeting/mockAiProvider.js';
import { SYSTEM_INSTRUCTIONS } from '../aiTargeting/openAiProvider.js';

const crm = new SandboxCrmContextProvider();
const mockAi = new MockAIProvider();

const SCENARIO_A_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'SLOW_MOVING',
  selectedUnitIds: [],
  offer: 'Квартиры в рассрочку по официальной таблице TOZON PLAZA',
  geography: 'Худжанд и окрестности',
  countries: ['TJ'],
  languages: ['ru', 'tg'],
  budgetType: 'DAILY',
  budgetAmountMinor: 2000,
  durationDays: 3,
  placements: ['INSTAGRAM_FEED', 'INSTAGRAM_REELS', 'INSTAGRAM_STORIES', 'FACEBOOK_FEED'],
  managerWishes: '',
};

const SCENARIO_B_REQ = {
  ...SCENARIO_A_REQ,
  unitSelectionMode: 'AVAILABLE',
  durationDays: 14,
};

describe('M03.5 Addendum — All 11 TOZON PLAZA Payment Plans (Exact Integer Math)', () => {
  const EXPECTED_11_PLANS = [
    // 36 months
    { planCode: 'PLAN_36M_DP0', months: 36, dpPct: 0, pricePerM2Usd: 650, type: 'INSTALLMENT' },
    { planCode: 'PLAN_36M_DP5', months: 36, dpPct: 5, pricePerM2Usd: 630, type: 'INSTALLMENT' },
    { planCode: 'PLAN_36M_DP15', months: 36, dpPct: 15, pricePerM2Usd: 599, type: 'INSTALLMENT' },
    { planCode: 'PLAN_36M_DP30', months: 36, dpPct: 30, pricePerM2Usd: 589, type: 'INSTALLMENT' },
    { planCode: 'PLAN_36M_DP50', months: 36, dpPct: 50, pricePerM2Usd: 579, type: 'INSTALLMENT' },
    // 40 months
    { planCode: 'PLAN_40M_DP0', months: 40, dpPct: 0, pricePerM2Usd: 700, type: 'INSTALLMENT' },
    { planCode: 'PLAN_40M_DP5', months: 40, dpPct: 5, pricePerM2Usd: 680, type: 'INSTALLMENT' },
    { planCode: 'PLAN_40M_DP15', months: 40, dpPct: 15, pricePerM2Usd: 620, type: 'INSTALLMENT' },
    { planCode: 'PLAN_40M_DP30', months: 40, dpPct: 30, pricePerM2Usd: 609, type: 'INSTALLMENT' },
    { planCode: 'PLAN_40M_DP50', months: 40, dpPct: 50, pricePerM2Usd: 589, type: 'INSTALLMENT' },
    // 100% Full payment
    { planCode: 'PLAN_FULL_DP100', months: 0, dpPct: 100, pricePerM2Usd: 550, type: 'FULL_PAYMENT' },
  ];

  it('defines all 11 owner-approved payment plans with exact integer prices', () => {
    expect(TOZON_PLAZA_PAYMENT_PLANS).toHaveLength(11);
    for (const exp of EXPECTED_11_PLANS) {
      const found = TOZON_PLAZA_PAYMENT_PLANS.find(p => p.planCode === exp.planCode);
      expect(found).toBeDefined();
      expect(found.installmentMonths).toBe(exp.months);
      expect(found.downPaymentPct).toBe(exp.dpPct);
      expect(found.pricePerM2Minor).toBe(exp.pricePerM2Usd * 100);
      expect(found.paymentType).toBe(exp.type);
    }
  });

  it.each(EXPECTED_11_PLANS)(
    'calculates exact total, down payment, remaining balance & monthly schedule for $planCode ($pricePerM2Usd USD/m², DP $dpPct%, $months m) on 64.20 m² apartment',
    ({ planCode, months, dpPct, pricePerM2Usd, type }) => {
      const plan = TOZON_PLAZA_PAYMENT_PLANS.find(p => p.planCode === planCode);
      const calc = calculatePaymentPlanSchedule({ areaM2x100: 6420, plan, currency: 'USD' });

      const expectedTotalMinor = Math.round((6420 * pricePerM2Usd * 100) / 100);
      expect(calc.totalPriceMinor).toBe(expectedTotalMinor);
      expect(calc.downPaymentMinor + calc.remainingBalanceMinor).toBe(calc.totalPriceMinor);

      if (type === 'FULL_PAYMENT') {
        expect(calc.downPaymentMinor).toBe(calc.totalPriceMinor);
        expect(calc.remainingBalanceMinor).toBe(0);
        expect(calc.monthlyPaymentMinor).toBe(0);
        expect(calc.formatted.monthlyPayment).toBeNull();
      } else {
        const expectedDpMinor = Math.round((expectedTotalMinor * dpPct) / 100);
        expect(calc.downPaymentMinor).toBe(expectedDpMinor);
        // Exact sum invariant: (months - 1) * baseMonthly + lastMonth === remainingBalanceMinor
        const sumOfInstallments = calc.monthlyPaymentMinor * (months - 1) + calc.lastMonthPaymentMinor;
        expect(sumOfInstallments).toBe(calc.remainingBalanceMinor);
        expect(calc.formatted.monthlyPayment).toMatch(/^\d+\.\d{2} USD$/);
      }
    },
  );

  it('normalizes all 11 payment plans for AI with ZERO *_minor fields and keeps SYSTEM_INSTRUCTIONS free of hardcoded prices', () => {
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { normalized } = normalizeCommercialContextForAi(ctx, SCENARIO_B_REQ);
    expect(normalized.paymentPlans).toHaveLength(11);
    expect(() => assertNoRawMinorFields(normalized)).not.toThrow();

    // Requirement #3: NEVER hardcode TOZON PLAZA prices in SYSTEM_INSTRUCTIONS
    for (const forbiddenHardcodedPrice of ['550 USD', '579 USD', '589 USD', '599 USD', '609 USD', '620 USD', '630 USD', '650 USD', '680 USD', '700 USD']) {
      expect(SYSTEM_INSTRUCTIONS).not.toContain(forbiddenHardcodedPrice);
    }
  });
});

describe('M03.5 Addendum — Anti-Mixing, Anti-550-as-Installment & Tajik Standard v1.2.0', () => {
  it('blocks advertising 550 USD/m² (100% full payment) as an installment price', async () => {
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'SLOW_MOVING' });
    const { raw: strategy } = await mockAi.generateStrategy({
      request: SCENARIO_A_REQ,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });
    strategy.adCopies[0].headline = 'Квартиры в рассрочку на 36 мес. от 550 USD/м²!';

    const report = auditStrategyCommercialTruth(strategy, { request: SCENARIO_A_REQ, commercialContext: ctx });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_FULL_PAYMENT_AS_INSTALLMENT')).toBe(true);
  });

  it('blocks mixing terms from different payment plans (e.g. ПВ 0% + 36 мес. at 589 USD/м²)', async () => {
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { raw: strategy } = await mockAi.generateStrategy({
      request: SCENARIO_B_REQ,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });
    strategy.adCopies[0].primaryText = 'Рассрочка на 36 мес. с ПВ 0% по цене 589 USD/м²!';

    const report = auditStrategyCommercialTruth(strategy, { request: SCENARIO_B_REQ, commercialContext: ctx });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_MIXED_PAYMENT_PLANS')).toBe(true);
  });

  it('enforces Tajik standard v1.2.0: allows "пардохти қисм ба қисм", blocks deprecated "пардохти қисмӣ" and "пардохти қисм-қисм"', async () => {
    const glossary = getTajikGlossary();
    expect(glossary.glossaryVersion).toBe('1.2.0');
    expect(TAJIK_GLOSSARY_VERSION).toBe('1.2.0');

    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'SLOW_MOVING' });
    const { raw: cleanStrategy } = await mockAi.generateStrategy({
      request: SCENARIO_A_REQ,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });
    expect(cleanStrategy.adCopies.find(c => c.language === 'tg').headline).toContain('пардохти қисм ба қисм');
    expect(auditStrategyCommercialTruth(cleanStrategy, { request: SCENARIO_A_REQ, commercialContext: ctx }).passed).toBe(true);

    for (const deprecated of ['бо пардохти қисмӣ то 36 моҳ', 'бо пардохти қисм-қисм то 36 моҳ']) {
      const bad = structuredClone(cleanStrategy);
      bad.adCopies.find(c => c.language === 'tg').primaryText += ` ${deprecated}`;
      const r = auditStrategyCommercialTruth(bad, { request: SCENARIO_A_REQ, commercialContext: ctx });
      expect(r.passed).toBe(false);
      expect(r.blockingIssues.some(i => i.code === 'MARKETING_AI_TAJIK_DISTORTION')).toBe(true);
    }
  });

  it('also blocks "4000 рублей" currency mismatch (MKT-TD-02 fix)', async () => {
    const ctx = crm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'SLOW_MOVING' });
    const { raw: strategy } = await mockAi.generateStrategy({
      request: SCENARIO_A_REQ,
      commercialContext: ctx,
      policyReport: { housingCategoryRequired: false },
    });
    strategy.optimizationPlan[0].triggerCondition = 'Если CPL выше 4000 рублей, обновить креативы';
    const r = auditStrategyCommercialTruth(strategy, { request: SCENARIO_A_REQ, commercialContext: ctx });
    expect(r.passed).toBe(false);
    expect(r.blockingIssues.some(i => i.code === 'MARKETING_AI_CURRENCY_MISMATCH')).toBe(true);
  });
});
