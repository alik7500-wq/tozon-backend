import { randomUUID } from 'node:crypto';
import {
  MARKETING_PERMISSIONS,
  hasProjectStrategyAccess,
} from '../rbac/marketingAccess.js';
import {
  MarketingApiError,
  MarketingPermissionError,
} from '../errors/marketingErrors.js';
import { SandboxCrmContextProvider } from './crmContext.provider.js';
import {
  evaluateMarketingPolicy,
  sanitizeAndGuardPromptInput,
} from './policy.validator.js';
import {
  MarketingStrategyOutputSchema,
  STRATEGY_STATUSES,
  StrategyRequestSchema,
} from './strategy.schema.js';
import { MockAIProvider, PROMPT_VERSION } from './mockAiProvider.js';
import { OpenAIProvider } from './openAiProvider.js';
import { resolveAiMarketingConfig } from './aiConfig.js';
import {
  AiCostControlService,
  computeRequestHash,
} from './costControl.service.js';
import {
  TAJIK_GLOSSARY_VERSION,
  VALIDATOR_VERSION,
  auditStrategyCommercialTruth,
  verifyAndEnforceStrategyTruth,
} from './commercialTruth.verifier.js';
import { RejectedDiagnosticsStore } from './rejectedDiagnostics.store.js';
import { NORMALIZER_VERSION } from './commercialDataNormalizer.js';
import { BUDGET_VALIDATOR_VERSION } from './budgetStrategy.validator.js';
import { buildStrategyMediaPlanExcelBuffer } from './strategyExcel.service.js';

export function createAiProvider(config = resolveAiMarketingConfig()) {
  if (config.provider === 'openai') {
    return new OpenAIProvider({
      liveEnabled: config.liveEnabled,
      apiKey: config.apiKey,
      model: config.model,
      maxOutputTokens: config.maxOutputTokens,
      maxInputChars: config.maxInputChars,
      timeoutMs: config.timeoutMs,
    });
  }
  return new MockAIProvider();
}

const ALLOWED_SERVICE_CONFIG_KEYS = new Set([
  'crmContextProvider',
  'aiProvider',
  'aiConfig',
  'costControlService',
  'marketingService',
  'diagnosticsStore',
  'requireExplicitCrmProvider',
]);

export class AiTargetingStrategyService {
  constructor(options = {}) {
    if (options !== null && typeof options !== 'object') {
      throw new MarketingApiError('Некорректный формат конфигурации AiTargetingStrategyService', {
        code: 'MARKETING_INVALID_SERVICE_CONFIG',
        statusCode: 500,
      });
    }
    const unknownKeys = Object.keys(options || {}).filter(k => !ALLOWED_SERVICE_CONFIG_KEYS.has(k));
    if (unknownKeys.length > 0) {
      throw new MarketingApiError(
        `Недопустимые параметры конфигурации AiTargetingStrategyService: ${unknownKeys.join(', ')}. Используйте документированные имена (crmContextProvider, costControlService и др.).`,
        {
          code: 'MARKETING_INVALID_SERVICE_CONFIG',
          statusCode: 500,
          details: { unknownKeys },
        },
      );
    }

    const {
      crmContextProvider = null,
      aiProvider = null,
      aiConfig = null,
      costControlService = null,
      marketingService = null,
      diagnosticsStore = null,
      requireExplicitCrmProvider = false,
    } = options || {};

    if (requireExplicitCrmProvider && !crmContextProvider) {
      throw new MarketingApiError(
        'Обязательный параметр crmContextProvider не передан (fail-closed: запрещён незаметный откат на дефолтный SandboxCrmContextProvider).',
        {
          code: 'MARKETING_MISSING_CRM_PROVIDER',
          statusCode: 500,
        },
      );
    }

    this._crm = crmContextProvider || new SandboxCrmContextProvider();
    this._aiConfig = aiConfig || resolveAiMarketingConfig();
    this._ai = aiProvider || createAiProvider(this._aiConfig);
    this._costControl = costControlService || new AiCostControlService(this._aiConfig);
    this._marketingService = marketingService;
    this._diagnostics = diagnosticsStore || new RejectedDiagnosticsStore();
    this._store = new Map();
  }

  _assertAccess(user, projectId, permissionKey) {
    if (!hasProjectStrategyAccess(user, projectId, permissionKey)) {
      throw new MarketingPermissionError(`Недостаточно прав (${permissionKey}) или нет проектного доступа`, {
        code: 'MARKETING_STRATEGY_FORBIDDEN',
        statusCode: 403,
      });
    }
  }

  _assertAdminConfigAccess(user) {
    if (!user || !user.is_active || !['ADMIN', 'DIRECTOR'].includes(user.role)) {
      throw new MarketingPermissionError('Управление настройками AI провайдера доступно только администратору или руководителю', {
        code: 'MARKETING_AI_CONFIG_FORBIDDEN',
        statusCode: 403,
      });
    }
  }

  async getAiStatus(user, projectId = 3) {
    this._assertAccess(user, projectId, MARKETING_PERMISSIONS.STRATEGY_VIEW);
    const usage = await this._costControl.getSummary();
    const isMock = this._ai.isMock();
    const liveReady = this._aiConfig.liveEnabled && this._aiConfig.hasApiKey;

    return {
      providerId: this._ai.getProviderId(),
      mode: isMock ? 'mock' : 'live',
      model: isMock ? 'mock-deterministic-v1' : (typeof this._ai.getModel === 'function' ? this._ai.getModel() : this._aiConfig.model),
      configuredOpenAiModel: this._aiConfig.model,
      liveEnabled: this._aiConfig.liveEnabled,
      liveReady,
      liveStatus: liveReady ? 'AI_LIVE_READY' : 'AI_LIVE_BLOCKED',
      storeDisabled: true, // store: false enforced on OpenAI Responses API
      maxOutputTokens: this._aiConfig.maxOutputTokens,
      promptVersion: PROMPT_VERSION,
      glossaryVersion: TAJIK_GLOSSARY_VERSION,
      validatorVersion: VALIDATOR_VERSION,
      normalizerVersion: NORMALIZER_VERSION,
      budgetValidatorVersion: BUDGET_VALIDATOR_VERSION,
      canManageConfig: ['ADMIN', 'DIRECTOR'].includes(user?.role),
      usage,
    };
  }

  async updateAiConfig(user, { dailyLimit, monthlyBudgetUsd, testBudgetUsd } = {}) {
    this._assertAdminConfigAccess(user);
    this._costControl.updateLimits({ dailyLimit, monthlyBudgetUsd, testBudgetUsd });
    if (dailyLimit !== undefined) this._aiConfig.dailyLimit = Math.max(1, Math.min(100, Number(dailyLimit)));
    if (monthlyBudgetUsd !== undefined) this._aiConfig.monthlyBudgetUsd = Math.max(1, Number(monthlyBudgetUsd));
    if (testBudgetUsd !== undefined) this._aiConfig.testBudgetUsd = Math.max(0.5, Number(testBudgetUsd));
    this._aiConfig.activeBudgetCapUsd = Math.min(this._aiConfig.testBudgetUsd, this._aiConfig.monthlyBudgetUsd);
    return this.getAiStatus(user, 3);
  }

  getCatalog(user, projectId = 3) {
    this._assertAccess(user, projectId, MARKETING_PERMISSIONS.STRATEGY_VIEW);
    return this._crm.getProjectCatalog(projectId);
  }

  async generateStrategy(user, rawBody) {
    const parsedInput = StrategyRequestSchema.safeParse(rawBody);
    if (!parsedInput.success) {
      throw new MarketingApiError(
        parsedInput.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '),
        { code: 'MARKETING_STRATEGY_INVALID_INPUT', statusCode: 400 },
      );
    }

    const input = parsedInput.data;
    this._assertAccess(user, input.projectId, MARKETING_PERMISSIONS.STRATEGY_CREATE);

    const sanitizedOffer = sanitizeAndGuardPromptInput(input.offer, { fieldName: 'offer', maxLength: 500 });
    const sanitizedGeo = sanitizeAndGuardPromptInput(input.geography, { fieldName: 'geography', maxLength: 200 });
    const sanitizedWishes = sanitizeAndGuardPromptInput(input.managerWishes || '', { fieldName: 'managerWishes', maxLength: 800 });

    const cleanRequest = {
      ...input,
      offer: sanitizedOffer,
      geography: sanitizedGeo,
      managerWishes: sanitizedWishes,
    };

    const commercialContext = this._crm.resolveCommercialContext({
      projectId: cleanRequest.projectId,
      unitSelectionMode: cleanRequest.unitSelectionMode,
      selectedUnitIds: cleanRequest.selectedUnitIds,
    });

    if (!commercialContext.hasSufficientCommercialData) {
      throw new MarketingApiError(
        `Недостаточно достоверных коммерческих данных CRM (${commercialContext.missingCommercialFields.join(', ')}). Уточните параметры или выберите доступные квартиры.`,
        { code: 'MARKETING_MISSING_COMMERCIAL_DATA', statusCode: 422 },
      );
    }

    const policyReport = evaluateMarketingPolicy({
      countries: cleanRequest.countries,
      geographyText: cleanRequest.geography,
      offerText: cleanRequest.offer,
      managerWishes: cleanRequest.managerWishes,
      objective: cleanRequest.objective,
      commercialContext,
    });

    if (!policyReport.compliant) {
      throw new MarketingApiError(
        policyReport.blockers.map(b => b.message).join(' '),
        { code: policyReport.blockers[0].code, statusCode: 422 },
      );
    }

    let metaStatsSummary = null;
    if (this._marketingService) {
      try {
        const overview = await this._marketingService.getOverview(user, { period: 'last_30d' });
        metaStatsSummary = overview?.summary || null;
      } catch {
        metaStatsSummary = null;
      }
    }

    // Reserve budget & guard concurrent duplicate requests BEFORE invoking AI provider
    const isMock = this._ai.isMock();
    const activeModel = isMock ? 'mock-deterministic-v1' : (typeof this._ai.getModel === 'function' ? this._ai.getModel() : this._aiConfig.model);
    const requestHash = computeRequestHash({
      projectId: cleanRequest.projectId,
      request: cleanRequest,
      commercialSnapshot: commercialContext.summary,
    });

    const reservation = await this._costControl.reserve({
      userId: user.id,
      projectId: cleanRequest.projectId,
      provider: this._ai.getProviderId(),
      model: activeModel,
      isMock,
      requestHash,
    });

    let aiResult = null;
    try {
      // Provider owns its own bounded retry loop (prevents multiplicative retries).
      aiResult = await this._ai.generateStrategy({
        request: cleanRequest,
        commercialContext,
        policyReport,
        metaStatsSummary,
      });

      const validatedOutput = MarketingStrategyOutputSchema.safeParse(aiResult.raw);
      if (!validatedOutput.success) {
        throw new MarketingApiError('AI провайдер вернул ответ, не соответствующий JSON Schema рекламной стратегии', {
          code: 'MARKETING_AI_SCHEMA_INVALID',
          statusCode: 502,
        });
      }

      // Post-generation commercial truthfulness & deterministic server-side math enforcement
      const verifiedWithReport = verifyAndEnforceStrategyTruth(validatedOutput.data, {
        request: cleanRequest,
        commercialContext,
        metaStatsSummary,
      });
      const { verificationReport, ...verifiedStrategy } = verifiedWithReport;

      const usage = aiResult.usage || { promptTokens: 0, completionTokens: 0, cachedTokens: 0, estimatedCostUsd: 0 };
      await this._costControl.settle(reservation.id, {
        success: true,
        outcomeStatus: 'COMPLETED',
        inputTokens: usage.promptTokens || 0,
        outputTokens: usage.completionTokens || 0,
        cachedTokens: usage.cachedTokens || 0,
        actualCostUsd: isMock ? 0 : (usage.estimatedCostUsd || 0),
        requestId: usage.requestId || null,
        latencyMs: usage.latencyMs ?? null,
        generationOutcome: 'SUCCESS',
        validationOutcome: 'PASSED',
        requestHash,
      });

      const now = new Date().toISOString();
      const id = randomUUID();
      const record = {
        id,
        projectId: cleanRequest.projectId,
        projectName: commercialContext.project.name,
        title: `${commercialContext.project.name} · ${cleanRequest.geography} · $${(cleanRequest.budgetAmountMinor / 100).toFixed(0)}/${cleanRequest.budgetType === 'DAILY' ? 'день' : 'всего'} (${cleanRequest.durationDays} дн.)`,
        status: 'GENERATED',
        version: 1,
        isMockAi: isMock,
        aiProvider: this._ai.getProviderId(),
        aiModel: activeModel,
        promptVersion: verifiedStrategy.promptVersion || PROMPT_VERSION,
        glossaryVersion: TAJIK_GLOSSARY_VERSION,
        validatorVersion: VALIDATOR_VERSION,
        normalizerVersion: NORMALIZER_VERSION,
        commercialDataSource: commercialContext.source || 'CRM_SANDBOX_READ_ONLY',
        verificationReport,
        budgetStrategyReport: verificationReport?.budgetStrategyReport || null,
        tokenUsage: usage,
        usage, // documented internal financial usage contract (stripped for non-admin/director in controller)
        inputParams: cleanRequest,
        commercialSnapshot: {
          unitsCount: commercialContext.summary.unitsCount,
          minPriceMinor: commercialContext.summary.minPriceMinor,
          maxPriceMinor: commercialContext.summary.maxPriceMinor,
          hasVerifiedDiscounts: commercialContext.summary.hasVerifiedDiscounts,
        },
        policyReport,
        strategy: verifiedStrategy,
        managerNotes: '',
        createdByUserId: user.id,
        createdByName: user.name || `User #${user.id}`,
        createdAt: now,
        updatedAt: now,
        approvedByUserId: null,
        approvedByName: null,
        approvedAt: null,
        rejectionReason: null,
      };

      this._store.set(id, record);
      return record;
    } catch (err) {
      const isUncertainTimeout = err?.code === 'MARKETING_AI_TIMEOUT';
      const isIncompleteOutput = err?.code === 'MARKETING_AI_INCOMPLETE_OUTPUT';
      const isSchemaInvalid = err?.code === 'MARKETING_AI_SCHEMA_INVALID';
      const errUsage = err?.details?.usage || null;

      if (aiResult || isIncompleteOutput || isSchemaInvalid) {
        const usage = aiResult?.usage || errUsage || {};
        const primaryIssue = err?.details?.blockingIssues?.[0] || null;
        const outcomeStatus = isIncompleteOutput
          ? 'INCOMPLETE_OUTPUT'
          : (isSchemaInvalid ? 'SCHEMA_INVALID' : 'REJECTED_BY_VALIDATOR');
        const generationOutcome = isIncompleteOutput
          ? 'INCOMPLETE_OUTPUT'
          : (isSchemaInvalid ? 'SCHEMA_INVALID' : 'SUCCESS');
        const validationOutcome = (isIncompleteOutput || isSchemaInvalid)
          ? 'NOT_RUN'
          : 'REJECTED_BY_VALIDATOR';

        this._diagnostics.save({
          requestId: usage.requestId || null,
          model: activeModel,
          promptVersion: aiResult?.raw?.promptVersion || PROMPT_VERSION,
          validatorVersion: VALIDATOR_VERSION,
          errorCode: err?.code || outcomeStatus,
          jsonPath: primaryIssue?.jsonPath || (isIncompleteOutput ? 'response.status' : null),
          matchedSnippet: primaryIssue?.matchedSnippet || err?.details?.rawTextPreview || null,
          selectedFactIds: aiResult?.raw?.selectedFactIds || [],
          selectedTariffIds: aiResult?.raw?.selectedTariffIds || [],
          usage,
          rejectionReason: isIncompleteOutput
            ? `INCOMPLETE_OUTPUT (${err?.details?.incompleteReason || 'max_output_tokens'}): ${err?.message || ''}`
            : (err?.message || 'Rejected by commercial validator'),
          rawStrategy: aiResult?.raw || (err?.details?.rawTextPreview ? { rawTextPreview: err.details.rawTextPreview } : null),
        });

        await this._costControl.settle(reservation.id, {
          success: false,
          outcomeStatus,
          inputTokens: usage.promptTokens || 0,
          outputTokens: usage.completionTokens || 0,
          cachedTokens: usage.cachedTokens || 0,
          actualCostUsd: isMock ? 0 : (usage.estimatedCostUsd || 0),
          requestId: usage.requestId || null,
          latencyMs: usage.latencyMs ?? null,
          generationOutcome,
          validationOutcome,
          rejectionReason: err?.message || outcomeStatus,
          errorCode: err?.code || outcomeStatus,
          requestHash,
        });
      } else {
        await this._costControl.settle(reservation.id, {
          success: false,
          uncertain: isUncertainTimeout,
          outcomeStatus: isUncertainTimeout ? 'UNCERTAIN' : 'RELEASED',
          inputTokens: errUsage?.promptTokens || 0,
          outputTokens: errUsage?.completionTokens || 0,
          cachedTokens: errUsage?.cachedTokens || 0,
          actualCostUsd: isMock ? 0 : (errUsage?.estimatedCostUsd || 0),
          requestId: errUsage?.requestId || null,
          latencyMs: errUsage?.latencyMs ?? null,
          generationOutcome: isUncertainTimeout ? 'TIMEOUT_UNCERTAIN' : 'PROVIDER_ERROR',
          validationOutcome: 'NOT_RUN',
          rejectionReason: err?.message || null,
          errorCode: err?.code || 'MARKETING_AI_FAILED',
          requestHash,
        });
      }
      throw err;
    }
  }

  listStrategies(user, { projectId = 3 } = {}) {
    this._assertAccess(user, projectId, MARKETING_PERMISSIONS.STRATEGY_VIEW);
    return [...this._store.values()]
      .filter(r => r.projectId === Number(projectId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  getStrategyById(user, id) {
    const rec = this._store.get(String(id));
    if (!rec) {
      throw new MarketingApiError('Стратегия не найдена', { code: 'MARKETING_STRATEGY_NOT_FOUND', statusCode: 404 });
    }
    this._assertAccess(user, rec.projectId, MARKETING_PERMISSIONS.STRATEGY_VIEW);
    return rec;
  }

  updateStrategy(user, id, { title, managerNotes } = {}) {
    const rec = this.getStrategyById(user, id);
    this._assertAccess(user, rec.projectId, MARKETING_PERMISSIONS.STRATEGY_EDIT);

    if (title !== undefined) {
      rec.title = sanitizeAndGuardPromptInput(title, { fieldName: 'title', maxLength: 200 });
    }
    if (managerNotes !== undefined) {
      rec.managerNotes = sanitizeAndGuardPromptInput(managerNotes, { fieldName: 'managerNotes', maxLength: 1000 });
    }
    rec.version += 1;
    rec.updatedAt = new Date().toISOString();
    return rec;
  }

  _assertPassesCurrentVerification(rec, actionLabel) {
    if (rec.verificationReport && rec.verificationReport.passed === false) {
      throw new MarketingApiError(
        `${actionLabel} стратегии заблокировано: обнаружены неподтверждённые коммерческие утверждения или ошибки валидации.`,
        {
          code: 'MARKETING_STRATEGY_VERIFICATION_FAILED',
          statusCode: 422,
          details: { blockingIssues: rec.verificationReport.blockingIssues || [] },
        },
      );
    }
    // Re-validate stored strategy with CURRENT validator version WITHOUT mutating historical record (M03.5 §4)
    if (rec.strategy && rec.inputParams) {
      const currentContext = this._crm.resolveCommercialContext({
        projectId: rec.inputParams.projectId ?? rec.projectId,
        unitSelectionMode: rec.inputParams.unitSelectionMode || 'AVAILABLE',
        selectedUnitIds: rec.inputParams.selectedUnitIds || [],
      });
      const liveAudit = auditStrategyCommercialTruth(rec.strategy, {
        request: rec.inputParams,
        commercialContext: currentContext,
      });
      if (!liveAudit.passed) {
        throw new MarketingApiError(
          `${actionLabel} стратегии заблокировано актуальной версией валидатора (v${VALIDATOR_VERSION}): ${liveAudit.blockingIssues[0]?.message || 'неподтверждённые коммерческие утверждения'}`,
          {
            code: 'MARKETING_STRATEGY_VERIFICATION_FAILED',
            statusCode: 422,
            details: { blockingIssues: liveAudit.blockingIssues, validatorVersion: VALIDATOR_VERSION },
          },
        );
      }
    }
  }

  transitionStatus(user, id, { status, reason = '' } = {}) {
    if (!STRATEGY_STATUSES.includes(status)) {
      throw new MarketingApiError(`Недопустимый статус стратегии: ${status}`, { code: 'MARKETING_INVALID_STATUS', statusCode: 400 });
    }
    const rec = this.getStrategyById(user, id);
    const requiredPerm = (status === 'APPROVED' || status === 'REJECTED')
      ? MARKETING_PERMISSIONS.STRATEGY_APPROVE
      : MARKETING_PERMISSIONS.STRATEGY_EDIT;
    this._assertAccess(user, rec.projectId, requiredPerm);

    if (status === 'APPROVED') {
      this._assertPassesCurrentVerification(rec, 'Утверждение');
    }

    const now = new Date().toISOString();
    rec.status = status;
    rec.version += 1;
    rec.updatedAt = now;

    if (status === 'APPROVED') {
      rec.approvedByUserId = user.id;
      rec.approvedByName = user.name || `User #${user.id}`;
      rec.approvedAt = now;
      rec.rejectionReason = null;
    } else if (status === 'REJECTED') {
      rec.rejectionReason = sanitizeAndGuardPromptInput(reason || 'Отклонено при проверке', { fieldName: 'reason', maxLength: 400 });
    }
    return rec;
  }

  listRejectedDiagnostics(user, projectId = 3) {
    this._assertAccess(user, projectId, MARKETING_PERMISSIONS.STRATEGY_VIEW);
    return this._diagnostics.list();
  }

  /**
   * Offline replay of a stored rejected diagnostic record (M03.7 §10).
   * Executes ZERO paid AI API calls and writes ZERO financial ledger entries (no double-accounting).
   */
  replayRejectedDiagnostic(user, diagnosticId, { request, commercialContextOverride = null } = {}) {
    this._assertAccess(user, request?.projectId ?? 3, MARKETING_PERMISSIONS.STRATEGY_CREATE);
    const diag = this._diagnostics.getById(diagnosticId);
    if (!diag || !diag.sanitizedRawStrategy) {
      throw new MarketingApiError('Диагностическая запись не найдена или истёк срок хранения', {
        code: 'MARKETING_DIAGNOSTIC_NOT_FOUND',
        statusCode: 404,
      });
    }
    const commercialContext = commercialContextOverride || this._crm.resolveCommercialContext({
      projectId: request.projectId,
      unitSelectionMode: request.unitSelectionMode || 'AVAILABLE',
      selectedUnitIds: request.selectedUnitIds || [],
    });
    const replayed = verifyAndEnforceStrategyTruth(diag.sanitizedRawStrategy, {
      request,
      commercialContext,
      throwOnHardViolation: false,
    });
    return {
      diagnosticId: diag.id,
      replayedAt: new Date().toISOString(),
      paidApiCallsMade: 0,
      verificationReport: replayed.verificationReport,
      strategy: replayed,
    };
  }

  async exportMediaPlanExcel(user, id) {
    const rec = this.getStrategyById(user, id);
    this._assertAccess(user, rec.projectId, MARKETING_PERMISSIONS.STRATEGY_EXPORT);
    this._assertPassesCurrentVerification(rec, 'Экспорт');
    const buffer = await buildStrategyMediaPlanExcelBuffer(rec);
    const filename = `tozon-ai-mediaplan-${rec.id.slice(0, 8)}-v${rec.version}.xlsx`;
    return { buffer, filename };
  }
}
