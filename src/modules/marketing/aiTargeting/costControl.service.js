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
      maxOutputTokens: config.maxOutputTokens ?? 8000,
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
          COUNT(*) FILTER (WHERE business_date = $1 AND status IN ('RESERVED', 'COMPLETED', 'UNCERTAIN', 'TIMEOUT_UNCERTAIN', 'REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID'))::int AS daily_count,
          COALESCE(SUM(
            CASE
              WHEN status IN ('RESERVED', 'UNCERTAIN', 'TIMEOUT_UNCERTAIN') THEN reserved_cost_usd
              WHEN status IN ('REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID') THEN CASE WHEN actual_cost_usd > 0 THEN actual_cost_usd ELSE reserved_cost_usd END
              ELSE actual_cost_usd
            END
          ) FILTER (WHERE to_char(business_date, 'YYYY-MM') = $2 AND status IN ('RESERVED', 'COMPLETED', 'UNCERTAIN', 'TIMEOUT_UNCERTAIN', 'REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID')), 0)::float AS monthly_usd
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
    const countedStatuses = new Set(['RESERVED', 'COMPLETED', 'UNCERTAIN', 'TIMEOUT_UNCERTAIN', 'REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID']);
    const billedOrConservativeStatuses = new Set(['REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID']);
    for (const e of this._entries) {
      if (!countedStatuses.has(e.status)) continue;
      if (e.businessDate === today) dailyCount += 1;
      if (e.businessDate.startsWith(month)) {
        if (e.status === 'RESERVED' || e.status === 'UNCERTAIN' || e.status === 'TIMEOUT_UNCERTAIN') {
          monthlyCommittedUsd += e.reservedCostUsd;
        } else if (billedOrConservativeStatuses.has(e.status)) {
          monthlyCommittedUsd += e.actualCostUsd > 0 ? e.actualCostUsd : e.reservedCostUsd;
        } else {
          monthlyCommittedUsd += e.actualCostUsd;
        }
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
      cachedTokens: 0,
      requestId: null,
      latencyMs: null,
      generationOutcome: null,
      validationOutcome: null,
      rejectionReason: null,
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
    outcomeStatus = null,
    inputTokens = 0,
    outputTokens = 0,
    cachedTokens = 0,
    actualCostUsd = 0,
    requestId = null,
    latencyMs = null,
    generationOutcome = null,
    validationOutcome = null,
    rejectionReason = null,
    errorCode = null,
    requestHash = null,
  } = {}) {
    if (requestHash) this._inFlightHashes.delete(requestHash);
    const settledAt = new Date().toISOString();
    const status = outcomeStatus || (success ? 'COMPLETED' : (uncertain ? 'UNCERTAIN' : 'RELEASED'));
    const billableStatuses = new Set(['COMPLETED', 'REJECTED_BY_VALIDATOR', 'INCOMPLETE_OUTPUT', 'SCHEMA_INVALID']);
    const recordedCost = billableStatuses.has(status) ? actualCostUsd : 0;

    if (this._pg) {
      // Idempotent guard: never double-settle an already settled reservation
      await this._pg.query(
        `UPDATE public.mkt_ai_usage_ledger
         SET status = $2,
             input_tokens = $3,
             output_tokens = $4,
             cached_tokens = $5,
             actual_cost_usd = $6,
             provider_request_id = $7,
             latency_ms = $8,
             generation_outcome = $9,
             validation_outcome = $10,
             rejection_reason = $11,
             error_code = $12,
             settled_at = $13
         WHERE id = $1 AND settled_at IS NULL`,
        [
          reservationId,
          status,
          inputTokens,
          outputTokens,
          cachedTokens,
          recordedCost,
          requestId,
          latencyMs,
          generationOutcome,
          validationOutcome,
          rejectionReason,
          errorCode,
          settledAt,
        ],
      );
      return;
    }

    const found = this._entries.find(e => e.id === reservationId);
    if (found) {
      this._inFlightHashes.delete(found.requestHash);
      if (found.settledAt) return; // Idempotent guard against double-accounting
      found.status = status;
      found.inputTokens = inputTokens;
      found.outputTokens = outputTokens;
      found.cachedTokens = cachedTokens;
      found.actualCostUsd = recordedCost;
      found.requestId = requestId;
      found.latencyMs = latencyMs;
      found.generationOutcome = generationOutcome;
      found.validationOutcome = validationOutcome;
      found.rejectionReason = rejectionReason;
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
