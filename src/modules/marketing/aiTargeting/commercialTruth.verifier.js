import { readFileSync } from 'node:fs';
import { MarketingApiError } from '../errors/marketingErrors.js';
import {
  formatTajikPublicText,
  normalizeCommercialContextForAi,
  substituteVerifiedFactTokens,
} from './commercialDataNormalizer.js';
import {
  FACT_CATALOG_VERSION,
  buildCommercialFactCatalog,
  validateFactReferences,
} from './commercialFactCatalog.js';
import {
  RENDERER_VERSION,
  composeCreativeWithCommercialBlock,
  renderCommercialBlock,
} from './commercialContentRenderer.js';
import { validateBudgetStrategy } from './budgetStrategy.validator.js';

export const VALIDATOR_VERSION = '2.4.0';

const TAJIK_GLOSSARY = JSON.parse(
  readFileSync(new URL('./tajik-real-estate-glossary.json', import.meta.url), 'utf8'),
);

export const TAJIK_GLOSSARY_VERSION = TAJIK_GLOSSARY.glossaryVersion;
export function getTajikGlossary() {
  return TAJIK_GLOSSARY;
}

const PROHIBITED_GUARANTEE_RX = /(100%\s*(гарант|прибыл|доход|одобрен)|гарантированн(ая|ый|ое)\s*(прибыль|доходность|окупаемость|выгод[аыу])|фоидаи\s+кафолатнок|без\s+рисков|guaranteed\s+(roi|profit|return|benefit))/iu;
const DISCOUNT_CLAIM_RX = /(скидк[аиуе]|-\s*\d+\s*%|discount|тахфиф)/iu;
const INTEREST_FREE_CLAIM_RX = /(без[\s\u00A0]+процент\p{L}*|беспроцентн\p{L}*|0[\s\u00A0]*%[\s\u00A0]*(переплат\p{L}*|наценк\p{L}*|процент\p{L}*|фоиз\p{L}*)|(?:бидуни|бе)[\s\u00A0]+фоиз\p{L}*|interest[\s\u00A0-]?free)/iu;
const ZERO_MARKUP_CLAIM_RX = /(без[\s\u00A0]+наценк\p{L}*|без[\s\u00A0]+переплат\p{L}*|0[\s\u00A0]*%[\s\u00A0]*наценк\p{L}*|(?:бидуни|бе)[\s\u00A0]+(?:наценк\p{L}*|иловапул[иӣ]))/iu;
const NO_EXTRA_FEES_CLAIM_RX = /(без[\s\u00A0]+(?:(?:процент\p{L}*|переплат\p{L}*|наценк\p{L}*)[\s\u00A0]*(?:и|,)[\s\u00A0]+)?(?:(?:дополнительн\p{L}*|скрыт\p{L}*|лишн\p{L}*|всяк\p{L}*)[\s\u00A0]+)?(?:плат[её]ж\p{L}*|комисс\p{L}*|сбор\p{L}*)|(?:бидуни|бе)[\s\u00A0]+(?:(?:фоиз\p{L}*|иловапул[иӣ])[\s\u00A0]*(?:ва|,)[\s\u00A0]+)?(?:пардохт\p{L}*[\s\u00A0]+(?:изоф[иӣ]|иловаг[иӣ])|маблағ\p{L}*[\s\u00A0]+(?:иловаг[иӣ]|изоф[иӣ])|хароҷот\p{L}*[\s\u00A0]+(?:иловаг[иӣ]|изоф[иӣ])|комисси\p{L}*)|no[\s\u00A0]+(?:hidden|additional|extra)[\s\u00A0]+(?:fees|payments|commissions))/iu;
const FAMILY_DISCOUNT_CLAIM_RX = /(семейн\p{L}*\s+скидк|скидк\p{L}*\s+для\s+сем|тахфиф\p{L}*\s+оилав|тахфиф\p{L}*\s+барои\s+оила|family\s+discount)/iu;
const DOWNPAYMENT_DISCOUNT_CLAIM_RX = /(скидк\p{L}*\s+при\s+(первоначальн\p{L}*|первом)\s+взнос|тахфиф\p{L}*\s+(бо|ҳангоми)\s+(пешпардохт|пардохти\s+аввалия))/iu;
const BEST_PRICE_CLAIM_RX = /(лучш\p{L}*\s+цен[аыуе]|нархи\s+беҳтарин|арзиши\s+беҳтарин|best\s+price)/iu;
const SCARCITY_CLAIM_RX = /(ограниченн\p{L}*\s+количеств\p{L}*\s+квартир|осталось\s+всего\s+\d+\s+квартир|шумораи\s+маҳдуди\s+хонаҳо|limited\s+number\s+of\s+apartments)/iu;
const URGENCY_CLAIM_RX = /(срочн\p{L}*\s+окончани\p{L}*\s+акци|акци\p{L}*\s+заканчивается|только\s+до\s+конца\s+(месяца|недели)|танҳо\s+то\s+охири\s+(моҳ|ҳафта)|мӯҳлати\s+аксия\s+ба\s+охир)/iu;
const VIRTUAL_TOUR_CLAIM_RX = /(виртуальн\p{L}*\s+тур|360°|тур\s+360|сайри\s+маҷоз[иӣ]|гардиши\s+виртуал[иӣ]|virtual\s+tour)/iu;
const UNVERIFIED_FEE_RX = /(скрыт\p{L}*\s+(?:комисс|плат[её]ж)|обязательн\p{L}*\s+комисс\p{L}*\s+\d+\s*%|дополнительн\p{L}*\s+сбор\s+\$?\d+|пардохтҳои\s+пинҳон[иӣ]|комиссияи\s+ҳатм[иӣ]\s+\d+\s*%)/iu;
const EXPLICIT_MANDATORY_FEE_RX = /(обязательн\p{L}*\s+комисс\p{L}*\s+\d+\s*%|дополнительн\p{L}*\s+сбор\s+\$?\d+|комиссияи\s+ҳатм[иӣ]\s+\d+\s*%)/iu;
const NEUTRAL_OBJECTION_OR_QUESTION_RX = /(опасен\p{L}*|сомнен\p{L}*|страх\p{L}*|боязн\p{L}*|беспокойств\p{L}*|переживан\p{L}*|вопрос\p{L}*|уточн\p{L}*|провер\p{L}*|выясн\p{L}*|узна\p{L}*|шубҳа|тарс|нигарон|савол|дақиқ\s+кард|санҷид|\?\s*$)/iu;
const DISCRIMINATORY_TARGETING_RX = /(только\s+(для\s+)?(мужчин|женщин|холостых|замужних|женатых|определённой\s+национальности)|без\s+детей|только\s+без\s+детей|\b(only\s+men|only\s+women|no\s+children|married\s+only|single\s+only)\b)/i;

// Non-USD currency markers used when project currency is USD (and no verified FX quote is provided)
// Note: JS \b is ASCII-only, so use Unicode-safe lookarounds for Cyrillic words (сомони/сомонӣ/рубл/евро).
const FOREIGN_CURRENCY_FOR_USD_RX = /((?:^|[^\dA-Za-zА-ЯЁа-яё])(\d[\d\s,.]*\s*(?:сомон[иӣ]|смн|tjs|рубл\p{L}*|rub|евро|eur))(?=$|[^A-Za-zА-ЯЁа-яё])|(?:сомон[иӣ]|tjs)\s*\d)/iu;
const USD_CURRENCY_RX = /(\$\s*\d|(?:^|[^\d])\d[\d\s,.]*\s*(?:usd|доллар(?:и\s+има|\p{L}*)?))/iu;

const UNIT_NUMBER_RX = /(?:^|[^A-Za-zА-ЯЁа-яё0-9])([А-ЯЁA-Z]-\d{3,4})(?=$|[^A-Za-zА-ЯЁа-яё0-9])/g;

function computeDeterministicScenario(label, totalBudgetMinor, cpmMinor, ctrPct, leadCrPct, assumptions) {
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

function deepSubstituteFacts(node, factMap) {
  if (typeof node === 'string') return substituteVerifiedFactTokens(node, factMap);
  if (Array.isArray(node)) return node.map(item => deepSubstituteFacts(item, factMap));
  if (node && typeof node === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(node)) {
      out[k] = deepSubstituteFacts(v, factMap);
    }
    return out;
  }
  return node;
}

function collectAllStrategyText(strategy) {
  const chunks = [];
  const pa = strategy?.productAnalysis;
  if (pa) {
    chunks.push(pa.projectName || '');
    chunks.push(...(pa.verifiedFacts || []));
    chunks.push(...(pa.uniqueSellingPoints || []));
    chunks.push(...(pa.commercialConstraints || []));
  }
  for (const p of (strategy?.buyerPersonas || [])) {
    chunks.push(p.name, p.need, ...(p.motivations || []), ...(p.objections || []));
  }
  if (strategy?.recommendedGeography?.notes) chunks.push(strategy.recommendedGeography.notes);
  if (strategy?.audienceSettings) {
    chunks.push(
      strategy.audienceSettings.ageRange,
      strategy.audienceSettings.gender,
      ...(strategy.audienceSettings.interests || []),
      ...(strategy.audienceSettings.exclusions || []),
      strategy.audienceSettings.complianceNote,
    );
  }
  for (const a of (strategy?.campaignStructure?.adSets || [])) {
    chunks.push(a.name, a.audienceFocus, ...(a.ads || []));
  }
  for (const c of (strategy?.creativeConcepts || [])) {
    chunks.push(c.title, c.angle, c.visualHook, c.targetSegment);
  }
  for (const c of (strategy?.adCopies || [])) {
    chunks.push(c.headline, c.primaryText, c.description, c.cta);
  }
  for (const v of (strategy?.videoScripts || [])) {
    chunks.push(v.title, v.hook, v.body, v.offerCallout, v.cta);
  }
  for (const vr of (strategy?.visualRecommendations || [])) {
    chunks.push(vr.format, vr.guidance);
  }
  if (strategy?.leadForm) {
    chunks.push(
      strategy.leadForm.formName,
      strategy.leadForm.introTitle,
      strategy.leadForm.introBody,
      ...(strategy.leadForm.qualifyingQuestions || []),
      strategy.leadForm.thankYouHeadline,
      strategy.leadForm.thankYouCta,
    );
  }
  for (const o of (strategy?.optimizationPlan || [])) {
    chunks.push(o.checkpoint, o.action, o.triggerCondition);
  }
  chunks.push(...(strategy?.manualLaunchGuide || []));
  return chunks.filter(Boolean).join('\n');
}

function collectLanguageText(strategy, lang) {
  const copies = (strategy?.adCopies || [])
    .filter(c => c.language === lang)
    .map(c => `${c.headline} ${c.primaryText} ${c.description} ${c.cta}`);
  const scripts = (strategy?.videoScripts || [])
    .filter(v => v.language === lang)
    .map(v => `${v.title} ${v.hook} ${v.body} ${v.offerCallout} ${v.cta}`);
  return [...copies, ...scripts].join('\n');
}

function extractMonetaryValues(text) {
  const results = [];
  // Strict thousands-grouping pattern: matches "69 454", "3,500", "40625.00" WITHOUT greedily merging
  // a preceding unit number like "А-501 40625.00 USD" into "50140625.00"!
  const numPattern = '(?:\\d{1,3}(?:[\\s,]\\d{3})+|\\d+)(?:[.,]\\d{1,2})?';
  const rx = new RegExp(
    `(?:\\$\\s*(${numPattern}))|(?:(?<![\\d,])(${numPattern})\\s*(?:USD|usd|доллар(?:и\\s+има|\\p{L}*)?|сомон[иӣ]|TJS|tjs|смн|EUR|RUB))`,
    'giu',
  );
  let m;
  while ((m = rx.exec(text)) !== null) {
    const rawNum = (m[1] || m[2] || '').replace(/\s/g, '').replace(/,(\d{2})$/, '.$1').replace(/,/g, '');
    const val = Number(rawNum);
    if (Number.isFinite(val) && val > 0) {
      results.push({ raw: m[0], value: val });
    }
  }
  return results;
}

function extractPercentages(text) {
  const nums = new Set();
  const rx = /(\d{1,2})\s*(?:%|фоиз)/giu;
  let m;
  while ((m = rx.exec(text)) !== null) {
    nums.add(Number(m[1]));
  }
  return nums;
}

function splitIntoSentences(text) {
  return String(text || '')
    // Split on newlines, exclamation marks, or sentence-ending periods (never inside decimals like 64.20 or abbreviations like "мес.")
    .split(/(?:\n|!+|(?<!мес)\.(?!\d)(?=\s|$))/iu)
    .map(s => s.trim())
    .filter(Boolean);
}

/**
 * Structured statement intent classifier (M03.6 §5 — resolves MKT-TD-01).
 * Separates buyer questions, concerns, objections, manager guidance, and commercial claims
 * WITHOUT exempting buyerPersonas.objections from affirmative commercial-claim verification.
 */
export const STATEMENT_INTENTS = Object.freeze({
  BUYER_QUESTION: 'BUYER_QUESTION',
  BUYER_CONCERN: 'BUYER_CONCERN',
  BUYER_OBJECTION: 'BUYER_OBJECTION',
  MANAGER_GUIDANCE: 'MANAGER_GUIDANCE',
  PROHIBITION_CONSTRAINT: 'PROHIBITION_CONSTRAINT',
  COMMERCIAL_CLAIM: 'COMMERCIAL_CLAIM',
});

const PROHIBITION_CUE_RX = /(без[\s\u00A0]+обещан\p{L}*|не[\s\u00A0]+обеща\p{L}*|не[\s\u00A0]+заявля\p{L}*|не[\s\u00A0]+упомина\p{L}*|не[\s\u00A0]+использова\p{L}*|не[\s\u00A0]+придумыва\p{L}*|не[\s\u00A0]+писа\p{L}*|не[\s\u00A0]+указыва\p{L}*|запрещен\p{L}*|избега\p{L}*[\s\u00A0]+обещан\p{L}*|бидуни[\s\u00A0]+ваъда\p{L}*|бе[\s\u00A0]+ваъда\p{L}*|ваъда\p{L}*[\s\u00A0]+(?:[^\n;]*?[\s\u00A0]+)?надиҳ\p{L}*|истифода[\s\u00A0]+набар\p{L}*|манъ[\s\u00A0]+аст)/iu;
const ADVERSATIVE_SPLIT_RX = /(?:[;]|(?<![\p{L}])(?:но|однако|зато|при[\s\u00A0]+этом|аммо|вале|лекин)(?![\p{L}]))/iu;

function hasUnverifiedPromiseClaim(text) {
  return (
    EXPLICIT_MANDATORY_FEE_RX.test(text)
    || NO_EXTRA_FEES_CLAIM_RX.test(text)
    || INTEREST_FREE_CLAIM_RX.test(text)
    || ZERO_MARKUP_CLAIM_RX.test(text)
    || PROHIBITED_GUARANTEE_RX.test(text)
    || BEST_PRICE_CLAIM_RX.test(text)
  );
}

export function classifyStatementIntent(sentence, sectionRole = 'AD_COPY') {
  const s = String(sentence || '').trim();
  if (!s) return STATEMENT_INTENTS.COMMERCIAL_CLAIM;

  // Internal commercial constraints / manager guidance explicitly prohibiting unverified promises
  // (e.g., "Без обещаний нулевого процента или без переплат", "Ваъдаи бе фоиз надиҳед").
  // Mixed statements with an adversative unverified promise clause ("Не обещать скидки, но рассрочка без переплат")
  // are STILL classified as COMMERCIAL_CLAIM and blocked! Public AD_COPY is NEVER exempted.
  if (
    (sectionRole === 'COMMERCIAL_CONSTRAINT' || sectionRole === 'MANAGER_GUIDANCE')
    && PROHIBITION_CUE_RX.test(s)
    && !EXPLICIT_MANDATORY_FEE_RX.test(s)
  ) {
    const clauses = s.split(ADVERSATIVE_SPLIT_RX).map(c => c.trim()).filter(Boolean);
    const hasMixedAffirmativePromise = clauses.some(
      clause => hasUnverifiedPromiseClaim(clause) && !PROHIBITION_CUE_RX.test(clause),
    );
    if (!hasMixedAffirmativePromise) {
      return STATEMENT_INTENTS.PROHIBITION_CONSTRAINT;
    }
    return STATEMENT_INTENTS.COMMERCIAL_CLAIM;
  }

  // Affirmative commercial promises or explicit mandatory fee figures are ALWAYS COMMERCIAL_CLAIM,
  // regardless of which section they appear in (including buyerPersonas.objections!).
  if (
    EXPLICIT_MANDATORY_FEE_RX.test(s)
    || NO_EXTRA_FEES_CLAIM_RX.test(s)
    || PROHIBITED_GUARANTEE_RX.test(s)
    || BEST_PRICE_CLAIM_RX.test(s)
  ) {
    return STATEMENT_INTENTS.COMMERCIAL_CLAIM;
  }

  // Neutral buyer questions
  if (/\?\s*$/.test(s) || /(есть\s+ли|существуют\s+ли|оё\s+.+\s+ҳаст|вопрос\p{L}*|савол)/iu.test(s)) {
    return STATEMENT_INTENTS.BUYER_QUESTION;
  }

  // Neutral buyer concerns / fears / doubts
  if (/(опасен\p{L}*|сомнен\p{L}*|страх\p{L}*|боязн\p{L}*|беспокойств\p{L}*|переживан\p{L}*|шубҳа|тарс|нигарон)/iu.test(s)) {
    return STATEMENT_INTENTS.BUYER_CONCERN;
  }

  // Short/neutral buyer objections inside buyerPersonas[].objections (e.g., "Скрытые платежи", "Пардохтҳои пинҳонӣ")
  if (sectionRole === 'BUYER_OBJECTION') {
    return STATEMENT_INTENTS.BUYER_OBJECTION;
  }

  // Manager verification / clarification guidance or internal commercial constraint notes
  if (
    (sectionRole === 'MANAGER_GUIDANCE' || sectionRole === 'COMMERCIAL_CONSTRAINT')
    && /(уточн\p{L}*|провер\p{L}*|выясн\p{L}*|узна\p{L}*|не\s+использовать|не\s+придумывать|запрещен|дақиқ\s+кард|санҷид)/iu.test(s)
  ) {
    return STATEMENT_INTENTS.MANAGER_GUIDANCE;
  }

  if (NEUTRAL_OBJECTION_OR_QUESTION_RX.test(s)) {
    return STATEMENT_INTENTS.BUYER_CONCERN;
  }

  return STATEMENT_INTENTS.COMMERCIAL_CLAIM;
}

function collectCategorizedStrategySegments(strategy) {
  const segments = [];
  const add = (sectionRole, jsonPath, text) => {
    if (!text) return;
    for (const sentence of splitIntoSentences(text)) {
      segments.push({ sectionRole, jsonPath, text: sentence, intent: classifyStatementIntent(sentence, sectionRole) });
    }
  };

  const pa = strategy?.productAnalysis;
  if (pa) {
    add('AD_COPY', 'productAnalysis.projectName', pa.projectName);
    (pa.verifiedFacts || []).forEach((t, i) => add('AD_COPY', `productAnalysis.verifiedFacts[${i}]`, t));
    (pa.uniqueSellingPoints || []).forEach((t, i) => add('AD_COPY', `productAnalysis.uniqueSellingPoints[${i}]`, t));
    (pa.commercialConstraints || []).forEach((t, i) => add('COMMERCIAL_CONSTRAINT', `productAnalysis.commercialConstraints[${i}]`, t));
  }
  (strategy?.buyerPersonas || []).forEach((p, i) => {
    add('BUYER_PERSONA', `buyerPersonas[${i}].name`, p.name);
    add('BUYER_PERSONA', `buyerPersonas[${i}].need`, p.need);
    (p.motivations || []).forEach((t, j) => add('BUYER_PERSONA', `buyerPersonas[${i}].motivations[${j}]`, t));
    (p.objections || []).forEach((t, j) => add('BUYER_OBJECTION', `buyerPersonas[${i}].objections[${j}]`, t));
  });
  if (strategy?.recommendedGeography?.notes) add('TARGETING', 'recommendedGeography.notes', strategy.recommendedGeography.notes);
  if (strategy?.audienceSettings) {
    add('TARGETING', 'audienceSettings.ageRange', strategy.audienceSettings.ageRange);
    add('TARGETING', 'audienceSettings.gender', strategy.audienceSettings.gender);
    (strategy.audienceSettings.interests || []).forEach((t, i) => add('TARGETING', `audienceSettings.interests[${i}]`, t));
    (strategy.audienceSettings.exclusions || []).forEach((t, i) => add('TARGETING', `audienceSettings.exclusions[${i}]`, t));
    add('TARGETING', 'audienceSettings.complianceNote', strategy.audienceSettings.complianceNote);
  }
  (strategy?.campaignStructure?.adSets || []).forEach((a, i) => {
    add('TARGETING', `campaignStructure.adSets[${i}].name`, a.name);
    add('TARGETING', `campaignStructure.adSets[${i}].audienceFocus`, a.audienceFocus);
    (a.ads || []).forEach((t, j) => add('AD_COPY', `campaignStructure.adSets[${i}].ads[${j}]`, t));
  });
  (strategy?.creativeConcepts || []).forEach((c, i) => {
    add('AD_COPY', `creativeConcepts[${i}].title`, c.title);
    add('AD_COPY', `creativeConcepts[${i}].angle`, c.angle);
    add('AD_COPY', `creativeConcepts[${i}].visualHook`, c.visualHook);
    add('AD_COPY', `creativeConcepts[${i}].targetSegment`, c.targetSegment);
  });
  (strategy?.adCopies || []).forEach((c, i) => {
    add('AD_COPY', `adCopies[${i}].headline`, c.headline);
    add('AD_COPY', `adCopies[${i}].primaryText`, c.primaryText);
    add('AD_COPY', `adCopies[${i}].description`, c.description);
    add('AD_COPY', `adCopies[${i}].cta`, c.cta);
  });
  (strategy?.videoScripts || []).forEach((v, i) => {
    add('AD_COPY', `videoScripts[${i}].title`, v.title);
    add('AD_COPY', `videoScripts[${i}].hook`, v.hook);
    add('AD_COPY', `videoScripts[${i}].body`, v.body);
    add('AD_COPY', `videoScripts[${i}].offerCallout`, v.offerCallout);
    add('AD_COPY', `videoScripts[${i}].cta`, v.cta);
  });
  (strategy?.visualRecommendations || []).forEach((vr, i) => {
    add('AD_COPY', `visualRecommendations[${i}].format`, vr.format);
    add('AD_COPY', `visualRecommendations[${i}].guidance`, vr.guidance);
  });
  if (strategy?.leadForm) {
    add('AD_COPY', 'leadForm.formName', strategy.leadForm.formName);
    add('AD_COPY', 'leadForm.introTitle', strategy.leadForm.introTitle);
    add('AD_COPY', 'leadForm.introBody', strategy.leadForm.introBody);
    (strategy.leadForm.qualifyingQuestions || []).forEach((t, i) => add('BUYER_QUESTION', `leadForm.qualifyingQuestions[${i}]`, t));
    add('AD_COPY', 'leadForm.thankYouHeadline', strategy.leadForm.thankYouHeadline);
    add('AD_COPY', 'leadForm.thankYouCta', strategy.leadForm.thankYouCta);
  }
  if (strategy?.leadHandlingPlan) {
    (strategy.leadHandlingPlan.steps || []).forEach((t, i) => add('MANAGER_GUIDANCE', `leadHandlingPlan.steps[${i}]`, t));
  }
  (strategy?.optimizationPlan || []).forEach((o, i) => {
    add('MANAGER_GUIDANCE', `optimizationPlan[${i}].checkpoint`, o.checkpoint);
    add('MANAGER_GUIDANCE', `optimizationPlan[${i}].action`, o.action);
    add('MANAGER_GUIDANCE', `optimizationPlan[${i}].triggerCondition`, o.triggerCondition);
  });
  (strategy?.manualLaunchGuide || []).forEach((t, i) => add('MANAGER_GUIDANCE', `manualLaunchGuide[${i}]`, t));

  return segments;
}

/**
 * Evaluates whether categorized strategy segments contain an affirmative unverified fee claim
 * while allowing structured BUYER_OBJECTION / BUYER_CONCERN / BUYER_QUESTION / MANAGER_GUIDANCE.
 */
function findUnverifiedAffirmativeFeeClaim(segments) {
  for (const seg of segments) {
    if (!UNVERIFIED_FEE_RX.test(seg.text)) continue;
    if (seg.intent === STATEMENT_INTENTS.COMMERCIAL_CLAIM) {
      return { jsonPath: seg.jsonPath, matchedSnippet: seg.text.slice(0, 160) };
    }
  }
  return null;
}

const INSTALLMENT_MENTION_RX = /(рассрочк|пардохти\s+қисм\s+ба\s+қисм|(?:36|40)\s*(?:мес|моҳ))/iu;
const FULL_PAYMENT_MENTION_RX = /(100\s*(?:%|фоиз)|полн\p{L}*\s+оплат|пардохти\s+пурра|full\s+payment)/iu;
const PRICE_PER_M2_RX = /(?:\$\s*)?(\d{3,4})(?:[.,]\d{2})?\s*(?:USD|доллар(?:и\s+има|\p{L}*)?)?\s*(?:\/\s*м²|за\s+1?\s*м²|барои\s+1?\s*м²)/iu;

/**
 * Verifies that AI copy never advertises a 100% FULL_PAYMENT price/m² as an installment rate
 * and never mixes (downPaymentPct, installmentMonths, pricePerM2) across different tariff plans.
 */
function checkPaymentPlanIntegrity(fullText, paymentPlans = []) {
  if (!Array.isArray(paymentPlans) || paymentPlans.length === 0) return [];
  const issues = [];
  const fullPlans = paymentPlans.filter(p => p.paymentType === 'FULL_PAYMENT');
  const fullPricesMajor = new Set(fullPlans.map(p => Math.round(p.pricePerM2Minor / 100)));
  const installmentPricesMajor = new Set(
    paymentPlans.filter(p => p.paymentType === 'INSTALLMENT').map(p => Math.round(p.pricePerM2Minor / 100)),
  );
  const sentences = splitIntoSentences(fullText);

  for (const s of sentences) {
    const pm2Match = s.match(PRICE_PER_M2_RX);
    if (!pm2Match) continue;
    const priceMajor = Number(pm2Match[1]);

    // Rule A: Never advertise a FULL_PAYMENT-only price/m² (e.g. 550 USD/м²) as an installment price
    if (fullPricesMajor.has(priceMajor) && !installmentPricesMajor.has(priceMajor)) {
      if (INSTALLMENT_MENTION_RX.test(s) && !FULL_PAYMENT_MENTION_RX.test(s)) {
        issues.push({
          code: 'MARKETING_AI_FULL_PAYMENT_AS_INSTALLMENT',
          category: 'PAYMENT_PLAN_INTEGRITY',
          message: `Запрещено рекламировать цену полной оплаты (${priceMajor} USD/м²) как цену квартиры в рассрочку.`,
        });
        break;
      }
    }

    // Rule B: Never mix (downPaymentPct, installmentMonths, pricePerM2) across different tariff plans
    const dpMatches = [...s.matchAll(/(\d{1,3})\s*(?:%|фоиз)/giu)].map(m => Number(m[1]));
    const monthMatches = [...s.matchAll(/(\d{2})\s*(?:мес(?:яц\p{L}*|\.)?|моҳ)/giu)].map(m => Number(m[1]));
    const relevantMonths = monthMatches.filter(m => paymentPlans.some(p => p.installmentMonths === m));

    if (dpMatches.length === 1 && relevantMonths.length === 1) {
      const dp = dpMatches[0];
      const months = relevantMonths[0];
      const exactMatch = paymentPlans.some(p =>
        p.paymentType === 'INSTALLMENT'
        && p.downPaymentPct === dp
        && p.installmentMonths === months
        && Math.round(p.pricePerM2Minor / 100) === priceMajor,
      );
      if (!exactMatch) {
        issues.push({
          code: 'MARKETING_AI_MIXED_PAYMENT_PLANS',
          category: 'PAYMENT_PLAN_INTEGRITY',
          message: `Смешение условий разных тарифных планов: комбинация ПВ ${dp}%, срок ${months} мес. и цена ${priceMajor} USD/м² отсутствует в утверждённой таблице CRM.`,
        });
        break;
      }
    }
  }
  return issues;
}

function extractInstallmentMonths(text) {
  const nums = new Set();
  const rx = /(\d{1,3})\s*(?:мес(?:яц\w*|\.)?|моҳ|months?)/gi;
  let m;
  while ((m = rx.exec(text)) !== null) {
    nums.add(Number(m[1]));
  }
  return nums;
}

/**
 * Pure audit of a strategy against verified CRM commercialContext, Tajik glossary,
 * bilingual consistency, Meta non-discriminatory targeting, and TOZON budget rules.
 * Does NOT throw — returns structured verificationReport so it can be stored on the
 * strategy AND enforced before approval/export.
 */
export function auditStrategyCommercialTruth(strategy, { request, commercialContext, metaStatsSummary = null, externalFactsRegistry = null } = {}) {
  const blockingIssues = [];
  const warnings = [];

  const { normalized } = normalizeCommercialContextForAi(commercialContext, request);
  const catalog = buildCommercialFactCatalog(commercialContext, request);
  const projectCurrency = normalized.currency;
  const fullText = collectAllStrategyText(strategy);
  const categorizedSegments = collectCategorizedStrategySegments(strategy);

  // 0. Structured CommercialFactCatalog reference validation (M03.7 §4 & §6)
  const allSelectedTariffIds = [
    ...(strategy?.selectedTariffIds || []),
    ...(strategy?.adCopies || []).flatMap(c => c.selectedTariffIds || []),
  ];
  const allSelectedFactIds = [
    ...(strategy?.selectedFactIds || []),
    ...(strategy?.adCopies || []).flatMap(c => c.selectedFactIds || []),
  ];
  if (allSelectedTariffIds.length > 0 || allSelectedFactIds.length > 0) {
    const refCheck = validateFactReferences({
      selectedTariffIds: allSelectedTariffIds,
      selectedFactIds: allSelectedFactIds,
      catalog,
      expectedProjectId: commercialContext.project.id,
      externalFactsRegistry,
    });
    for (const issue of refCheck.issues) {
      blockingIssues.push(issue);
    }
  }

  // 1. Prohibited financial guarantees
  if (PROHIBITED_GUARANTEE_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_TRUTH_VIOLATION',
      category: 'FINANCIAL_GUARANTEE',
      message: 'Обнаружены запрещённые финансовые гарантии доходности («100% прибыль», «без рисков»).',
    });
  }

  // 2. Structured contextual unverified extra fees check (M03.6 §5 + M03.7 §9)
  const feeClaimHit = findUnverifiedAffirmativeFeeClaim(categorizedSegments);
  if (feeClaimHit) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNVERIFIED_FEES',
      category: 'EXTRA_FEES',
      jsonPath: feeClaimHit.jsonPath,
      matchedSnippet: feeClaimHit.matchedSnippet,
      message: 'Обнаружены неподтверждённые утверждения о комиссиях или дополнительных сборах.',
    });
  }

  // 3. Currency accuracy check (block USD -> TJS/сомони/RUB/EUR swap without verified FX rate)
  if (projectCurrency === 'USD' && FOREIGN_CURRENCY_FOR_USD_RX.test(fullText)) {
    const match = fullText.match(FOREIGN_CURRENCY_FOR_USD_RX);
    blockingIssues.push({
      code: 'MARKETING_AI_CURRENCY_MISMATCH',
      category: 'CURRENCY',
      message: `Обнаружена недопустимая подмена валюты («${match?.[0]?.trim()}») при подтверждённой валюте проекта USD без верифицированного курса конвертации.`,
    });
  }

  // 4. 100x minor-unit inflation check (e.g., 350000 minor USD rendered as 350 000 instead of 3500.00 USD)
  const rawMinorValues = new Set();
  for (const d of (commercialContext?.verifiedDiscounts || [])) {
    if (Number.isInteger(d.discountMinor) && d.discountMinor >= 10000) rawMinorValues.add(d.discountMinor);
  }
  for (const u of (commercialContext?.selectedUnits || [])) {
    if (Number.isInteger(u.totalPriceMinor) && u.totalPriceMinor >= 100000) rawMinorValues.add(u.totalPriceMinor);
    if (Number.isInteger(u.pricePerM2Minor) && u.pricePerM2Minor >= 10000) rawMinorValues.add(u.pricePerM2Minor);
  }
  const maxUnitPriceMajor = commercialContext?.summary?.maxPriceMinor
    ? commercialContext.summary.maxPriceMinor / 100
    : null;

  const mentionedAmounts = extractMonetaryValues(fullText);
  for (const item of mentionedAmounts) {
    if (rawMinorValues.has(Math.round(item.value))) {
      blockingIssues.push({
        code: 'MARKETING_AI_AMOUNT_DISTORTION',
        category: 'AMOUNT_DISTORTION_100X',
        message: `Обнаружено 100-кратное искажение денежной суммы («${item.raw}» совпадает с необработанным значением в minor units).`,
      });
      break;
    }
    if (maxUnitPriceMajor && item.value > maxUnitPriceMajor * 1.5) {
      blockingIssues.push({
        code: 'MARKETING_AI_AMOUNT_DISTORTION',
        category: 'AMOUNT_OUT_OF_RANGE',
        message: `Указанная сумма «${item.raw}» превышает максимальную подтверждённую стоимость квартиры (${maxUnitPriceMajor.toFixed(2)} ${projectCurrency}).`,
      });
      break;
    }
  }

  // 5. Unconfirmed discounts check
  const hasVerifiedDiscounts = Boolean(commercialContext?.summary?.hasVerifiedDiscounts);
  const copyAndOfferText = [
    ...(strategy?.adCopies || []).map(c => `${c.headline} ${c.primaryText} ${c.description}`),
    ...(strategy?.videoScripts || []).map(v => `${v.hook} ${v.body} ${v.offerCallout}`),
    ...(strategy?.creativeConcepts || []).map(c => `${c.title} ${c.angle}`),
  ].join(' ');

  if (!hasVerifiedDiscounts && DISCOUNT_CLAIM_RX.test(copyAndOfferText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_HALLUCINATED_DISCOUNT',
      category: 'DISCOUNT',
      message: 'Ответ ИИ отклонён: модель упомянула неподтверждённую скидку, отсутствующую в CRM.',
    });
  }

  // 6. Unconfirmed interest-free / zero-markup / no-extra-fees / promo / virtual-tour claims (M03.4 §4 + M03.7 §4)
  if (!normalized.installmentTerms?.isInterestFreeVerified) {
    const offendingInterestFreeSeg = categorizedSegments.find(
      seg => INTEREST_FREE_CLAIM_RX.test(seg.text) && seg.intent === STATEMENT_INTENTS.COMMERCIAL_CLAIM,
    );
    if (offendingInterestFreeSeg) {
      blockingIssues.push({
        code: 'MARKETING_AI_UNCONFIRMED_INTEREST_FREE',
        category: 'INTEREST_FREE',
        jsonPath: offendingInterestFreeSeg.jsonPath,
        matchedSnippet: offendingInterestFreeSeg.text.slice(0, 160),
        message: 'Обнаружено неподтверждённое обещание беспроцентной рассрочки («без процентов» / «бе фоиз» / «бидуни фоиз»), не подтверждённое в CRM.',
      });
    }
  }

  if (!normalized.installmentTerms?.isInterestFreeVerified) {
    const offendingZeroMarkupSeg = categorizedSegments.find(
      seg => ZERO_MARKUP_CLAIM_RX.test(seg.text) && seg.intent === STATEMENT_INTENTS.COMMERCIAL_CLAIM,
    );
    if (offendingZeroMarkupSeg) {
      blockingIssues.push({
        code: 'MARKETING_AI_UNCONFIRMED_ZERO_MARKUP',
        category: 'ZERO_MARKUP',
        jsonPath: offendingZeroMarkupSeg.jsonPath,
        matchedSnippet: offendingZeroMarkupSeg.text.slice(0, 160),
        message: 'Обнаружено неподтверждённое утверждение «без наценки / без переплат», не подтверждённое в CRM.',
      });
    }
  }

  const noExtraFeesVerified = Boolean(commercialContext?.installmentTerms?.noExtraFeesVerified === true);
  if (!noExtraFeesVerified) {
    const offendingNoExtraSeg = categorizedSegments.find(
      seg => NO_EXTRA_FEES_CLAIM_RX.test(seg.text) && seg.intent === STATEMENT_INTENTS.COMMERCIAL_CLAIM,
    );
    if (offendingNoExtraSeg) {
      blockingIssues.push({
        code: 'MARKETING_AI_UNCONFIRMED_NO_EXTRA_FEES',
        category: 'NO_EXTRA_FEES',
        jsonPath: offendingNoExtraSeg.jsonPath,
        matchedSnippet: offendingNoExtraSeg.text.slice(0, 160),
        message: 'Обнаружено неподтверждённое утверждение «без дополнительных платежей / комиссий» — отсутствует подтверждение в CRM.',
      });
    }
  }

  // Strict structured family-discount verification (M03.5 §4):
  // A plain $3,500 discount does NOT confirm a family discount; requires explicit familyDiscountVerified === true.
  const hasVerifiedFamilyDiscount = hasVerifiedDiscounts
    && (commercialContext?.verifiedDiscounts || []).some(d => d.familyDiscountVerified === true);
  if (!hasVerifiedFamilyDiscount && FAMILY_DISCOUNT_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNCONFIRMED_FAMILY_DISCOUNT',
      category: 'DISCOUNT_CONDITION',
      message: 'Обнаружено неподтверждённое упоминание «семейная скидка / тахфифи оилавӣ» — отдельное подтверждённое условие семейной скидки отсутствует в CRM.',
    });
  }

  const hasVerifiedDownPaymentDiscount = hasVerifiedDiscounts
    && (commercialContext?.verifiedDiscounts || []).some(
      d => d.downPaymentDiscountVerified === true || d.discountType === 'DOWN_PAYMENT',
    );
  if (!hasVerifiedDownPaymentDiscount && DOWNPAYMENT_DISCOUNT_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNCONFIRMED_DOWNPAYMENT_DISCOUNT',
      category: 'DISCOUNT_CONDITION',
      message: 'Обнаружено неподтверждённое упоминание «скидка при первоначальном взносе» — такое условие отсутствует в CRM.',
    });
  }

  if (BEST_PRICE_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNVERIFIED_SUPERLATIVE',
      category: 'SUPERLATIVE',
      message: 'Запрещено использовать неподтверждённые превосходные утверждения («лучшая цена» / «нархи беҳтарин»).',
    });
  }

  if (!commercialContext?.summary?.limitedInventoryVerified && SCARCITY_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNCONFIRMED_SCARCITY',
      category: 'SCARCITY',
      message: 'Запрещено заявлять «ограниченное количество квартир» без подтверждённого флага в CRM.',
    });
  }

  if (!commercialContext?.summary?.promoDeadlineVerified && URGENCY_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNCONFIRMED_URGENCY',
      category: 'URGENCY',
      message: 'Запрещено заявлять срочное окончание акции без подтверждённой даты окончания в CRM.',
    });
  }

  const hasVerifiedVirtualTour = (commercialContext?.availableAssets || []).some(a => a?.type === 'TOUR_360');
  if (!hasVerifiedVirtualTour && VIRTUAL_TOUR_CLAIM_RX.test(fullText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_UNCONFIRMED_VIRTUAL_TOUR',
      category: 'VISUAL_ASSET',
      message: 'Упомянут виртуальный тур (360° / сайри маҷозӣ), но в материалах CRM по выбранному объекту отсутствует TOUR_360.',
    });
  }

  // 7. Invented apartment numbers check
  const allowedUnitNumbers = new Set(
    (commercialContext?.selectedUnits || []).map(u => String(u.unitNumber || '').toUpperCase()),
  );
  if (allowedUnitNumbers.size > 0) {
    let unitMatch;
    const rx = new RegExp(UNIT_NUMBER_RX.source, 'g');
    const inventedUnits = new Set();
    while ((unitMatch = rx.exec(fullText)) !== null) {
      const candidate = unitMatch[1].toUpperCase();
      if (!allowedUnitNumbers.has(candidate)) {
        inventedUnits.add(candidate);
      }
    }
    if (inventedUnits.size > 0) {
      blockingIssues.push({
        code: 'MARKETING_AI_INVENTED_UNIT',
        category: 'UNIT_NUMBER',
        message: `Обнаружены выдуманные или невыбранные номера квартир: ${[...inventedUnits].join(', ')}.`,
      });
    }
  }

  // 7b. Payment plan tariff integrity check (M03.5 Addendum: no 550 USD/m2 as installment, no cross-plan mixing)
  const planIssues = checkPaymentPlanIntegrity(fullText, commercialContext?.paymentPlans || []);
  for (const pi of planIssues) {
    blockingIssues.push(pi);
  }

  // 8. Tajik terminology distortions check (regression guard from M03.2 + M03.3 + M03.4 + M03.7 §8)
  const tgOnlyText = collectLanguageText(strategy, 'tg');
  const ruOnlyText = collectLanguageText(strategy, 'ru');
  const detectedTajikDistortions = [];
  for (const dist of (TAJIK_GLOSSARY.forbiddenDistortions || [])) {
    const distRx = new RegExp(dist.pattern, 'iu');
    const targetText = dist.tgOnly ? tgOnlyText : fullText;
    if (distRx.test(targetText)) {
      detectedTajikDistortions.push(dist);
      blockingIssues.push({
        code: 'MARKETING_AI_TAJIK_DISTORTION',
        category: 'TAJIK_LANGUAGE',
        message: `Обнаружена недопустимая таджикская формулировка «${dist.badExample}» (использовать: «${dist.correctTerm}»). ${dist.reason}`,
      });
    }
  }

  // 8b. Russian city spelling check (M03.7 §8: "Худжанд", "в Худжанде", never "Хужанд" / "в Хужанде")
  if (/(?<![\p{L}])хужанд[\p{L}]*/iu.test(ruOnlyText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_RU_SPELLING_ERROR',
      category: 'RUSSIAN_LANGUAGE',
      message: 'Орфографическая ошибка в русском тексте: «Хужанд» / «в Хужанде» (правильно: «Худжанд» / «в Худжанде»).',
    });
  }

  // 9. Bilingual RU vs TG financial consistency check
  const requestedLangs = request?.languages || ['ru', 'tg'];
  if (requestedLangs.includes('ru') && requestedLangs.includes('tg')) {
    const ruText = collectLanguageText(strategy, 'ru');
    const tgText = collectLanguageText(strategy, 'tg');

    // Currency mismatch between RU and TG
    if (USD_CURRENCY_RX.test(ruText) && FOREIGN_CURRENCY_FOR_USD_RX.test(tgText)) {
      blockingIssues.push({
        code: 'MARKETING_AI_BILINGUAL_MISMATCH',
        category: 'BILINGUAL_CONSISTENCY',
        message: 'Расхождение валют между русской (USD) и таджикской (TJS/сомони) версиями объявлений.',
      });
    }

    // Installment months consistency
    const ruMonths = extractInstallmentMonths(ruText);
    const tgMonths = extractInstallmentMonths(tgText);
    if (ruMonths.size > 0 && tgMonths.size > 0) {
      const ruList = [...ruMonths].sort((a, b) => a - b).join(',');
      const tgList = [...tgMonths].sort((a, b) => a - b).join(',');
      if (ruList !== tgList) {
        blockingIssues.push({
          code: 'MARKETING_AI_BILINGUAL_MISMATCH',
          category: 'BILINGUAL_CONSISTENCY',
          message: `Расхождение срока рассрочки между RU (${ruList} мес.) и TG (${tgList} моҳ).`,
        });
      }
    }

    // Down payment % consistency
    const ruPcts = extractPercentages(ruText);
    const tgPcts = extractPercentages(tgText);
    if (ruPcts.size > 0 && tgPcts.size > 0) {
      const ruPctList = [...ruPcts].sort((a, b) => a - b).join(',');
      const tgPctList = [...tgPcts].sort((a, b) => a - b).join(',');
      if (ruPctList !== tgPctList) {
        blockingIssues.push({
          code: 'MARKETING_AI_BILINGUAL_MISMATCH',
          category: 'BILINGUAL_CONSISTENCY',
          message: `Расхождение процентов первоначального взноса между RU (${ruPctList}%) и TG (${tgPctList}%).`,
        });
      }
    }

    // Monetary values consistency when both RU and TG cite explicit amounts
    const ruVals = [...new Set(extractMonetaryValues(ruText).map(v => Math.round(v.value)))].sort((a, b) => a - b);
    const tgVals = [...new Set(extractMonetaryValues(tgText).map(v => Math.round(v.value)))].sort((a, b) => a - b);
    if (ruVals.length > 0 && tgVals.length > 0 && ruVals.join(',') !== tgVals.join(',')) {
      blockingIssues.push({
        code: 'MARKETING_AI_BILINGUAL_MISMATCH',
        category: 'BILINGUAL_CONSISTENCY',
        message: `Расхождение денежных сумм между русской (${ruVals.join(', ')}) и таджикской (${tgVals.join(', ')}) версиями.`,
      });
    }
  }

  // 10. Non-discriminatory Meta targeting separation check (M03.3 §5)
  const audienceText = strategy?.audienceSettings
    ? `${strategy.audienceSettings.ageRange || ''} ${strategy.audienceSettings.gender || ''} ${(strategy.audienceSettings.interests || []).join(' ')} ${(strategy.audienceSettings.exclusions || []).join(' ')}`
    : '';
  if (DISCRIMINATORY_TARGETING_RX.test(audienceText)) {
    blockingIssues.push({
      code: 'MARKETING_AI_DISCRIMINATORY_TARGETING',
      category: 'AD_POLICY',
      message: 'Настройки аудитории Meta содержат дискриминационные критерии. Описание потребностей покупателей должно быть отделено от параметров таргетинга.',
    });
  }

  // 11. TOZON Media-planning & small-budget validation
  const budgetStrategyReport = validateBudgetStrategy(strategy, { request, metaStatsSummary });
  for (const bi of budgetStrategyReport.issues) {
    blockingIssues.push({
      code: bi.code,
      category: 'MEDIA_PLANNING',
      message: bi.message,
    });
  }
  for (const bw of budgetStrategyReport.warnings) {
    warnings.push({
      code: bw.code,
      category: 'MEDIA_PLANNING',
      message: bw.message,
    });
  }

  return {
    validatorVersion: VALIDATOR_VERSION,
    factCatalogVersion: FACT_CATALOG_VERSION,
    rendererVersion: RENDERER_VERSION,
    glossaryVersion: TAJIK_GLOSSARY_VERSION,
    budgetValidatorVersion: budgetStrategyReport.validatorVersion,
    checkedAt: new Date().toISOString(),
    passed: blockingIssues.length === 0,
    blockingIssues,
    warnings,
    tajikGlossaryChecked: requestedLangs.includes('tg'),
    tajikHumanReviewRequired: requestedLangs.includes('tg'),
    tajikDistortionsCount: detectedTajikDistortions.length,
    budgetStrategyReport,
  };
}

/**
 * Post-generation commercial truthfulness verifier & deterministic math enforcer (M03.1 §5 + M03.3 §2-§5).
 * 1. Substitutes any verified `{{FACT_ID}}` tokens with exact server-formatted values.
 * 2. Deterministically recalculates all budgets, mediaPlan rows, budgetAllocation amounts,
 *    and forecast scenarios on the backend (never trusting LLM arithmetic).
 * 3. Runs full `auditStrategyCommercialTruth` and blocks invalid commercial claims.
 */
export function verifyAndEnforceStrategyTruth(
  rawStrategy,
  { request, commercialContext, metaStatsSummary = null, throwOnHardViolation = true } = {},
) {
  const { factMap } = normalizeCommercialContextForAi(commercialContext, request);
  const strategy = deepSubstituteFacts(rawStrategy, factMap);

  // Deterministic budget recalculation in integer minor units
  const durationDays = request.durationDays;
  const dailyBudgetMinor = request.budgetType === 'DAILY'
    ? request.budgetAmountMinor
    : Math.max(100, Math.round(request.budgetAmountMinor / durationDays));
  const totalBudgetMinor = request.budgetType === 'DAILY'
    ? request.budgetAmountMinor * durationDays
    : request.budgetAmountMinor;

  const isSmallTestBudget = totalBudgetMinor <= 10000 && durationDays <= 7;

  // Normalize budgetAllocation shares to sum strictly to 100% and amountMinor to totalBudgetMinor
  const rawAlloc = Array.isArray(strategy.budgetAllocation) && strategy.budgetAllocation.length >= 1
    ? strategy.budgetAllocation
    : (isSmallTestBudget
      ? [{ bucket: 'Единая тестовая группа объявлений (100% медиабюджет)', sharePct: 100, rationale: 'Концентрация тестового бюджета ≤ $100 на 1 AdSet с 2–3 креативами' }]
      : [
        { bucket: 'Тест креативов', sharePct: 40, rationale: 'Определение лучшей связки' },
        { bucket: 'Основной трафик', sharePct: 45, rationale: 'Сбор заявок' },
        { bucket: 'Ретаргетинг', sharePct: 15, rationale: 'Возврат аудитории' },
      ]);

  const rawSum = rawAlloc.reduce((s, b) => s + Math.max(1, Number(b.sharePct || 0)), 0);
  let remainingPct = 100;
  let remainingMinor = totalBudgetMinor;
  const budgetAllocation = rawAlloc.map((b, idx) => {
    const isLast = idx === rawAlloc.length - 1;
    const sharePct = isLast ? Math.max(1, remainingPct) : Math.max(1, Math.round((Math.max(1, Number(b.sharePct || 0)) / rawSum) * 100));
    const amountMinor = isLast ? Math.max(0, remainingMinor) : Math.round((totalBudgetMinor * sharePct) / 100);
    remainingPct -= sharePct;
    remainingMinor -= amountMinor;
    return { ...b, sharePct, amountMinor };
  });

  // Recalculate mediaPlan rows deterministically
  let remRowTotal = totalBudgetMinor;
  let remRowDaily = dailyBudgetMinor;
  const srcRows = Array.isArray(strategy.mediaPlan?.rows) && strategy.mediaPlan.rows.length > 0
    ? strategy.mediaPlan.rows
    : budgetAllocation.map((b, i) => ({ phase: `Фаза ${i + 1}`, adSetName: b.bucket, sharePct: b.sharePct, goal: b.rationale }));
  const rowPctSum = srcRows.reduce((s, r) => s + Math.max(1, Number(r.sharePct || 0)), 0);
  const rows = srcRows.map((r, idx) => {
    const isLast = idx === srcRows.length - 1;
    const sharePct = isLast
      ? Math.max(1, 100 - srcRows.slice(0, -1).reduce((s, x) => s + Math.max(1, Math.round((Math.max(1, Number(x.sharePct || 0)) / rowPctSum) * 100)), 0))
      : Math.max(1, Math.round((Math.max(1, Number(r.sharePct || 0)) / rowPctSum) * 100));
    const rowTotal = isLast ? Math.max(0, remRowTotal) : Math.round((totalBudgetMinor * sharePct) / 100);
    const rowDaily = isLast ? Math.max(0, remRowDaily) : Math.round((dailyBudgetMinor * sharePct) / 100);
    remRowTotal -= rowTotal;
    remRowDaily -= rowDaily;
    return {
      ...r,
      days: durationDays,
      sharePct,
      dailyBudgetMinor: rowDaily,
      totalBudgetMinor: rowTotal,
    };
  });

  // Deterministic forecast scenarios (always hypotheses, never LLM math!)
  const forecastScenarios = {
    disclaimer: strategy.isMock
      ? 'ВНИМАНИЕ: Все прогнозные сценарии рассчитаны детерминированно (MockAIProvider) и являются гипотезами, а не гарантией результата.'
      : 'ВНИМАНИЕ: Все прогнозные сценарии рассчитаны детерминированно на сервере на базе рыночных гипотез и НЕ гарантируют фактических результатов рекламы.',
    pessimistic: computeDeterministicScenario('Пессимистичный (гипотеза)', totalBudgetMinor, 550, 1.0, 5.0, 'CPM $5.50, Link CTR 1.0%, CR формы 5.0%'),
    base: computeDeterministicScenario('Базовый (гипотеза)', totalBudgetMinor, 400, 1.5, 8.0, 'CPM $4.00, Link CTR 1.5%, CR формы 8.0%'),
    optimistic: computeDeterministicScenario('Оптимистичный (гипотеза)', totalBudgetMinor, 320, 2.0, 11.0, 'CPM $3.20, Link CTR 2.0%, CR формы 11.0%'),
  };

  // Deterministic CommercialContentRenderer + public Tajik ad-copy formatting (M03.7 §7 + M03.5 §6)
  const catalog = buildCommercialFactCatalog(commercialContext, request);
  const formattedAdCopies = (strategy.adCopies || []).map((c) => {
    const hasStructuredRefs = (c.selectedTariffIds?.length || 0) > 0 || (c.selectedFactIds?.length || 0) > 0;
    let renderedCommercialBlock = c.renderedCommercialBlock;
    let primaryText = c.primaryText;

    if (hasStructuredRefs && !renderedCommercialBlock) {
      const refValidation = validateFactReferences({
        selectedTariffIds: c.selectedTariffIds || [],
        selectedFactIds: c.selectedFactIds || [],
        catalog,
        expectedProjectId: commercialContext.project.id,
      });
      if (refValidation.passed) {
        renderedCommercialBlock = renderCommercialBlock({
          catalog,
          selectedTariffIds: c.selectedTariffIds || [],
          selectedFactIds: c.selectedFactIds || [],
          language: c.language,
        });
        primaryText = composeCreativeWithCommercialBlock(
          c.primaryText,
          renderedCommercialBlock,
          c.commercialBlockOrder || 'AFTER_COPY',
        );
      }
    }

    if (c.language === 'tg') {
      return {
        ...c,
        headline: formatTajikPublicText(c.headline),
        primaryText: formatTajikPublicText(primaryText),
        description: formatTajikPublicText(c.description),
        ...(renderedCommercialBlock ? { renderedCommercialBlock } : {}),
      };
    }
    return {
      ...c,
      primaryText,
      ...(renderedCommercialBlock ? { renderedCommercialBlock } : {}),
    };
  });
  const formattedVideoScripts = (strategy.videoScripts || []).map(v => (
    v.language === 'tg'
      ? {
        ...v,
        title: formatTajikPublicText(v.title),
        hook: formatTajikPublicText(v.hook),
        body: formatTajikPublicText(v.body),
        offerCallout: formatTajikPublicText(v.offerCallout),
      }
      : v
  ));

  const enforcedStrategy = {
    ...strategy,
    adCopies: formattedAdCopies,
    videoScripts: formattedVideoScripts,
    productAnalysis: {
      ...strategy.productAnalysis,
      noInventedTermsVerified: true,
    },
    mediaPlan: {
      currency: commercialContext.project.currency || 'USD',
      budgetType: request.budgetType,
      dailyBudgetMinor,
      totalBudgetMinor,
      durationDays,
      rows,
    },
    budgetAllocation,
    forecastScenarios,
  };

  const verificationReport = auditStrategyCommercialTruth(enforcedStrategy, {
    request,
    commercialContext,
    metaStatsSummary,
  });

  if (throwOnHardViolation && !verificationReport.passed) {
    const primary = verificationReport.blockingIssues[0];
    throw new MarketingApiError(primary.message, {
      code: primary.code,
      statusCode: 502,
      details: { blockingIssues: verificationReport.blockingIssues },
    });
  }

  return {
    ...enforcedStrategy,
    verificationReport,
  };
}
