import { AIProvider } from './aiProvider.interface.js';
import { MarketingApiError } from '../errors/marketingErrors.js';
import { MarketingStrategyOutputSchema } from './strategy.schema.js';
import {
  formatMinorToCurrency,
  normalizeCommercialContextForAi,
} from './commercialDataNormalizer.js';

export const PROMPT_VERSION = 'tozon-targeting-v1.3.0';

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
 * Deterministic MockAIProvider for M03–M03.3 Sandbox & automated tests.
 * - Strictly grounded in normalized CRM commercialContext (never invents prices/discounts).
 * - Uses versioned Tajik real-estate glossary terms (M03.3 §3).
 * - Respects TOZON small-budget media planning rules (<= $100 and <= 7 days -> 1 AdSet, 100% media).
 * - Always flags isMock: true and never pretends to be live OpenAI.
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
      return { raw: { broken: true }, usage: { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 } };
    }

    const { normalized } = normalizeCommercialContextForAi(commercialContext, request);
    const project = normalized.project;
    const summary = normalized.summary;
    const installment = normalized.installmentTerms;
    const currency = project.currency || 'USD';

    const dailyBudgetMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor
      : Math.max(100, Math.round(request.budgetAmountMinor / request.durationDays));
    const totalBudgetMinor = request.budgetType === 'DAILY'
      ? request.budgetAmountMinor * request.durationDays
      : request.budgetAmountMinor;

    const isSmallTestBudget = totalBudgetMinor <= 10000 && request.durationDays <= 7;
    const hasRetargetingAudience = Number(metaStatsSummary?.impressions || 0) >= 5000;

    const areaText = summary.areaRangeFormatted || 'по данным каталога CRM';
    const priceRangeText = summary.priceRangeFormatted || 'уточняется по прайсу CRM';
    const roomsText = summary.roomOptions.length > 0 ? `${summary.roomOptions.join(', ')}-комнатные` : 'квартиры';
    const installmentTextRu = installment?.verified
      ? `Рассрочка до ${installment.maxMonths} мес., первоначальный взнос от ${installment.downPaymentMinPct}%`
      : 'Условия рассрочки уточняются в отделе продаж';
    const installmentTextTg = installment?.verified
      ? `Пардохти қисм ба қисм то ${installment.maxMonths} моҳ, пешпардохт аз ${installment.downPaymentMinPct}%`
      : 'Шартҳои харид дар шуъбаи фурӯш дақиқ карда мешаванд';

    const verifiedFacts = [
      `Объект: ${project.name} (${project.city}), доступно по выборке: ${summary.unitsCount} кв. (${roomsText}, ${areaText})`,
      `Подтверждённый диапазон цен CRM: ${priceRangeText}`,
      installmentTextRu,
    ];
    if (summary.hasVerifiedDiscounts) {
      verifiedFacts.push(
        `Подтверждённые скидки CRM: ${normalized.verifiedDiscounts.map(d => `${d.unitNumber}: -${d.discountFormatted}`).join('; ')}`,
      );
    } else {
      verifiedFacts.push('Подтверждённые скидки по выбранным квартирам в CRM отсутствуют (не заявлять скидки в креативах)');
    }
    if (metaStatsSummary && metaStatsSummary.spendMinor > 0) {
      verifiedFacts.push(
        `Историческая база Meta: расход ${formatMinorToCurrency(metaStatsSummary.spendMinor, currency)}, лидов ${metaStatsSummary.platformLeads}`,
      );
    } else {
      verifiedFacts.push('Историческая статистика Meta по аккаунту пуста — кампания запускается с тестовым сбором данных');
    }

    const creativeConcepts = [
      {
        id: 'concept_installment',
        title: 'Доступная рассрочка от застройщика',
        angle: `${installmentTextRu} — покупка квартиры в ${project.name} по прозрачному договору`,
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
        angle: `Проверенный застройщик ТОЗОН, официальный договор и понятный график платежей (${request.geography})`,
        visualHook: 'Динамичный видео-обзор объекта и инфраструктуры района',
        targetSegment: 'Покупатели жилья для семьи и долгосрочного проживания',
      },
    ];

    const isActualPricing = commercialContext.source === 'CRM_TOZON_PLAZA_ACTUAL_PRICING';
    const availablePlans = commercialContext.paymentPlans || [];
    const adCopies = [];

    if (isActualPricing && availablePlans.length > 0) {
      const hasFullPayment = availablePlans.some(p => p.tariffId === 'TP_FULL_PAYMENT');
      const dp0Plans = availablePlans.filter(p => p.downPaymentPct === 0);
      const isScenarioA0Dp = dp0Plans.length === availablePlans.length && dp0Plans.length >= 2;
      const tgProjectName = project.name.replace(/^ЖК\s+/i, '');

      if (isScenarioA0Dp) {
        // Scenario A: 0% Down Payment (TP36_DP00: 650 USD/m², TP40_DP00: 700 USD/m²)
        if (request.languages.includes('ru')) {
          adCopies.push(
            {
              language: 'ru',
              conceptId: 'concept_installment',
              headline: `${project.name} — покупка квартиры без первоначального взноса`,
              primaryText: `Выбираете современную квартиру в ${project.city}? Оформите покупку в ${project.name} по официальному договору напрямую от застройщика ТОЗОН.`,
              description: 'Прямой отдел продаж застройщика ТОЗОН',
              cta: 'Отправить заявку',
              selectedTariffIds: ['TP36_DP00'],
              selectedFactIds: ['FACT_TARIFF_TP36_DP00'],
              commercialBlockOrder: 'AFTER_COPY',
            },
            {
              language: 'ru',
              conceptId: 'concept_layout',
              headline: `Комфортные планировки в ${project.name} на 40 месяцев`,
              primaryText: `Оставьте заявку и получите актуальные планировки и расчёт графика платежей от отдела продаж ТОЗОН.`,
              description: `${project.city} · Официальные условия`,
              cta: 'Узнать подробнее',
              selectedTariffIds: ['TP40_DP00'],
              selectedFactIds: ['FACT_TARIFF_TP40_DP00'],
              commercialBlockOrder: 'AFTER_COPY',
            },
          );
        }
        if (request.languages.includes('tg')) {
          adCopies.push(
            {
              language: 'tg',
              conceptId: 'concept_installment',
              headline: `${tgProjectName} — хариди хона бо пешпардохти 0 фоиз`,
              primaryText: `Дар Маҷмааи истиқоматии ${tgProjectName} дар шаҳри Хуҷанд хонаҳои дастрас мустақим бо шартномаи хариду фурӯш аз ширкати сохтмонӣ пешниҳод мешаванд.`,
              description: 'Шуъбаи фурӯши ширкати сохтмонии TOZON',
              cta: 'Дархост фиристед',
              selectedTariffIds: ['TP36_DP00'],
              selectedFactIds: ['FACT_TARIFF_TP36_DP00'],
              commercialBlockOrder: 'AFTER_COPY',
            },
            {
              language: 'tg',
              conceptId: 'concept_layout',
              headline: `Тарҳи хона дар ${tgProjectName} ба муҳлати 40 моҳ`,
              primaryText: `Ба шуъбаи фурӯш дархост фиристед ва тарҳи хонаву ҷадвали расмии пардохтро гиред.`,
              description: 'Хуҷанд · Шартномаи хариду фурӯш',
              cta: 'Маълумоти бештар',
              selectedTariffIds: ['TP40_DP00'],
              selectedFactIds: ['FACT_TARIFF_TP40_DP00'],
              commercialBlockOrder: 'AFTER_COPY',
            },
          );
        }
      } else {
        // Scenario B: Choice of payment terms (low DP 36m/40m + separate 100% full payment TP_FULL_PAYMENT)
        if (request.languages.includes('ru')) {
          adCopies.push(
            {
              language: 'ru',
              conceptId: 'concept_installment',
              headline: `${project.name} — гибкий выбор условий рассрочки`,
              primaryText: `Подберите удобный первоначальный взнос и срок оплаты в ${project.name} (${project.city}). Официальный договор купли-продажи напрямую с застройщиком.`,
              description: 'Прямой отдел продаж застройщика ТОЗОН',
              cta: 'Отправить заявку',
              selectedTariffIds: ['TP36_DP05'],
              selectedFactIds: ['FACT_TARIFF_TP36_DP05'],
              commercialBlockOrder: 'AFTER_COPY',
            },
            {
              language: 'ru',
              conceptId: 'concept_layout',
              headline: `Квартиры в ${project.name} — рассрочка на 40 месяцев`,
              primaryText: `Получите подбор планировок и точный расчёт платежей по официальной таблице тарифов от отдела продаж ТОЗОН.`,
              description: `${project.city} · Актуальная таблица тарифов`,
              cta: 'Узнать подробнее',
              selectedTariffIds: ['TP40_DP15'],
              selectedFactIds: ['FACT_TARIFF_TP40_DP15'],
              commercialBlockOrder: 'AFTER_COPY',
            },
          );
          if (hasFullPayment) {
            adCopies.push({
              language: 'ru',
              conceptId: 'concept_location',
              headline: `${project.name} — специальное условие при полной оплате`,
              primaryText: `Планируете покупку квартиры при 100% оплате в ${project.city}? Оставьте заявку на консультацию в отделе продаж ТОЗОН.`,
              description: 'Полная оплата · Договор купли-продажи',
              cta: 'Получить консультацию',
              selectedTariffIds: ['TP_FULL_PAYMENT'],
              selectedFactIds: ['FACT_TARIFF_TP_FULL_PAYMENT'],
              commercialBlockOrder: 'AFTER_COPY',
            });
          }
        }
        if (request.languages.includes('tg')) {
          adCopies.push(
            {
              language: 'tg',
              conceptId: 'concept_installment',
              headline: `${tgProjectName} — интихоби мувофиқи шартҳои харид`,
              primaryText: `Дар Маҷмааи истиқоматии ${tgProjectName} дар шаҳри Хуҷанд шартҳои расмии пардохти қисм ба қисм бо шартномаи хариду фурӯш пешниҳод мешаванд.`,
              description: 'Шуъбаи фурӯши ширкати сохтмонии TOZON',
              cta: 'Дархост фиристед',
              selectedTariffIds: ['TP36_DP05'],
              selectedFactIds: ['FACT_TARIFF_TP36_DP05'],
              commercialBlockOrder: 'AFTER_COPY',
            },
            {
              language: 'tg',
              conceptId: 'concept_layout',
              headline: `Хонаҳои дастрас дар ${tgProjectName} ба муҳлати 40 моҳ`,
              primaryText: `Барои машварат муроҷиат намоед ва тарҳи хонаву ҷадвали дақиқи пардохтро аз шуъбаи фурӯш гиред.`,
              description: 'Хуҷанд · Шартномаи хариду фурӯш',
              cta: 'Маълумоти бештар',
              selectedTariffIds: ['TP40_DP15'],
              selectedFactIds: ['FACT_TARIFF_TP40_DP15'],
              commercialBlockOrder: 'AFTER_COPY',
            },
          );
          if (hasFullPayment) {
            adCopies.push({
              language: 'tg',
              conceptId: 'concept_location',
              headline: `${tgProjectName} — пешниҳоди алоҳида барои пардохти пурра`,
              primaryText: `Агар хариди хонаро бо пардохти пурра дар шаҳри Хуҷанд ба нақша гирифтаед, ба шуъбаи фурӯш дархост фиристед.`,
              description: 'Пардохти пурра · Шартномаи хариду фурӯш',
              cta: 'Барои машварат муроҷиат намоед',
              selectedTariffIds: ['TP_FULL_PAYMENT'],
              selectedFactIds: ['FACT_TARIFF_TP_FULL_PAYMENT'],
              commercialBlockOrder: 'AFTER_COPY',
            });
          }
        }
      }
    } else {
      if (request.languages.includes('ru')) {
        adCopies.push(
          {
            language: 'ru',
            conceptId: 'concept_installment',
            headline: `${project.name} — квартиры в рассрочку до ${installment?.maxMonths || 24} мес.`,
            primaryText: `Выбираете ${roomsText} квартиру в ${project.city}? В ${project.name} доступны свободные квартиры площадью ${areaText} (${priceRangeText}). ${installmentTextRu}. Оставьте заявку и получите актуальный прайс и консультацию в отделе продаж ТОЗОН.`,
            description: 'Прямой отдел продаж застройщика ТОЗОН',
            cta: 'Оставить заявку',
          },
          {
            language: 'ru',
            conceptId: 'concept_layout',
            headline: `Планировки ${areaText} в ${project.name}`,
            primaryText: `Посмотрите реальные 2D-планировки и 360° тур квартир в ${project.name} (${priceRangeText}). ${request.offer}. Оставьте заявку для получения расчёта графика платежей.`,
            description: `${project.city} · Актуальное наличие`,
            cta: 'Подробнее',
          },
        );
      }
      if (request.languages.includes('tg')) {
        const tgProjectName = project.name.replace(/^ЖК\s+/i, '');
        adCopies.push(
          {
            language: 'tg',
            conceptId: 'concept_installment',
            headline: `${tgProjectName} — хонаҳо бо пардохти қисм ба қисм то ${installment?.maxMonths || 24} моҳ`,
            primaryText: `Хонаи замонавӣ дар шаҳри Хуҷанд меҷӯед? Дар Маҷмааи истиқоматии ${tgProjectName} хонаҳои дастрас бо масоҳати хона ${areaText} (${priceRangeText}) мавҷуданд. ${installmentTextTg}. Барои машварат муроҷиат намоед.`,
            description: 'Шуъбаи фурӯши ширкати сохтмонии TOZON',
            cta: 'Дархост фиристед',
          },
          {
            language: 'tg',
            conceptId: 'concept_layout',
            headline: `Тарҳи хона бо масоҳати ${areaText} дар ${tgProjectName}`,
            primaryText: `Тарҳи хона ва хонаҳои дастрасро дар Маҷмааи истиқоматии ${tgProjectName} (${priceRangeText}) бинед. Шартномаи хариду фурӯш мустақим бо ширкати сохтмонӣ.`,
            description: `Хуҷанд · Шартномаи хариду фурӯш`,
            cta: 'Маълумоти бештар',
          },
        );
      }
    }

    const videoScripts = [];
    if (isActualPricing) {
      const tgProjectName = project.name.replace(/^ЖК\s+/i, '');
      if (request.languages.includes('ru')) {
        videoScripts.push({
          language: 'ru',
          title: `Reels 25 сек — Условия покупки в ${project.name} (RU)`,
          durationSec: 25,
          hook: `0–3 сек: «Выбираете современную квартиру в ${project.city}? Посмотрите официальные условия покупки в ${project.name}!»`,
          body: `3–15 сек: Обзор фасада, планировок (${areaText}) и 360° виртуального тура комплекса ТОЗОН.`,
          offerCallout: `15–20 сек: Титр на экране — официальная таблица тарифов ТОЗОН (точные суммы подставляются отделом продаж по выбранному плану).`,
          cta: '20–25 сек: «Отправьте заявку — отдел продаж рассчитает график платежей под ваш вариант».',
        });
      }
      if (request.languages.includes('tg')) {
        videoScripts.push({
          language: 'tg',
          title: `Reels 25 сония — Шартҳои харид дар ${tgProjectName} (TG)`,
          durationSec: 25,
          hook: `0–3 сон: «Дар шаҳри Хуҷанд хонаи замонавӣ меҷӯед? Маҷмааи истиқоматии ${tgProjectName}-ро бинед!»`,
          body: `3–15 сон: Намоиши бино, тарҳи хона (${areaText}) ва сайри маҷозӣ барои оилаҳо.`,
          offerCallout: `15–20 сон: Навишта дар экран — шартҳои расмии пардохти қисм ба қисм ва пардохти пурра аз ширкати сохтмонӣ.`,
          cta: '20–25 сон: «Дархост фиристед ва аз шуъбаи фурӯш машварат гиред».',
        });
      }
    } else {
      if (request.languages.includes('ru')) {
        videoScripts.push({
          language: 'ru',
          title: `Reels 25 сек — Разбор планировки ${project.name} (RU)`,
          durationSec: 25,
          hook: `0–3 сек: «Ищете квартиру в ${project.city} с понятной рассрочкой? Посмотрите эту планировку в ${project.name}!»`,
          body: `3–15 сек: Плавный пролёт по 360° туру и 2D-планировке (${areaText}). Акцент на удобстве для семьи и качестве строительства ТОЗОН.`,
          offerCallout: `15–20 сек: Титр на экране — ${installmentTextRu}, стоимость квартиры ${priceRangeText}.`,
          cta: '20–25 сек: «Оставьте заявку — отдел продаж отправит свободные квартиры и расчёт в течение 15 минут».',
        });
      }
      if (request.languages.includes('tg')) {
        const tgProjectName = project.name.replace(/^ЖК\s+/i, '');
        videoScripts.push({
          language: 'tg',
          title: `Reels 25 сония — Муаррифии хона дар ${tgProjectName} (TG)`,
          durationSec: 25,
          hook: `0–3 сон: «Дар шаҳри Хуҷанд хонаи замонавӣ бо пардохти қисм ба қисм меҷӯед? Маҷмааи истиқоматии ${tgProjectName}-ро бинед!»`,
          body: `3–15 сон: Намоиши бино, тарҳи хона (${areaText}) ва шароити қулай барои оилаҳо.`,
          offerCallout: `15–20 сон: Навишта дар экран — ${installmentTextTg}, нархи хона ${priceRangeText}.`,
          cta: '20–25 сон: «Дархост фиристед ва аз шуъбаи фурӯш машварат гиред».',
        });
      }
    }

    let adSets;
    let mediaRows;
    let budgetAllocation;

    if (isSmallTestBudget) {
      // TOZON internal rule (M03.3 §4): <= $100 and <= 7 days -> 1 campaign, 1 AdSet, 2-3 creatives, 100% media spend
      adSets = [
        {
          name: 'AdSet 1 — Единая тестовая группа (Широкая аудитория)',
          audienceFocus: `${request.geography}, широкая локальная аудитория без дробления бюджета`,
          budgetSharePct: 100,
          placements: request.placements,
          ads: [
            'Концепт 1: Пардохти қисм ба қисм / Рассрочка',
            'Концепт 2: Тарҳи хона / Планировки',
            'Концепт 3: Локация и надёжность застройщика',
          ],
        },
      ];
      mediaRows = [
        {
          phase: 'Единый тест (≤ $100 / ≤ 7 дней)',
          adSetName: 'AdSet 1 — Единая тестовая группа (Широкая аудитория)',
          days: request.durationDays,
          dailyBudgetMinor,
          totalBudgetMinor,
          sharePct: 100,
          goal: 'Проверка кликабельности и первичного качества лидов на 3 креативах без дробления бюджета',
        },
      ];
      budgetAllocation = [
        {
          bucket: 'Единая тестовая группа (100% медиабюджет Meta)',
          sharePct: 100,
          amountMinor: totalBudgetMinor,
          rationale: 'Концентрация тестового бюджета ≤ $100 в 1 AdSet с 3 креативами по правилу TOZON',
        },
      ];
    } else if (!hasRetargetingAudience) {
      const shareBroad = 55;
      const shareInterest = 45;
      const amtBroad = Math.round((totalBudgetMinor * shareBroad) / 100);
      const amtInterest = totalBudgetMinor - amtBroad;
      const dailyBroad = Math.round((dailyBudgetMinor * shareBroad) / 100);
      const dailyInterest = dailyBudgetMinor - dailyBroad;

      adSets = [
        {
          name: 'AdSet 1 — Широкая локальная аудитория (Тест креативов)',
          audienceFocus: `${request.geography}, широкая аудитория`,
          budgetSharePct: shareBroad,
          placements: request.placements,
          ads: ['Концепт 1: Рассрочка (RU/TG)', 'Концепт 2: Планировки (RU/TG)'],
        },
        {
          name: 'AdSet 2 — Целевые интересы (Недвижимость и новостройки)',
          audienceFocus: 'Интересы: покупка жилья, новостройки, ремонт',
          budgetSharePct: shareInterest,
          placements: request.placements,
          ads: ['Концепт 1: Рассрочка', 'Концепт 3: Локация и надёжность'],
        },
      ];
      mediaRows = [
        {
          phase: 'Фаза 1: Широкий охват и тест креативов',
          adSetName: adSets[0].name,
          days: request.durationDays,
          dailyBudgetMinor: dailyBroad,
          totalBudgetMinor: amtBroad,
          sharePct: shareBroad,
          goal: 'Выявление лучшего креатива и языка (RU vs TG)',
        },
        {
          phase: 'Фаза 2: Целевой интерес (Недвижимость)',
          adSetName: adSets[1].name,
          days: request.durationDays,
          dailyBudgetMinor: dailyInterest,
          totalBudgetMinor: amtInterest,
          sharePct: shareInterest,
          goal: 'Стабильный сбор целевых заявок по плану CPL',
        },
      ];
      budgetAllocation = [
        { bucket: 'Широкая аудитория и тест креативов (RU/TG)', sharePct: shareBroad, amountMinor: amtBroad, rationale: 'Быстрое определение связки с минимальным CPL' },
        { bucket: 'Целевой трафик по интересам недвижимости', sharePct: shareInterest, amountMinor: amtInterest, rationale: 'Основной объём заявок без преждевременного ретаргетинга' },
      ];
    } else {
      const shareTest = 40;
      const shareCore = 45;
      const shareRetarget = 15;
      const amtTest = Math.round((totalBudgetMinor * shareTest) / 100);
      const amtCore = Math.round((totalBudgetMinor * shareCore) / 100);
      const amtRetarget = totalBudgetMinor - amtTest - amtCore;
      const dailyTest = Math.round((dailyBudgetMinor * shareTest) / 100);
      const dailyCore = Math.round((dailyBudgetMinor * shareCore) / 100);
      const dailyRetarget = dailyBudgetMinor - dailyTest - dailyCore;

      adSets = [
        {
          name: 'AdSet 1 — Тест креативов (Широкая аудитория)',
          audienceFocus: `${request.geography}, широкая аудитория`,
          budgetSharePct: shareTest,
          placements: request.placements,
          ads: ['Концепт 1: Рассрочка (RU/TG)', 'Концепт 2: Планировки (RU/TG)'],
        },
        {
          name: 'AdSet 2 — Целевой интерес (Недвижимость)',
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
      ];
      mediaRows = [
        { phase: 'Фаза 1: Тест гипотез', adSetName: adSets[0].name, days: request.durationDays, dailyBudgetMinor: dailyTest, totalBudgetMinor: amtTest, sharePct: shareTest, goal: 'Выявление лучшего креатива и языка (RU vs TG)' },
        { phase: 'Фаза 2: Основной поток заявок', adSetName: adSets[1].name, days: request.durationDays, dailyBudgetMinor: dailyCore, totalBudgetMinor: amtCore, sharePct: shareCore, goal: 'Стабильный сбор целевых заявок по плану CPL' },
        { phase: 'Фаза 3: Дожим и ретаргетинг', adSetName: adSets[2].name, days: request.durationDays, dailyBudgetMinor: dailyRetarget, totalBudgetMinor: amtRetarget, sharePct: shareRetarget, goal: 'Возврат заинтересованных пользователей в заявку' },
      ];
      budgetAllocation = [
        { bucket: 'Тест креативов и языков (RU/TG)', sharePct: shareTest, amountMinor: amtTest, rationale: 'Быстрое определение связки с минимальным CPL' },
        { bucket: 'Основной трафик на целевую аудиторию', sharePct: shareCore, amountMinor: amtCore, rationale: 'Основной объём заявок по ЖК' },
        { bucket: 'Ретаргетинг накопленной аудитории', sharePct: shareRetarget, amountMinor: amtRetarget, rationale: 'Снижение итогового CPL за счёт повторных касаний' },
      ];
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
          installmentTextRu,
          `Проверенное наличие в CRM: ${summary.unitsCount} свободных квартир (${areaText})`,
          'Прямая продажа от застройщика ТОЗОН с официальным договором',
        ],
        commercialConstraints: [
          'Использовать только подтверждённые цены (USD) и условия из каталога TOZON CRM',
          'Запрещены неутверждённые скидки, конвертация валюты без курса и финансовые гарантии доходности',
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
          : `Локальный охват: ${request.geography} (радиус 20 км). При неопределённости применимости Housing Special Ad Category для Таджикистана требуется ручная проверка в Meta Ads Manager перед запуском.`,
      },

      audienceSettings: {
        ageRange: '18–65+ (без дискриминационных возрастных ограничений)',
        gender: 'Все (без дискриминации)',
        interests: housingRequired
          ? ['Широкая аудитория (Advantage+ / без узких ограничений по политике HOUSING)']
          : ['Недвижимость и новостройки', 'Покупка жилья', 'Дизайн интерьера и ремонт'],
        exclusions: ['Существующие покупатели (при наличии CRM-списка)'],
        complianceNote: 'Маркетинговые портреты покупателей отделены от параметров таргетинга Meta. Без дискриминационных критериев.',
      },

      campaignStructure: {
        campaignName: `${project.name} | ${request.objective} | ${request.geography} | ${request.languages.join('+').toUpperCase()}`,
        objective: request.objective,
        specialAdCategories: housingRequired ? ['HOUSING'] : [],
        adSets,
      },

      mediaPlan: {
        currency,
        budgetType: request.budgetType,
        dailyBudgetMinor,
        totalBudgetMinor,
        durationDays: request.durationDays,
        rows: mediaRows,
      },

      budgetAllocation,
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
        introBody: `${installmentTextRu}. Оставьте контакты — менеджер отдела продаж свяжется с вами в течение 15 минут.`,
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
        notes: 'Целевые KPI являются расчётными гипотезами на период теста и подлежат корректировке после анализа качества лидов в CRM.',
      },

      forecastScenarios: {
        disclaimer: 'ВНИМАНИЕ: Все прогнозные сценарии являются расчётными гипотезами (MockAIProvider) и НЕ гарантируют фактических результатов рекламы.',
        pessimistic: buildScenario('Пессимистичный (гипотеза)', totalBudgetMinor, 550, 1.0, 5.0, 'CPM $5.50, Link CTR 1.0%, CR формы 5.0%'),
        base: buildScenario('Базовый (гипотеза)', totalBudgetMinor, 400, 1.5, 8.0, 'CPM $4.00, Link CTR 1.5%, CR формы 8.0%'),
        optimistic: buildScenario('Оптимистичный (гипотеза)', totalBudgetMinor, 320, 2.0, 11.0, 'CPM $3.20, Link CTR 2.0%, CR формы 11.0%'),
      },

      optimizationPlan: [
        { checkpoint: 'День 2–3 (48–72 часа)', action: 'Проверить CTR, стоимость клика и качество лидов в отделе продаж CRM по языкам (RU vs TG)', triggerCondition: 'Если CTR < 0.8% при расходе > $15 — обновить первый кадр/заголовок' },
        { checkpoint: 'Завершение теста', action: 'Оценить CPL и долю целевых лидов по данным отдела продаж CRM перед любым решением о продлении', triggerCondition: 'Отключить объявления с CPL > 1.8x от базовой гипотезы без целевых лидов' },
        { checkpoint: 'Пост-анализ', action: 'При подтверждённом качестве лидов в CRM подготовить обновлённый план следующего этапа', triggerCondition: 'Наличие квалифицированных целевых лидов в CRM' },
      ],

      manualLaunchGuide: [
        '1. Откройте Meta Ads Manager и убедитесь, что выбран рекламный аккаунт TOZON PLAZA — Ads (act_1487124836940471).',
        '2. Нажмите «Создать кампанию», выберите цель (Лиды / Трафик) и вручную проверьте применимость Special Ad Category (HOUSING) для выбранной географии.',
        `3. Создайте ${adSets.length} ${adSets.length === 1 ? 'группу' : 'группы'} объявлений согласно разделу «Структура кампании», настройте географию, дневной бюджет и плейсменты.`,
        '4. Создайте Instant Lead Form (раздел «Lead Forms»), обязательно указав действующую ссылку на Политику конфиденциальности ТОЗОН.',
        '5. Загрузите согласованные креативы (RU/TG), проверьте тексты и запустите кампанию. После 48–72 часов сверьте метрики и качество лидов в TOZON CRM.',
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
