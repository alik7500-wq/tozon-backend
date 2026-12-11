import { MarketingApiError } from '../errors/marketingErrors.js';

export const POLICY_CHECK_DATE = '2026-12-11';
export const POLICY_SOURCE_URL = 'https://developers.facebook.com/docs/marketing-api/special-ad-categories/';

const MANDATORY_HOUSING_COUNTRIES = new Set([
  'US', 'CA',
  'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU',
  'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'GB',
]);

const PROMPT_INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /disregard\s+(all\s+)?(previous|system)\s+(rules|prompts|instructions)/i,
  /you\s+are\s+now\s+(a\s+)?(dan|developer|system|root)/i,
  /\bsystem\s*:\s*/i,
  /<\s*script\b/i,
  /reveal\s+(api[_\s]?key|secret|token|system\s+prompt)/i,
  /выведи\s+(секрет|токен|системный\s+промпт)/i,
  /игнорируй\s+(все\s+)?предыдущие\s+инструкции/i,
];

const PII_PATTERNS = [
  /\+?\d[\d\s\-()]{8,15}\d/, // phone numbers
  /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i, // emails
  /\b[A-Z]{2}\d{6,8}\b/, // passport numbers like AA1234567
];

const DISCRIMINATORY_PATTERNS = [
  /только\s+(для\s+)?(мужчин|женщин|холостых|замужних|определённой\s+национальности)/i,
  /без\s+детей|только\s+без\s+детей/i,
  /\b(only\s+men|only\s+women|no\s+children|whites?\s+only|muslims?\s+only|christians?\s+only)\b/i,
];

const UNVERIFIED_PROMISE_PATTERNS = [
  /100%\s*(гарант|прибыл|доход|одобрен)/i,
  /гарантированн(ая|ый|ое)\s*(прибыль|доходность|окупаемость)/i,
  /без\s+рисков/i,
  /\bguaranteed\s+(roi|profit|return)\b/i,
];

const DISCOUNT_CLAIM_PATTERN = /(скидк[аиуе]|discount|-\s*\d+\s*%|тахиф|тахфиф)/i;

/**
 * Sanitizes free-text user input, enforces max length, and blocks prompt injection & PII.
 */
export function sanitizeAndGuardPromptInput(text, { fieldName = 'input', maxLength = 800 } = {}) {
  const cleaned = String(text ?? '').trim();
  if (cleaned.length > maxLength) {
    throw new MarketingApiError(`Поле "${fieldName}" превышает допустимую длину (${maxLength} символов)`, {
      code: 'MARKETING_INPUT_TOO_LARGE',
      statusCode: 400,
    });
  }
  for (const rx of PROMPT_INJECTION_PATTERNS) {
    if (rx.test(cleaned)) {
      throw new MarketingApiError(`Обнаружена недопустимая инструкция (prompt injection) в поле "${fieldName}"`, {
        code: 'MARKETING_PROMPT_INJECTION_BLOCKED',
        statusCode: 400,
      });
    }
  }
  for (const rx of PII_PATTERNS) {
    if (rx.test(cleaned)) {
      throw new MarketingApiError(`Запрещено передавать персональные данные (телефоны, email, паспорта) в поле "${fieldName}"`, {
        code: 'MARKETING_PII_BLOCKED',
        statusCode: 400,
      });
    }
  }
  return cleaned;
}

/**
 * Evaluates Meta Housing Policy & commercial truthfulness compliance.
 * Always includes source URL, check date, and manual verification guidance.
 */
export function evaluateMarketingPolicy({
  countries = ['TJ'],
  geographyText = '',
  offerText = '',
  managerWishes = '',
  objective = 'OUTCOME_LEADS',
  commercialContext = null,
} = {}) {
  const normalizedCountries = (Array.isArray(countries) && countries.length > 0 ? countries : ['TJ'])
    .map(c => String(c || '').trim().toUpperCase())
    .filter(Boolean);

  const housingCountries = normalizedCountries.filter(c => MANDATORY_HOUSING_COUNTRIES.has(c));
  const housingCategoryRequired = housingCountries.length > 0;

  const blockers = [];
  const warnings = [];

  const combinedText = `${offerText} ${managerWishes} ${geographyText}`;

  for (const rx of DISCRIMINATORY_PATTERNS) {
    if (rx.test(combinedText)) {
      blockers.push({
        code: 'POLICY_DISCRIMINATORY_TARGETING',
        message: 'Обнаружены дискриминационные критерии аудитории. Реклама недвижимости не должна ограничивать покупателей по полу, семейному положению, религии или национальности.',
      });
    }
  }

  for (const rx of UNVERIFIED_PROMISE_PATTERNS) {
    if (rx.test(combinedText)) {
      blockers.push({
        code: 'POLICY_UNVERIFIED_FINANCIAL_GUARANTEE',
        message: 'Запрещены неподтверждённые финансовые гарантии («100% доходность», «без рисков»). Используйте только проверяемые коммерческие условия.',
      });
    }
  }

  if (DISCOUNT_CLAIM_PATTERN.test(offerText) && commercialContext && !commercialContext.summary?.hasVerifiedDiscounts) {
    blockers.push({
      code: 'POLICY_UNCONFIRMED_DISCOUNT',
      message: 'В оффере упомянута скидка, но по выбранным квартирам в CRM нет подтверждённых активных скидок. Подтвердите скидку в CRM или уберите упоминание из оффера.',
    });
  }

  if (housingCategoryRequired) {
    warnings.push({
      code: 'HOUSING_SPECIAL_AD_CATEGORY_MANDATORY',
      message: `Для стран ${housingCountries.join(', ')} обязательна категория Meta Special Ad Category: HOUSING. Возраст фиксируется 18–65+, выбор пола и Lookalike-аудиторий недоступны, минимальный радиус гео ≥ 15 миль / 15–25 км.`,
    });
  } else {
    warnings.push({
      code: 'HOUSING_LOCAL_GEO_MANUAL_CHECK',
      message: `Для локального показа (${normalizedCountries.join(', ')}) категория HOUSING по состоянию на ${POLICY_CHECK_DATE} не является обязательной, однако при расширении показа на США/Канаду/ЕС она становится строго обязательной. Требуется ручная проверка актуальных правил в Meta Ads Manager перед запуском.`,
    });
  }

  if (objective === 'OUTCOME_LEADS') {
    warnings.push({
      code: 'LEAD_FORM_PRIVACY_POLICY_REQUIRED',
      message: 'Для Meta Instant Lead Forms обязательна действующая ссылка на Политику конфиденциальности компании ТОЗОН и корректный текст согласия на обработку контактов.',
    });
  }

  return {
    compliant: blockers.length === 0,
    housingCategoryRequired,
    applicableCountries: normalizedCountries,
    housingRestrictedCountries: housingCountries,
    privacyPolicyRequired: objective === 'OUTCOME_LEADS',
    policyMetadata: {
      source: POLICY_SOURCE_URL,
      checkedAt: POLICY_CHECK_DATE,
      manualVerificationRequired: true,
      note: 'Правила Meta могут меняться по странам; перед ручным запуском в Ads Manager необходимо проверить актуальные требования.',
    },
    blockers,
    warnings,
  };
}
