/**
 * Official OpenAI API standard-tier pricing (USD per 1,000,000 tokens).
 * Source: https://openai.com/api/pricing/ (verified 2026-12-11)
 * Structured Outputs and `store: false` carry $0 additional markup.
 */
export const OPENAI_MODEL_PRICING_USD_PER_1M = Object.freeze({
  'gpt-4.1-mini': Object.freeze({ inputUsd: 0.40, cachedInputUsd: 0.10, outputUsd: 1.60 }),
  'gpt-4o-mini': Object.freeze({ inputUsd: 0.15, cachedInputUsd: 0.075, outputUsd: 0.60 }),
  'gpt-5-mini': Object.freeze({ inputUsd: 0.25, cachedInputUsd: 0.025, outputUsd: 2.00 }),
  'gpt-4.1': Object.freeze({ inputUsd: 2.00, cachedInputUsd: 0.50, outputUsd: 8.00 }),
});

export const DEFAULT_OPENAI_MODEL = 'gpt-4.1-mini';

export function getModelPricing(model = DEFAULT_OPENAI_MODEL) {
  return OPENAI_MODEL_PRICING_USD_PER_1M[model] || OPENAI_MODEL_PRICING_USD_PER_1M[DEFAULT_OPENAI_MODEL];
}

export function calculateTokenCostUsd(model, inputTokens = 0, outputTokens = 0) {
  const p = getModelPricing(model);
  const inCost = (Math.max(0, Number(inputTokens)) / 1_000_000) * p.inputUsd;
  const outCost = (Math.max(0, Number(outputTokens)) / 1_000_000) * p.outputUsd;
  return Number((inCost + outCost).toFixed(6));
}

export function estimateReservationCostUsd(model, estimatedInputTokens = 3000, maxOutputTokens = 8000) {
  return calculateTokenCostUsd(model, estimatedInputTokens, maxOutputTokens);
}

/**
 * Resolves AI provider & cost-control configuration.
 * Live mode is strictly OFF by default (`MARKETING_AI_LIVE_ENABLED !== 'true'`).
 * Never logs or exposes `OPENAI_API_KEY`.
 */
export function resolveAiMarketingConfig(env = process.env) {
  const provider = String(env.MARKETING_AI_PROVIDER || 'mock').trim().toLowerCase() === 'openai'
    ? 'openai'
    : 'mock';
  const liveEnabled = String(env.MARKETING_AI_LIVE_ENABLED || 'false').trim().toLowerCase() === 'true';
  const apiKey = String(env.OPENAI_API_KEY || '').trim();
  const model = String(env.OPENAI_MODEL || DEFAULT_OPENAI_MODEL).trim() || DEFAULT_OPENAI_MODEL;

  const dailyLimit = Math.max(1, Math.min(100, Number(env.MARKETING_AI_DAILY_LIMIT || 10)));
  const testBudgetUsd = Math.max(0.05, Number(env.MARKETING_AI_TEST_BUDGET_USD || 5));
  const monthlyBudgetUsd = Math.max(1, Number(env.MARKETING_AI_MONTHLY_BUDGET_USD || 20));
  const maxOutputTokens = Math.max(1000, Math.min(16000, Number(env.MARKETING_AI_MAX_OUTPUT_TOKENS || 8000)));
  const maxInputChars = Math.max(2000, Math.min(30000, Number(env.MARKETING_AI_MAX_INPUT_CHARS || 16000)));
  const timeoutMs = Math.max(5000, Math.min(120000, Number(env.MARKETING_AI_TIMEOUT_MS || 90000)));

  return {
    provider,
    liveEnabled,
    hasApiKey: apiKey.length > 0,
    apiKey, // internal only — never return in API DTOs!
    model,
    dailyLimit,
    testBudgetUsd,
    monthlyBudgetUsd,
    activeBudgetCapUsd: Math.min(testBudgetUsd, monthlyBudgetUsd),
    maxOutputTokens,
    maxInputChars,
    timeoutMs,
  };
}
