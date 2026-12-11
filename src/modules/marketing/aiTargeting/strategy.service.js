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
import { MockAIProvider } from './mockAiProvider.js';
import { OpenAIProviderStub } from './openAiProvider.stub.js';
import { buildStrategyMediaPlanExcelBuffer } from './strategyExcel.service.js';

export function createAiProvider(env = process.env) {
  const mode = String(env.MARKETING_AI_PROVIDER || 'mock').trim().toLowerCase();
  if (mode === 'openai') {
    return new OpenAIProviderStub({
      liveEnabled: env.OPENAI_MARKETING_LIVE_ENABLED === 'true',
      apiKey: env.OPENAI_API_KEY || '',
    });
  }
  return new MockAIProvider();
}

export class AiTargetingStrategyService {
  constructor({
    crmContextProvider = new SandboxCrmContextProvider(),
    aiProvider = createAiProvider(),
    marketingService = null,
  } = {}) {
    this._crm = crmContextProvider;
    this._ai = aiProvider;
    this._marketingService = marketingService;
    this._store = new Map(); // Sandbox in-memory strategy store (zero Production DB writes!)
  }

  _assertAccess(user, projectId, permissionKey) {
    if (!hasProjectStrategyAccess(user, projectId, permissionKey)) {
      throw new MarketingPermissionError(`Недостаточно прав (${permissionKey}) или нет проектного доступа`, {
        code: 'MARKETING_STRATEGY_FORBIDDEN',
        statusCode: 403,
      });
    }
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

    // Prompt injection & PII guard on all free-text fields
    const sanitizedOffer = sanitizeAndGuardPromptInput(input.offer, { fieldName: 'offer', maxLength: 500 });
    const sanitizedGeo = sanitizeAndGuardPromptInput(input.geography, { fieldName: 'geography', maxLength: 200 });
    const sanitizedWishes = sanitizeAndGuardPromptInput(input.managerWishes || '', { fieldName: 'managerWishes', maxLength: 800 });

    const cleanRequest = {
      ...input,
      offer: sanitizedOffer,
      geography: sanitizedGeo,
      managerWishes: sanitizedWishes,
    };

    // Resolve verified CRM commercial context (checks unit ownership to project!)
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

    // Evaluate Meta Housing Policy & commercial truthfulness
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

    // Optional read-only Meta stats summary (never writes to Meta!)
    let metaStatsSummary = null;
    if (this._marketingService) {
      try {
        const overview = await this._marketingService.getOverview(user, { period: 'last_30d' });
        metaStatsSummary = overview?.summary || null;
      } catch {
        metaStatsSummary = null;
      }
    }

    // Call AI Provider with bounded retry for transient errors
    const maxRetries = Number(this._ai.maxRetries ?? 1);
    let aiResult = null;
    let lastErr = null;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        aiResult = await this._ai.generateStrategy({
          request: cleanRequest,
          commercialContext,
          policyReport,
          metaStatsSummary,
        });
        break;
      } catch (err) {
        lastErr = err;
        if (!(err instanceof MarketingApiError) || !err.retryable || attempt >= maxRetries) {
          throw err;
        }
      }
    }
    if (!aiResult) throw lastErr;

    // Strict server-side JSON Schema validation of AI output
    const validatedOutput = MarketingStrategyOutputSchema.safeParse(aiResult.raw);
    if (!validatedOutput.success) {
      throw new MarketingApiError('AI провайдер вернул ответ, не соответствующий JSON Schema рекламной стратегии', {
        code: 'MARKETING_AI_SCHEMA_INVALID',
        statusCode: 502,
      });
    }

    const now = new Date().toISOString();
    const id = randomUUID();
    const record = {
      id,
      projectId: cleanRequest.projectId,
      projectName: commercialContext.project.name,
      title: `${commercialContext.project.name} · ${cleanRequest.geography} · $${(cleanRequest.budgetAmountMinor / 100).toFixed(0)}/${cleanRequest.budgetType === 'DAILY' ? 'день' : 'всего'} (${cleanRequest.durationDays} дн.)`,
      status: 'GENERATED',
      version: 1,
      isMockAi: this._ai.isMock(),
      aiProvider: this._ai.getProviderId(),
      tokenUsage: aiResult.usage || { promptTokens: 0, completionTokens: 0, estimatedCostUsd: 0 },
      inputParams: cleanRequest,
      commercialSnapshot: {
        unitsCount: commercialContext.summary.unitsCount,
        minPriceMinor: commercialContext.summary.minPriceMinor,
        maxPriceMinor: commercialContext.summary.maxPriceMinor,
        hasVerifiedDiscounts: commercialContext.summary.hasVerifiedDiscounts,
      },
      policyReport,
      strategy: validatedOutput.data,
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

  /**
   * Transitions workflow status (DRAFT/GENERATED/REVIEW_REQUIRED/APPROVED/REJECTED/ARCHIVED).
   * IMPORTANT: Approving a strategy NEVER creates or launches a campaign in Meta Ads!
   */
  transitionStatus(user, id, { status, reason = '' } = {}) {
    if (!STRATEGY_STATUSES.includes(status)) {
      throw new MarketingApiError(`Недопустимый статус стратегии: ${status}`, { code: 'MARKETING_INVALID_STATUS', statusCode: 400 });
    }
    const rec = this.getStrategyById(user, id);
    const requiredPerm = (status === 'APPROVED' || status === 'REJECTED')
      ? MARKETING_PERMISSIONS.STRATEGY_APPROVE
      : MARKETING_PERMISSIONS.STRATEGY_EDIT;
    this._assertAccess(user, rec.projectId, requiredPerm);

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

  async exportMediaPlanExcel(user, id) {
    const rec = this.getStrategyById(user, id);
    this._assertAccess(user, rec.projectId, MARKETING_PERMISSIONS.STRATEGY_EXPORT);
    const buffer = await buildStrategyMediaPlanExcelBuffer(rec);
    const filename = `tozon-ai-mediaplan-${rec.id.slice(0, 8)}-v${rec.version}.xlsx`;
    return { buffer, filename };
  }
}
