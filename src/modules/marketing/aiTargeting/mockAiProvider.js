import { AIProvider } from './aiProvider.interface.js';
import { MarketingApiError } from '../errors/marketingErrors.js';
import { MarketingStrategyOutputSchema } from './strategy.schema.js';

export const PROMPT_VERSION = 'tozon-targeting-v1.0.0';

function fmtUsd(minor) {
  if (minor === null || minor === undefined) return 'по запросу';
  return `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
}

function buildScenario(label, totalBudgetMinor, cpmMinor, ctrPct, leadCrPct, assumptions) {
  const estimatedImpressions = Math.max(0, Math.round((totalBudgetMinor * 1000) / cpmMinor));
  const estimatedLinkClicks = Math.max(0, Math.round((estimatedImpressions * ctrPct) / 100));
  const estimatedLeads = Math.max(0, Math.round((estimatedLinkClicks * leadCrPct) / 100));
  const estimatedCpcMinor = estimatedLinkClicks > 0 ? Math.round(totalBudgetMinor / estimatedLinkClicks) : null;
  const estimatedCplMinor = estimatedLeads > 0 ? Math.round(totalBudgetMinor / estimatedLeads) : null;
  return {
    label,
    isHypothesis: true,
    estimatedImpressions,
    estimatedLinkClicks,
    estimatedLeads,
    estimatedCplMinor,
    estimatedCpcMinor,
    assumptions,
  };
}

/**
 * Deterministic MockAIProvider for M03 Sandbox & automated tests.
 * - Strictly grounded in verified CRM commercialContext (never invents prices/discounts).
 * - Always flags isMock: true and never pretends to be live OpenAI.
 * - Supports failure injection (TIMEOUT, MALFORMED_JSON, PROVIDER_ERROR) for resilience testing.
 */
export class MockAIProvider extends AIProvider {
  constructor(options = {}) {
    super();
    this.simulateFailure = options.simulateFailure ?? null;
    this.timeoutMs = Number(options.timeoutMs ?? 10000);
    this.maxRetries = Number(options.maxRetries ?? 1);
  }

  getProviderId() {
    return 'MOCK_AI_PROVIDER';
  }

  isMock() {
    return true;
  }

  async generateStrategy({ request, commercialContext, policyReport, metaStatsSummary = null }) {
    if (this.simulateFailure === 'TIMEOUT') {
      throw new MarketingApiError('AI провайдер превысил тайм-аут генерации стратегии', {
        code: 'MARKETING_AI_TIMEOUT',
        statusCode: 504,
        retryable: true,
      });
    }
    if (this.simulateFailure === 'PROVIDER_ERROR') {
      throw new MarketingApiError('Временная ошибка AI провайдера', {
        code: 'MARKETING_AI_PROVIDER_ERROR',
        statusCode: 503,
        retryable: true,
      });
    }
    if (this.simulateFailure === 'MALFORMED_JSON') {
      // Return intentionally broken payload so service server-side JSON Schema validator catches it!
      return { raw: { broken: true }, usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 } };
    }

    const project = commercialContext.project;
    const summary = commercialContext.summary;
    const installment = commercialContext.installmentTerms;
    const currency = project.currency || 'USD';

    const dailyBudgetMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor
      : Math.max(100, Math.round(request.budgetAmountMinor / request.durationDays));
    const totalBudgetMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor * request.durationDays
      : request.budgetAmountMinor;

    // Exact integer budget split summing to 100% and totalBudgetMinor
    const shareTest = 40;
    const shareCore = 45;
    const shareRetarget = 15;
    const amtTest = Math.round((totalBudgetMinor * shareTest) / 100);
    const amtCore = Math.round((totalBudgetMinor * shareCore) / 100);
    const amtRetarget = totalBudgetMinor - amtTest - amtCore; // absorbs rounding remainder

    const dailyTest = Math.round((dailyBudgetMinor * shareTest) / 100);
    const dailyCore = Math.round((dailyBudgetMinor * shareCore) / 100);
    const dailyRetarget = dailyBudgetMinor - dailyTest - dailyCore;

    const minArea = summary.minAreaM2x100 ? (summary.minAreaM2x100 / 100).toFixed(1) : null;
    const maxArea = summary.maxAreaM2x100 ? (summary.maxAreaM2x100 / 100).toFixed(1) : null;
    const areaText = minArea && maxArea ? `${minArea}–${maxArea} м²` : 'по данным каталога CRM';
    const priceRangeText = summary.minPriceMinor
      ? `от ${fmtUsd(summary.minPriceMinor)} до ${fmtUsd(summary.maxPriceMinor)}`
      : 'уточняется по прайсу CRM';
    const roomsText = summary.roomOptions.length > 0 ? `${summary.roomOptions.join(', ')}-комнатные` : 'квартиры';
    const installmentText = installment?.verified
      ? `Рассрочка до ${installment.maxMonths} мес., первоначальный взнос от ${installment.downPaymentMinPct}%`
      : 'Условия рассрочки уточняются в отделе продаж';

    const verifiedFacts = [
      `Объект: ${project.name} (${project.city}), доступно по выборке: ${summary.unitsCount} кв. (${roomsText}, ${areaText})`,
      `Подтверждённый диапазон цен CRM: ${priceRangeText}`,
      installmentText,
    ];
    if (summary.hasVerifiedDiscounts) {
      verifiedFacts.push(`Подтверждённые скидки CRM: ${commercialContext.verifiedDiscounts.map(d => `${d.unitNumber}: -${fmtUsd(d.discountMinor)}`).join('; ')}`);
    } else {
      verifiedFacts.push('Подтверждённые скидки по выбранным квартирам в CRM отсутствуют (не заявлять скидки в креативах)');
    }
    if (metaStatsSummary && metaStatsSummary.spendMinor > 0) {
      verifiedFacts.push(`Историческая база Meta: расход ${fmtUsd(metaStatsSummary.spendMinor)}, лидов ${metaStatsSummary.platformLeads}`);
    } else {
      verifiedFacts.push('Историческая статистика Meta по аккаунту пуста — кампания запускается с тестовым сбором данных');
    }

    const creativeConcepts = [
      {
        id: 'concept_installment',
        title: 'Доступная рассрочка от застройщика',
        angle: `${installmentText} — покупка квартиры в ${project.name} без банковской бюрократии`,
        visualHook: 'Рендер фасада + крупный бейдж условий рассрочки и планировка',
        targetSegment: 'Семьи, улучшающие жилищные условия',
      },
      {
        id: 'concept_layout',
        title: 'Функциональные планировки и метраж',
        angle: `${roomsText} квартиры (${areaText}), подтверждённые 2D-планировки и 360° тур`,
        visualHook: 'Показ 2D-планировки с расстановкой мебели и ценой от застройщика',
        targetSegment: 'Покупатели, сравнивающие планировки новостроек',
      },
      {
        id: 'concept_location',
        title: 'Надёжность и локация в центре жизни',
        angle: `Проверенный застройщик ТОЗОН, прозрачный договор и понятный график платежей (${request.geography})`,
        visualHook: 'Динамичный видео-обзор объекта и инфраструктуры района',
        targetSegment: 'Инвесторы и покупатели для семьи',
      },
    ];

    const adCopies = [];
    if (request.languages.includes('ru')) {
      adCopies.push(
        {
          language: 'ru',
          conceptId: 'concept_installment',
          headline: `${project.name} — квартиры в рассрочку до ${installment?.maxMonths || 24} мес.`,
          primaryText: `Выбираете ${roomsText} квартиру в ${project.city}? В ${project.name} доступны планировки ${areaText} (${priceRangeText}). ${installmentText}. Оставьте заявку и получите актуальный прайс и подбор планировок от отдела продаж ТОЗОН.`,
          description: 'Прямой отдел продаж застройщика ТОЗОН',
          cta: 'Получить прайс',
        },
        {
          language: 'ru',
          conceptId: 'concept_layout',
          headline: `Планировки ${areaText} в ${project.name}`,
          primaryText: `Посмотрите реальные 2D-планировки и 360° тур квартир в ${project.name}. ${request.offer}. Запишитесь на просмотр или получите расчёт графика рассрочки за 5 минут.`,
          description: `${project.city} · Актуальное наличие`,
          cta: 'Подробнее',
        },
      );
    }
    if (request.languages.includes('tg')) {
      adCopies.push(
        {
          language: 'tg',
          conceptId: 'concept_installment',
          headline: `${project.name} — хонаҳо бо пардохти қисмӣ то ${installment?.maxMonths || 24} моҳ`,
          primaryText: `Хонаи замонавӣ дар шаҳри ${project.city} меҷӯед? Дар ${project.name} хонаҳои ${areaText} (${priceRangeText}) мавҷуданд. Пардохти аввал аз ${installment?.downPaymentMinPct || 30}%. Дархост гузоред ва нархномаи расмиро аз шӯъбаи фурӯши ТОЗОН гиред.`,
          description: 'Фурӯши мустақим аз ширкати сохтмонии ТОЗОН',
          cta: 'Гирифтани нархнома',
        },
        {
          language: 'tg',
          conceptId: 'concept_layout',
          headline: `Нақшаи хонаҳои ${areaText} дар ${project.name}`,
          primaryText: `Нақшаҳои воқеӣ ва тамошои 360° хонаҳои ${project.name}-ро бинед. Барои гирифтани маслиҳат ва ҷадвали пардохт дархост фиристед.`,
          description: `${project.city} · Маълумоти расмӣ`,
          cta: 'Муфассал',
        },
      );
    }

    const videoScripts = [];
    if (request.languages.includes('ru')) {
      videoScripts.push({
        language: 'ru',
        title: `Reels 25 сек — Разбор планировки ${project.name} (RU)`,
        durationSec: 25,
        hook: `0–3 сек: «Ищете квартиру в ${project.city} с понятной рассрочкой? Посмотрите эту планировку в ${project.name}!»`,
        body: `3–15 сек: Плавный пролёт по 360° туру и 2D-планировке (${areaText}). Акцент на светлых комнатах и качестве строительства ТОЗОН.`,
        offerCallout: `15–20 сек: Титр на экране — ${installmentText}, цены ${priceRangeText}.`,
        cta: '20–25 сек: «Нажмите "Получить прайс" — отправим свободные квартиры и расчёт в течение 15 минут».',
      });
    }
    if (request.languages.includes('tg')) {
      videoScripts.push({
        language: 'tg',
        title: `Reels 25 сония — Муаррифии хона дар ${project.name} (TG)`,
        durationSec: 25,
        hook: `0–3 сон: «Дар ${project.city} хонаи замонавӣ бо пардохти қисмӣ меҷӯед? ${project.name}-ро бинед!»`,
        body: `3–15 сон: Намоиши намуди бино, нақшаи хона (${areaText}) ва шароити қулай барои оила.`,
        offerCallout: `15–20 сон: Навишта дар экран — пардохти аввал аз ${installment?.downPaymentMinPct || 30}%, то ${installment?.maxMonths || 24} моҳ.`,
        cta: '20–25 сон: «Тугмаро пахш кунед ва нархномаи расмиро гиред».',
      });
    }

    const housingRequired = Boolean(policyReport?.housingCategoryRequired);
    const strategy = MarketingStrategyOutputSchema.parse({
      schemaVersion: '1.0',
      promptVersion: PROMPT_VERSION,
      isMock: true,
      aiProvider: this.getProviderId(),

      productAnalysis: {
        projectName: project.name,
        verifiedFacts,
        uniqueSellingPoints: [
          installmentText,
          `Проверенное наличие в CRM: ${summary.unitsCount} свободных квартир (${areaText})`,
          'Прямая продажа от застройщика ТОЗОН с официальным договором',
        ],
        commercialConstraints: [
          'Использовать только подтверждённые цены и условия из каталога TOZON CRM',
          'Запрещены неутверждённые скидки и финансовые гарантии доходности',
        ],
        noInventedTermsVerified: true,
      },

      buyerPersonas: [
        {
          name: 'Семьи, расширяющие жилплощадь',
          need: 'Комфортная 2–3 комнатная квартира с прозрачным графиком рассрочки',
          motivations: ['Надёжность застройщика', 'Удобная планировка', 'Понятный ежемесячный платёж'],
          objections: ['Сомнения в сроках сдачи', 'Неясность итоговой суммы с первоначальным взносом'],
        },
        {
          name: 'Покупатели первого жилья и локальные предприниматели',
          need: 'Ликвидная недвижимость в центре деловой активности города',
          motivations: ['Сохранение капитала в недвижимости', 'Условия рассрочки от застройщика'],
          objections: ['Нужно сравнить цену за м² с альтернативами в городе'],
        },
      ],

      recommendedGeography: {
        primaryLocation: request.geography,
        radiusKm: housingRequired ? 25 : 20,
        countries: request.countries,
        housingCategoryApplicable: housingRequired,
        notes: housingRequired
          ? 'Включена обязательная гео-зона ≥ 25 км согласно требованиям Special Ad Category HOUSING.'
          : `Локальный охват: ${request.geography} (радиус 20 км). При расширении на США/Канаду/ЕС активировать категорию HOUSING.`,
      },

      audienceSettings: {
        ageRange: housingRequired ? '18–65+ (фиксировано политикой HOUSING)' : '25–55 лет (рекомендация для локального показа)',
        gender: 'Все (без дискриминации)',
        interests: housingRequired
          ? ['Широкая аудитория (Advantage+ / без узких ограничений по политике HOUSING)']
          : ['Недвижимость и новостройки', 'Ипотека и покупка жилья', 'Дизайн интерьера и ремонт', 'Бизнес и инвестиции'],
        exclusions: ['Существующие покупатели (при наличии CRM-списка)'],
        complianceNote: 'Без дискриминационных критериев. Соблюдены требования Meta Housing Policy.',
      },

      campaignStructure: {
        campaignName: `${project.name} | ${request.objective} | ${request.geography} | ${request.languages.join('+').toUpperCase()}`,
        objective: request.objective,
        specialAdCategories: housingRequired ? ['HOUSING'] : [],
        adSets: [
          {
            name: 'AdSet 1 — Тест креативов (Широкая аудитория)',
            audienceFocus: `${request.geography}, широкая аудитория`,
            budgetSharePct: shareTest,
            placements: request.placements,
            ads: ['Концепт 1: Рассрочка (RU/TG)', 'Концепт 2: Планировки (RU/TG)'],
          },
          {
            name: 'AdSet 2 — Целевой интерес (Недвижимость и семьи)',
            audienceFocus: 'Интересы: покупка жилья, новостройки, ремонт',
            budgetSharePct: shareCore,
            placements: request.placements,
            ads: ['Концепт 1: Рассрочка', 'Концепт 3: Локация и надёжность'],
          },
          {
            name: 'AdSet 3 — Ретаргетинг (Взаимодействия IG/FB)',
            audienceFocus: 'Взаимодействовавшие с аккаунтом за 30 дней',
            budgetSharePct: shareRetarget,
            placements: ['INSTAGRAM_FEED', 'INSTAGRAM_STORIES'],
            ads: ['Концепт 2: Свободные планировки и приглашение в офис'],
          },
        ],
      },

      mediaPlan: {
        currency,
        budgetType: request.budgetType,
        dailyBudgetMinor,
        totalBudgetMinor,
        durationDays: request.durationDays,
        rows: [
          {
            phase: 'Фаза 1: Тест гипотез',
            adSetName: 'AdSet 1 — Тест креативов (Широкая аудитория)',
            days: request.durationDays,
            dailyBudgetMinor: dailyTest,
            totalBudgetMinor: amtTest,
            sharePct: shareTest,
            goal: 'Выявление лучшего креатива и языка (RU vs TG)',
          },
          {
            phase: 'Фаза 2: Основной поток заявок',
            adSetName: 'AdSet 2 — Целевой интерес (Недвижимость и семьи)',
            days: request.durationDays,
            dailyBudgetMinor: dailyCore,
            totalBudgetMinor: amtCore,
            sharePct: shareCore,
            goal: 'Стабильный сбор целевых заявок по плану CPL',
          },
          {
            phase: 'Фаза 3: Дожим и ретаргетинг',
            adSetName: 'AdSet 3 — Ретаргетинг (Взаимодействия IG/FB)',
            days: request.durationDays,
            dailyBudgetMinor: dailyRetarget,
            totalBudgetMinor: amtRetarget,
            sharePct: shareRetarget,
            goal: 'Возврат заинтересованных пользователей в заявку',
          },
        ],
      },

      budgetAllocation: [
        { bucket: 'Тест креативов и языков (RU/TG)', sharePct: shareTest, amountMinor: amtTest, rationale: 'Быстрое определение связки с минимальным CPL' },
        { bucket: 'Основной трафик на целевую аудиторию', sharePct: shareCore, amountMinor: amtCore, rationale: 'Основной объём заявок по ЖК' },
        { bucket: 'Ретаргетинг тёплой аудитории', sharePct: shareRetarget, amountMinor: amtRetarget, rationale: 'Снижение итогового CPL за счёт повторных касаний' },
      ],

      creativeConcepts,
      adCopies,
      videoScripts,

      visualRecommendations: [
        {
          format: 'Баннер ленты (1:1 / 4:5)',
          ratio: '1080×1350',
          guidance: 'Чистый фасад ЖК, минимум текста (<20% площади), крупный читаемый оффер рассрочки и логотип ТОЗОН.',
          crmAssetRef: commercialContext.availableAssets[0]?.label || null,
        },
        {
          format: 'Reels / Stories (9:16)',
          ratio: '1080×1920',
          guidance: 'Динамичная смена кадров каждые 2–3 секунды: фасад → 360° тур → 2D-планировка с метражом → призыв оставить заявку.',
          crmAssetRef: commercialContext.availableAssets[1]?.label || null,
        },
      ],

      leadForm: {
        formName: `${project.name} — Заявка на прайс и рассрочку (${request.languages.join('/').toUpperCase()})`,
        introTitle: `Получите прайс и планировки ${project.name}`,
        introBody: `${installmentText}. Оставьте контакты — менеджер отдела продаж свяжется с вами в течение 15 минут.`,
        fields: ['Имя (full_name)', 'Номер телефона (phone_number)'],
        qualifyingQuestions: [
          'Сколько комнат вас интересует? (1к / 2к / 3к)',
          'Какой формат оплаты рассматриваете? (Рассрочка / Полная оплата)',
        ],
        privacyPolicyRequired: true,
        thankYouHeadline: 'Спасибо! Ваша заявка принята отделом продаж ТОЗОН.',
        thankYouCta: 'Позвонить в офис продаж',
      },

      leadHandlingPlan: {
        slaFirstResponseMinutes: 15,
        steps: [
          'Связаться с клиентом по телефону/WhatsApp в течение 15 минут после заявки.',
          'Уточнить желаемую комнатность, бюджет и удобный формат оплаты (рассрочка/полная оплата).',
          'Отправить 2–3 подходящие планировки из TOZON CRM и назначить встречу в офисе продаж.',
          'Зафиксировать итог звонка и следующую задачу в карточке лида CRM.',
        ],
        crmStageMapping: 'NEW → CONTACTED → QUALIFIED → APARTMENT_SELECTION → RESERVED → SIGNED',
      },

      kpis: {
        isHypothesis: true,
        targetCtrPct: 1.5,
        targetCpcMinor: 25,
        targetCplMinor: 500,
        targetLeadToVisitPct: 20,
        notes: 'Целевые KPI являются расчётными гипотезами на период теста и подлежат корректировке после первых 72 часов открутки.',
      },

      forecastScenarios: {
        disclaimer: 'ВНИМАНИЕ: Все прогнозные сценарии являются расчётными гипотезами (MockAIProvider) и НЕ гарантируют фактических результатов рекламы.',
        pessimistic: buildScenario('Пессимистичный (гипотеза)', totalBudgetMinor, 550, 1.0, 5.0, 'CPM $5.50, Link CTR 1.0%, CR формы 5.0%'),
        base: buildScenario('Базовый (гипотеза)', totalBudgetMinor, 400, 1.5, 8.0, 'CPM $4.00, Link CTR 1.5%, CR формы 8.0%'),
        optimistic: buildScenario('Оптимистичный (гипотеза)', totalBudgetMinor, 320, 2.0, 11.0, 'CPM $3.20, Link CTR 2.0%, CR формы 11.0%'),
      },

      optimizationPlan: [
        { checkpoint: 'День 3 (72 часа)', action: 'Проверить CTR и стоимость клика по языкам (RU vs TG)', triggerCondition: 'Если CTR < 0.8% при расходе > $15 — обновить первый кадр/заголовок' },
        { checkpoint: 'День 7', action: 'Оценить CPL и долю целевых лидов по данным отдела продаж CRM', triggerCondition: 'Отключить объявления с CPL > 1.8x от базовой гипотезы без целевых лидов' },
        { checkpoint: 'День 10–14', action: 'Перераспределить до 20% бюджета на лучшую связку и зафиксировать итоги теста', triggerCondition: 'Наличие ≥ 10 целевых лидов в лучшем AdSet' },
      ],

      manualLaunchGuide: [
        '1. Откройте Meta Ads Manager и убедитесь, что выбран рекламный аккаунт TOZON PLAZA — Ads (act_1487124836940471).',
        '2. Нажмите «Создать кампанию», выберите цель (Лиды / Трафик) и проверьте применимость Special Ad Category (HOUSING) для выбранной географии.',
        '3. Создайте 3 группы объявлений согласно разделу «Структура кампании», настройте географию, дневной бюджет и плейсменты.',
        '4. Создайте Instant Lead Form (раздел «Lead Forms»), обязательно указав действующую ссылку на Политику конфиденциальности ТОЗОН.',
        '5. Загрузите согласованные креативы (RU/TG), проверьте тексты и запустите кампанию. После 72 часов сверьте метрики в разделе «Маркетинг → Обзор» TOZON CRM.',
      ],
    });

    return {
      raw: strategy,
      usage: {
        promptTokens: 0,
        completionTokens: 0,
        estimatedCostUsd: 0,
      },
    };
  }
}
