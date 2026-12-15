import { buildSyntheticFinancialDataset } from './syntheticFinancial.fixtures.js';

/**
 * M05.3C — Read-Only Financial Data Adapter Layer between TOZON CRM and Marketing Analytics.
 *
 * Guarantees:
 * - Strictly READ-ONLY (zero write-back to core CRM).
 * - Project-scoped isolation & multi-project support.
 * - Idempotent sync log with source versioning & data freshness tracking.
 * - Production Adapter is DISABLED by default (fail-closed, zero Production DB calls).
 * - Zero buyer PII copied into analytics payloads.
 */
export class SandboxFinancialDataAdapter {
  constructor({ datasetProvider = buildSyntheticFinancialDataset } = {}) {
    this._datasetProvider = datasetProvider;
    this._syncLog = [];
    this._sourceVersion = 'm05.3-sandbox-fixtures-v1.0.0';
  }

  getAdapterInfo() {
    return {
      adapterId: 'SANDBOX_FINANCIAL_DATA_ADAPTER',
      readOnly: true,
      isSandbox: true,
      sourceVersion: this._sourceVersion,
      syncCount: this._syncLog.length,
      lastSyncAt: this._syncLog.length ? this._syncLog[this._syncLog.length - 1].syncedAt : null,
    };
  }

  /**
   * Idempotent read-only snapshot sync for an authorized project scope (never mutates CRM).
   */
  syncProjectSnapshot({ projectId, allowedProjectIds = null, idempotencyKey = null }) {
    const pid = Number(projectId);
    if (!Number.isInteger(pid) || pid <= 0) {
      const err = new Error('Invalid projectId for financial sync');
      err.code = 'FINANCIAL_ADAPTER_INVALID_PROJECT';
      err.statusCode = 400;
      throw err;
    }
    if (Array.isArray(allowedProjectIds) && !allowedProjectIds.map(Number).includes(pid)) {
      const err = new Error(`Project ${pid} is outside authorized RBAC scope`);
      err.code = 'MARKETING_PROJECT_FORBIDDEN';
      err.statusCode = 403;
      throw err;
    }

    if (idempotencyKey) {
      const existing = this._syncLog.find(e => e.idempotencyKey === idempotencyKey && e.projectId === pid);
      if (existing) {
        return { ...existing, deduplicated: true };
      }
    }

    const full = this._datasetProvider();
    const projectDataset = {
      SYNTHETIC_FIXTURE_ONLY: true,
      fxRates: full.fxRates || [],
      adSpends: (full.adSpends || []).filter(s => Number(s.projectId) === pid),
      leads: (full.leads || []).filter(l => Number(l.projectId) === pid).map(({ fullName, email, phone, phoneE164, ...safe }) => safe),
      contracts: (full.contracts || []).filter(c => Number(c.projectId) === pid),
      payments: (full.payments || []).filter(p => Number(p.projectId) === pid),
      paymentSchedules: full.paymentSchedules || [],
      sourceOverrides: (full.sourceOverrides || []).filter(o => Number(o.projectId) === pid),
      verifiedProjectCosts: (full.verifiedProjectCosts || []).filter(v => Number(v.projectId) === pid),
    };

    const entry = {
      syncId: `sync-${pid}-${this._syncLog.length + 1}`,
      idempotencyKey: idempotencyKey || null,
      projectId: pid,
      sourceVersion: this._sourceVersion,
      readOnly: true,
      syncedAt: new Date().toISOString(),
      freshnessStatus: 'FRESH',
      recordCounts: {
        adSpends: projectDataset.adSpends.length,
        leads: projectDataset.leads.length,
        contracts: projectDataset.contracts.length,
        payments: projectDataset.payments.length,
      },
      dataset: projectDataset,
      deduplicated: false,
    };
    this._syncLog.push(entry);
    return entry;
  }

  getSyncLog() {
    return this._syncLog.map(({ dataset, ...meta }) => meta);
  }
}

/**
 * Production CRM Financial Adapter Stub — STRICTLY DISABLED by default (M05.3 §5).
 * NEVER reads Production DB until M05.4 explicit owner authorization.
 */
export class ProductionCrmFinancialAdapterStub {
  constructor(env = process.env) {
    this._enabled = String(env.MARKETING_PROD_FINANCE_ADAPTER_ENABLED || 'false').trim().toLowerCase() === 'true';
  }

  getAdapterInfo() {
    return {
      adapterId: 'PRODUCTION_CRM_FINANCIAL_ADAPTER_STUB',
      readOnly: true,
      enabled: this._enabled,
      status: this._enabled ? 'UNIMPLEMENTED_REQUIRES_M05_4' : 'DISABLED_BY_DEFAULT',
    };
  }

  syncProjectSnapshot() {
    const err = new Error(
      'Production Financial Data Adapter отключён по умолчанию (MARKETING_PROD_FINANCE_ADAPTER_ENABLED=false). Чтение Production DB запрещено до M05.4.',
    );
    err.code = 'PRODUCTION_FINANCE_ADAPTER_DISABLED';
    err.statusCode = 503;
    throw err;
  }
}
