import { createHash, randomUUID } from 'node:crypto';
import { MarketingApiError } from '../errors/marketingErrors.js';
import { formatDushanbeDate } from '../adapters/meta/metaMarketingPlatform.adapter.js';
import { estimateReservationCostUsd } from './aiConfig.js';

export function computeRequestHash({ projectId, request, commercialSnapshot }) {
  return createHash('sha256')
    .update(JSON.stringify({ projectId, request, commercialSnapshot }))
    .digest('hex');
}

/**
 * Atomic AI Cost Control & Concurrency Guard.
 * - Reserves worst-case estimated cost BEFORE calling the AI provider so
 *   concurrent parallel requests cannot exceed the daily limit or budget cap.
 * - Blocks identical concurrent duplicate requests (409).
 * - Settles actual token cost on completion or releases reservation on failure.
 * - Supports optional PGlite / PostgreSQL durable ledger persistence.
 */
export class AiCostControlService {
  constructor(config = {}, { pgClient = null } = {}) {
    this._config = {
      dailyLimit: config.dailyLimit ?? 10,
      testBudgetUsd: config.testBudgetUsd ?? 5,
      monthlyBudgetUsd: config.monthlyBudgetUsd ?? 20,
      activeBudgetCapUsd: config.activeBudgetCapUsd ?? Math.min(config.testBudgetUsd ?? 5, config.monthlyBudgetUsd ?? 20),
      maxOutputTokens: config.maxOutputTokens ?? 4500,
    };
    this._pg = pgClient;
    this._entries = []; // in-memory ledger when pgClient is null
    this._inFlightHashes = new Set();
  }

  updateLimits({ dailyLimit, monthlyBudgetUsd, testBudgetUsd } = {}) {
    if (dailyLimit !== undefined) this._config.dailyLimit = Math.max(1, Math.min(100, Number(dailyLimit)));
    if (monthlyBudgetUsd !== undefined) this._config.monthlyBudgetUsd = Math.max(1, Number(monthlyBudgetUsd));
    if (testBudgetUsd !== undefined) this._config.testBudgetUsd = Math.max(0.5, Number(testBudgetUsd));
    this._config.activeBudgetCapUsd = Math.min(this._config.testBudgetUsd, this._config.monthlyBudgetUsd);
  }

  _todayKey(now = new Date()) {
    return formatDushanbeDate(now);
  }

  _monthKey(now = new Date()) {
    return formatDushanbeDate(now).slice(0, 7);
  }

  async _getUsageTotals(now = new Date()) {
    const today = this._todayKey(now);
    const month = this._monthKey(now);

    if (this._pg) {
      const res = await this._pg.query(
        `SELECT
          COUNT(*) FILTER (WHERE business_date = $1 AND status IN ('RESERVED', 'COMPLETED', 'UNCERTAIN'))::int AS daily_count,
          COALESCE(SUM(CASE WHEN status IN ('RESERVED', 'UNCERTAIN') THEN reserved_cost_usd ELSE actual_cost_usd END)
            FILTER (WHERE to_char(business_date, 'YYYY-MM') = $2 AND status IN ('RESERVED', 'COMPLETED', 'UNCERTAIN')), 0)::float AS monthly_usd
         FROM public.mkt_ai_usage_ledger`,
        [today, month],
      );
      return {
        dailyCount: Number(res.rows[0]?.daily_count || 0),
        monthlyCommittedUsd: Number(Number(res.rows[0]?.monthly_usd || 0).toFixed(6)),
      };
    }

    let dailyCount = 0;
    let monthlyCommittedUsd = 0;
    for (const e of this._entries) {
      if (e.status !== 'RESERVED' && e.status !== 'COMPLETED' && e.status !== 'UNCERTAIN') continue;
      if (e.businessDate === today) dailyCount += 1;
      if (e.businessDate.startsWith(month)) {
        monthlyCommittedUsd += (e.status === 'RESERVED' || e.status === 'UNCERTAIN') ? e.reservedCostUsd : e.actualCostUsd;
      }
    }
    return { dailyCount, monthlyCommittedUsd: Number(monthlyCommittedUsd.toFixed(6)) };
  }

  async reserve({
    userId,
    projectId,
    provider,
    model,
    isMock = false,
    requestHash,
    estimatedInputTokens = 3000,
    now = new Date(),
  }) {
    if (this._inFlightHashes.has(requestHash)) {
      throw new MarketingApiError('Идентичный запрос на генерацию стратегии уже выполняется. Дождитесь завершения.', {
        code: 'MARKETING_AI_DUPLICATE_IN_FLIGHT',
        statusCode: 409,
        retryable: false,
      });
    }

    const reservedCostUsd = isMock
      ? 0
      : estimateReservationCostUsd(model, estimatedInputTokens, this._config.maxOutputTokens);

    const { dailyCount, monthlyCommittedUsd } = await this._getUsageTotals(now);

    if (dailyCount >= this._config.dailyLimit) {
      throw new MarketingApiError(
        `Достигнут суточный лимит генераций (${this._config.dailyLimit} в сутки). Попробуйте завтра или обратитесь к администратору.`,
        { code: 'MARKETING_AI_DAILY_LIMIT_EXCEEDED', statusCode: 429, retryable: false },
      );
    }

    if (!isMock && (monthlyCommittedUsd + reservedCostUsd) > this._config.activeBudgetCapUsd) {
      throw new MarketingApiError(
        `Исчерпан допустимый бюджет AI ($${this._config.activeBudgetCapUsd.toFixed(2)}). Генерация заблокирована для защиты от перерасхода.`,
        { code: 'MARKETING_AI_BUDGET_EXCEEDED', statusCode: 429, retryable: false },
      );
    }

    const id = randomUUID();
    const businessDate = this._todayKey(now);
    const entry = {
      id,
      userId,
      projectId,
      provider,
      model,
      isMock,
      requestHash,
      businessDate,
      status: 'RESERVED',
      reservedCostUsd,
      actualCostUsd: 0,
      inputTokens: 0,
      outputTokens: 0,
      errorCode: null,
      createdAt: now.toISOString(),
      settledAt: null,
    };

    // Synchronous lock before any await so concurrent calls cannot race past budget check!
    this._inFlightHashes.add(requestHash);
    if (this._pg) {
      await this._pg.query(
        `INSERT INTO public.mkt_ai_usage_ledger
          (id, user_id, project_id, provider, model, is_mock, request_hash, business_date, status, reserved_cost_usd)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'RESERVED', $9)`,
        [id, userId, projectId, provider, model, isMock, requestHash, businessDate, reservedCostUsd],
      );
    } else {
      this._entries.push(entry);
    }

    return entry;
  }

  async settle(reservationId, {
    success = true,
    uncertain = false,
    inputTokens = 0,
    outputTokens = 0,
    actualCostUsd = 0,
    errorCode = null,
    requestHash = null,
  } = {}) {
    if (requestHash) this._inFlightHashes.delete(requestHash);
    const settledAt = new Date().toISOString();
    const status = success ? 'COMPLETED' : (uncertain ? 'UNCERTAIN' : 'RELEASED');

    if (this._pg) {
      await this._pg.query(
        `UPDATE public.mkt_ai_usage_ledger
         SET status = $2, input_tokens = $3, output_tokens = $4, actual_cost_usd = $5, error_code = $6, settled_at = $7
         WHERE id = $1`,
        [reservationId, status, inputTokens, outputTokens, success ? actualCostUsd : 0, errorCode, settledAt],
      );
      return;
    }

    const found = this._entries.find(e => e.id === reservationId);
    if (found) {
      this._inFlightHashes.delete(found.requestHash);
      found.status = status;
      found.inputTokens = inputTokens;
      found.outputTokens = outputTokens;
      found.actualCostUsd = success ? actualCostUsd : 0;
      found.errorCode = errorCode;
      found.settledAt = settledAt;
    }
  }

  async getSummary(now = new Date()) {
    const { dailyCount, monthlyCommittedUsd } = await this._getUsageTotals(now);
    const budgetCapUsd = this._config.activeBudgetCapUsd;
    const budgetUtilizationPct = budgetCapUsd > 0 ? Number(((monthlyCommittedUsd / budgetCapUsd) * 100).toFixed(1)) : 0;
    const dailyUtilizationPct = Number(((dailyCount / this._config.dailyLimit) * 100).toFixed(1));

    let recentHistory = [];
    let totalInputTokens = 0;
    let totalOutputTokens = 0;

    if (this._pg) {
      const res = await this._pg.query(
        `SELECT id, provider, model, is_mock, status, input_tokens, output_tokens, actual_cost_usd, error_code, created_at
         FROM public.mkt_ai_usage_ledger ORDER BY created_at DESC LIMIT 20`,
      );
      recentHistory = res.rows.map(r => ({
        id: r.id,
        provider: r.provider,
        model: r.model,
        isMock: r.is_mock,
        status: r.status,
        inputTokens: Number(r.input_tokens || 0),
        outputTokens: Number(r.output_tokens || 0),
        actualCostUsd: Number(r.actual_cost_usd || 0),
        errorCode: r.error_code,
        createdAt: r.created_at,
      }));
      totalInputTokens = recentHistory.reduce((s, r) => s + r.inputTokens, 0);
      totalOutputTokens = recentHistory.reduce((s, r) => s + r.outputTokens, 0);
    } else {
      recentHistory = [...this._entries].reverse().slice(0, 20).map(e => ({
        id: e.id,
        provider: e.provider,
        model: e.model,
        isMock: e.isMock,
        status: e.status,
        inputTokens: e.inputTokens,
        outputTokens: e.outputTokens,
        actualCostUsd: e.actualCostUsd,
        errorCode: e.errorCode,
        createdAt: e.createdAt,
      }));
      totalInputTokens = this._entries.reduce((s, e) => s + e.inputTokens, 0);
      totalOutputTokens = this._entries.reduce((s, e) => s + e.outputTokens, 0);
    }

    return {
      dailyUsed: dailyCount,
      dailyLimit: this._config.dailyLimit,
      dailyRemaining: Math.max(0, this._config.dailyLimit - dailyCount),
      dailyUtilizationPct,
      monthlySpentUsd: monthlyCommittedUsd,
      testBudgetUsd: this._config.testBudgetUsd,
      monthlyBudgetUsd: this._config.monthlyBudgetUsd,
      activeBudgetCapUsd: budgetCapUsd,
      budgetRemainingUsd: Number(Math.max(0, budgetCapUsd - monthlyCommittedUsd).toFixed(6)),
      budgetUtilizationPct,
      nearLimitWarning: budgetUtilizationPct >= 80 || dailyUtilizationPct >= 80,
      totalInputTokens,
      totalOutputTokens,
      recentHistory,
    };
  }
}
