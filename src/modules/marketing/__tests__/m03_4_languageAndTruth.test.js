import { describe, expect, it } from 'vitest';
import {
  TAJIK_GLOSSARY_VERSION,
  VALIDATOR_VERSION,
  auditStrategyCommercialTruth,
  getTajikGlossary,
} from '../aiTargeting/commercialTruth.verifier.js';
import { SandboxCrmContextProvider } from '../aiTargeting/crmContext.provider.js';
import { MockAIProvider, PROMPT_VERSION } from '../aiTargeting/mockAiProvider.js';
import { SYSTEM_INSTRUCTIONS } from '../aiTargeting/openAiProvider.js';

const crm = new SandboxCrmContextProvider();
const mockAi = new MockAIProvider();

const BASE_REQ = {
  projectId: 3,
  objective: 'OUTCOME_LEADS',
  unitSelectionMode: 'AVAILABLE',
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
    unitSelectionMode: 'AVAILABLE',
  });
  const res = await mockAi.generateStrategy({
    request: BASE_REQ,
    commercialContext,
    policyReport: { housingCategoryRequired: false },
  });
  return { strategy: res.raw, commercialContext };
}

describe('M03.4 §3 — Tajik Language Standard v1.1.0 & Prompt v1.2.0', () => {
  it('loads glossary v1.1.0 with all 20 preferred owner terms, reference fixtures, and prompt v1.2.0', () => {
    const glossary = getTajikGlossary();
    expect(glossary.glossaryVersion).toBe('1.2.0');
    expect(TAJIK_GLOSSARY_VERSION).toBe('1.2.0');
    expect(PROMPT_VERSION).toBe('tozon-targeting-v1.3.0');
    expect(VALIDATOR_VERSION).toBe('2.4.0');
    expect(glossary.terms).toHaveLength(20);
    expect(glossary.referenceFixtures.length).toBeGreaterThanOrEqual(3);

    const tgTerms = glossary.terms.map(t => t.tg);
    for (const required of [
      'Хона',
      'Маҷмааи истиқоматӣ',
      'Пардохти қисм ба қисм',
      'Пешпардохт',
      'Муҳлати пардохти қисм ба қисм',
      'Нархи хона',
      'Масоҳати хона',
      'Тарҳи хона',
      'Хонаи 2-ҳуҷрагӣ',
      'Хонаи 3-ҳуҷрагӣ',
      'Тахфиф',
      'Хонаҳои дастрас',
      'Шартномаи хариду фурӯш',
      'Сайри маҷозӣ',
      'Дархост фиристед',
      'Маълумоти бештар',
      'Барои машварат муроҷиат намоед',
      'Шуъбаи фурӯш',
      'Хуҷанд',
      'Ширкати сохтмонӣ',
    ]) {
      expect(tgTerms).toContain(required);
    }

    expect(SYSTEM_INSTRUCTIONS).toContain('tozon-targeting-v1.3.0');
    expect(SYSTEM_INSTRUCTIONS).toContain('Пардохти қисм ба қисм');
    expect(SYSTEM_INSTRUCTIONS).toContain('Пешпардохт');
    expect(SYSTEM_INSTRUCTIONS).toContain('Сайри маҷозӣ');
  });

  it('blocks M03.3 Tajik slips: бидуни танзим, Худҷанд, бидуни наценка, ЖК TOZON PLAZA in TG', async () => {
    const slips = [
      'бо пардохти қисмӣ бидуни танзим',
      'дар шаҳри Худҷанд',
      'то 24 моҳ бидуни наценка',
      'дар ЖК TOZON PLAZA',
    ];
    for (const slip of slips) {
      const { strategy, commercialContext } = await makeStrategy();
      const tgCopy = strategy.adCopies.find(c => c.language === 'tg');
      tgCopy.primaryText += ` ${slip}`;
      const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext });
      expect(report.passed).toBe(false);
      expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_TAJIK_DISTORTION')).toBe(true);
    }
  });
});

describe('M03.4 §4 — Strengthened CommercialTruthVerifier v2.1.0', () => {
  it('blocks unverified family discount (семейная скидка / тахфифи оилавӣ) when absent in CRM', async () => {
    const ctxUnit301 = crm.resolveCommercialContext({ projectId: 3, selectedUnitIds: [301] }); // has 30% PV discount, NOT family
    const { strategy } = await makeStrategy(ctxUnit301);
    strategy.adCopies[0].headline = 'Семейная скидка на квартиры TOZON PLAZA';

    const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext: ctxUnit301 });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_FAMILY_DISCOUNT')).toBe(true);
  });

  it('blocks unverified down-payment discount when absent in CRM', async () => {
    const ctxUnit303 = crm.resolveCommercialContext({ projectId: 3, selectedUnitIds: [303] }); // has family discount, NOT down-payment
    const { strategy } = await makeStrategy(ctxUnit303);
    strategy.adCopies[0].primaryText += ' Скидка при первоначальном взносе!';

    const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext: ctxUnit303 });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_DOWNPAYMENT_DISCOUNT')).toBe(true);
  });

  it('blocks unverified "без дополнительных платежей", "лучшая цена", "гарантированная выгода", scarcity & urgency', async () => {
    const cases = [
      { text: 'Без дополнительных платежей при оформлении.', code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES' },
      { text: 'Лучшая цена в Худжанде!', code: 'MARKETING_AI_UNVERIFIED_SUPERLATIVE' },
      { text: 'Гарантированная выгода при покупке.', code: 'MARKETING_AI_TRUTH_VIOLATION' },
      { text: 'Ограниченное количество квартир в продаже!', code: 'MARKETING_AI_UNCONFIRMED_SCARCITY' },
      { text: 'Срочное окончание акции — только до конца месяца!', code: 'MARKETING_AI_UNCONFIRMED_URGENCY' },
    ];

    for (const c of cases) {
      const { strategy, commercialContext } = await makeStrategy();
      strategy.leadForm.introBody += ` ${c.text}`;
      const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext });
      expect(report.passed).toBe(false);
      expect(report.blockingIssues.some(i => i.code === c.code)).toBe(true);
    }
  });

  it('blocks unverified "без наценки" when markupPct is not verified as 0', async () => {
    const noZeroMarkupCrm = new SandboxCrmContextProvider({
      3: {
        ...crm.getProjectCatalog(3).project,
        installmentTerms: { downPaymentMinPct: 30, maxMonths: 24, markupPct: 5, verified: true },
        availableAssets: crm.getProjectCatalog(3).availableAssets,
        units: crm.getProjectCatalog(3).units,
      },
    });
    const ctx = noZeroMarkupCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { strategy } = await makeStrategy(ctx);
    strategy.videoScripts[0].offerCallout += ' Рассрочка без наценки!';

    const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext: ctx });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_ZERO_MARKUP')).toBe(true);
  });

  it('blocks virtual tour claims when CRM project has NO TOUR_360 asset', async () => {
    const noTourCrm = new SandboxCrmContextProvider({
      3: {
        ...crm.getProjectCatalog(3).project,
        installmentTerms: crm.getProjectCatalog(3).installmentTerms,
        availableAssets: [{ id: 'asset_facade_1', type: 'PHOTO', label: 'Фасад' }],
        units: crm.getProjectCatalog(3).units,
      },
    });
    const ctx = noTourCrm.resolveCommercialContext({ projectId: 3, unitSelectionMode: 'AVAILABLE' });
    const { strategy } = await makeStrategy(ctx);
    strategy.adCopies[0].headline = 'Виртуальный тур 360° по квартирам TOZON PLAZA';

    const report = auditStrategyCommercialTruth(strategy, { request: BASE_REQ, commercialContext: ctx });
    expect(report.passed).toBe(false);
    expect(report.blockingIssues.some(i => i.code === 'MARKETING_AI_UNCONFIRMED_VIRTUAL_TOUR')).toBe(true);
  });
});
