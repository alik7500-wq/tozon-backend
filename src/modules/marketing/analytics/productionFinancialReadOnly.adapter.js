import { MarketingApiError } from '../errors/marketingErrors.js';
import { scrubSecretsAndPii } from '../leadAds/leadAds.config.js';

const FORBIDDEN_ROLES = Object.freeze([
  'postgres',
  'service_role',
  'supabase_admin',
  'supabase_auth_admin',
  'authenticator',
  'anon',
  'authenticated',
]);

const FORBIDDEN_SUBSTRINGS = Object.freeze(['poputki']);

/**
 * Fixed allowlist of strictly parameterized Zero-PII queries against marketing_readonly.* views.
 * Arbitrary SQL from frontend, API callers, or AI is strictly impossible.
 */
export const ALLOWED_READONLY_QUERIES = Object.freeze({
  PROJECTS_AND_CONTOURS: `
    SELECT organization_id, project_id, project_code, project_currency,
           building_id, building_code, contour_code, units_count, total_area_m2_x100
    FROM marketing_readonly.v_projects_and_contours
    WHERE project_id = $1
    ORDER BY building_id
    LIMIT $2
  `,
  COMMERCIAL_DEALS_SUMMARY: `
    SELECT organization_id, project_id, contour_code, deal_status, payment_type, currency,
           is_active_commercial, deals_count, sum_base_price_minor, sum_discount_minor,
           sum_final_price_minor, sum_down_payment_minor, sum_barter_amount_minor,
           sum_refund_amount_minor, sum_retained_amount_minor
    FROM marketing_readonly.v_commercial_deals_summary
    WHERE project_id = $1
    ORDER BY contour_code, deal_status
    LIMIT $2
  `,
  CASH_COLLECTED_SUMMARY: `
    SELECT organization_id, project_id, contour_code, payment_method, deal_currency,
           active_payments_count, cash_collected_minor, voided_payments_minor,
           excluded_internal_transfer_minor, min_historical_fx_rate, max_historical_fx_rate
    FROM marketing_readonly.v_cash_collected_summary
    WHERE project_id = $1
    ORDER BY contour_code, payment_method
    LIMIT $2
  `,
  RECEIVABLES_AND_SCHEDULES: `
    SELECT organization_id, project_id, contour_code, schedule_status, currency,
           schedule_items_count, sum_planned_minor, sum_paid_minor,
           sum_receivables_minor, sum_overdue_minor
    FROM marketing_readonly.v_receivables_and_schedules
    WHERE project_id = $1
    ORDER BY contour_code, schedule_status
    LIMIT $2
  `,
  BARTER_AND_COMPENSATION_STATUS: `
    SELECT organization_id, project_id, barter_deals_count, contract_barter_minor,
           contracted_area_m2_x100, barter_realization_status, resettlement_compensation_status
    FROM marketing_readonly.v_barter_and_compensation_status
    WHERE project_id = $1
    LIMIT $2
  `,
  FX_AND_ATTRIBUTION_SUMMARY: `
    SELECT organization_id, project_id, sales_source, attribution_channel_group, currency,
           active_deals_count, sum_attributed_contract_minor, roi_status
    FROM marketing_readonly.v_fx_and_attribution_summary
    WHERE project_id = $1
    ORDER BY attribution_channel_group, sales_source
    LIMIT $2
  `,
});

/**
 * Validates MARKETING_PROD_READONLY_DATABASE_URL fail-closed before any connection is opened.
 * - Requires dedicated tozon_marketing_readonly role (NEVER postgres or service_role).
 * - Requires exact expected project ref and blocks POPUTKI.ONLINE.
 * - Requires TLS for remote hosts.
 */
export function validateProductionReadOnlyDbUrl(
  connectionString,
  { expectedProjectRef = 'yeslzrrcwgcqfxhgbrqk', allowLocalHostForTests = false } = {},
) {
  const raw = String(connectionString || '').trim();
  if (!raw) {
    throw new MarketingApiError(
      'MARKETING_PROD_READONLY_DATABASE_URL не задан (fail-closed).',
      { code: 'PROD_READONLY_URL_MISSING', statusCode: 503, retryable: false },
    );
  }

  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new MarketingApiError(
      'MARKETING_PROD_READONLY_DATABASE_URL имеет некорректный формат URI.',
      { code: 'PROD_READONLY_URL_INVALID', statusCode: 503, retryable: false },
    );
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new MarketingApiError(
      'MARKETING_PROD_READONLY_DATABASE_URL должен использовать протокол postgres:// или postgresql://.',
      { code: 'PROD_READONLY_PROTOCOL_INVALID', statusCode: 503, retryable: false },
    );
  }

  const hostLower = String(parsed.hostname || '').toLowerCase();
  const decodedUser = decodeURIComponent(String(parsed.username || '')).toLowerCase();
  const dbLower = String(parsed.pathname || '').replace(/^\//, '').toLowerCase() || 'postgres';
  const combined = `${hostLower} ${decodedUser} ${dbLower}`;

  for (const forbidden of FORBIDDEN_SUBSTRINGS) {
    if (combined.includes(forbidden)) {
      throw new MarketingApiError(
        `Подключение к запрещённому ресурсу заблокировано (${forbidden}).`,
        { code: 'PROD_READONLY_FORBIDDEN_TARGET', statusCode: 403, retryable: false },
      );
    }
  }

  // Strictly block privileged or non-dedicated roles (NO fallback to postgres or service_role)
  const baseRole = decodedUser.split('.')[0];
  if (FORBIDDEN_ROLES.includes(baseRole) || baseRole !== 'tozon_marketing_readonly') {
    throw new MarketingApiError(
      'Разрешено подключение исключительно под выделенной ролью tozon_marketing_readonly (postgres/service_role запрещены).',
      { code: 'PROD_READONLY_FORBIDDEN_ROLE', statusCode: 403, retryable: false },
    );
  }

  const isLocal = hostLower === '127.0.0.1' || hostLower === 'localhost' || hostLower === '::1';
  if (!isLocal) {
    const sslMode = String(parsed.searchParams.get('sslmode') || '').toLowerCase();
    if (sslMode === 'disable') {
      throw new MarketingApiError(
        'Подключение без TLS (sslmode=disable) запрещено.',
        { code: 'PROD_READONLY_SSL_REQUIRED', statusCode: 503, retryable: false },
      );
    }
    if (expectedProjectRef && !decodedUser.includes(expectedProjectRef.toLowerCase()) && !hostLower.includes(expectedProjectRef.toLowerCase())) {
      throw new MarketingApiError(
        'Идентификатор целевого проекта не соответствует разрешённому Production CRM (fail-closed).',
        { code: 'PROD_READONLY_PROJECT_MISMATCH', statusCode: 403, retryable: false },
      );
    }
  } else if (!allowLocalHostForTests) {
    throw new MarketingApiError(
      'Локальный хост запрещён для Production Read-Only Adapter вне тестового режима.',
      { code: 'PROD_READONLY_LOCALHOST_FORBIDDEN', statusCode: 403, retryable: false },
    );
  }

  return Object.freeze({
    host: hostLower,
    port: Number(parsed.port || 5432),
    database: dbLower,
    role: baseRole,
    isLocal,
  });
}

/**
 * M05.4.1A — ProductionFinancialReadOnlyAdapter
 *
 * Strictly read-only, disabled by default, Zero-PII, fixed-query-allowlist adapter
 * for reading aggregated financial views from marketing_readonly.* under tozon_marketing_readonly.
 */
export class ProductionFinancialReadOnlyAdapter {
  constructor({
    env = process.env,
    clientFactory = null,
    expectedProjectRef = 'yeslzrrcwgcqfxhgbrqk',
    allowLocalHostForTests = false,
    maxQueriesPerMinute = 30,
    maxRowsPerQuery = 500,
    statementTimeoutMs = 5000,
  } = {}) {
    this._enabled = String(env?.MARKETING_PROD_FINANCE_ADAPTER_ENABLED || 'false').trim().toLowerCase() === 'true';
    this._connectionUrl = String(env?.MARKETING_PROD_READONLY_DATABASE_URL || '').trim();
    this._expectedProjectRef = expectedProjectRef;
    this._allowLocalHostForTests = allowLocalHostForTests;
    this._clientFactory = clientFactory;
    this._maxQueriesPerMinute = Math.max(1, Number(maxQueriesPerMinute || 30));
    this._maxRowsPerQuery = Math.max(1, Math.min(1000, Number(maxRowsPerQuery || 500)));
    this._statementTimeoutMs = Math.max(500, Math.min(5000, Number(statementTimeoutMs || 5000)));
    this._recentQueryTimestamps = [];
    this._client = null;
    this._meta = null;
  }

  getAdapterInfo() {
    return {
      adapterId: 'PRODUCTION_FINANCIAL_READONLY_ADAPTER',
      enabled: this._enabled,
      readOnly: true,
      allowedQueries: Object.keys(ALLOWED_READONLY_QUERIES),
      maxQueriesPerMinute: this._maxQueriesPerMinute,
      statementTimeoutMs: this._statementTimeoutMs,
      status: this._enabled ? 'ENABLED_FAIL_CLOSED' : 'DISABLED_BY_DEFAULT',
    };
  }

  _assertEnabledAndValidated() {
    if (!this._enabled) {
      throw new MarketingApiError(
        'ProductionFinancialReadOnlyAdapter отключён по умолчанию (MARKETING_PROD_FINANCE_ADAPTER_ENABLED=false).',
        { code: 'PRODUCTION_READONLY_ADAPTER_DISABLED', statusCode: 503, retryable: false },
      );
    }
    if (!this._meta) {
      this._meta = validateProductionReadOnlyDbUrl(this._connectionUrl, {
        expectedProjectRef: this._expectedProjectRef,
        allowLocalHostForTests: this._allowLocalHostForTests,
      });
    }
  }

  _enforceRateLimit(nowMs = Date.now()) {
    const windowStart = nowMs - 60_000;
    this._recentQueryTimestamps = this._recentQueryTimestamps.filter((ts) => ts >= windowStart);
    if (this._recentQueryTimestamps.length >= this._maxQueriesPerMinute) {
      throw new MarketingApiError(
        'Превышен лимит частоты read-only запросов к аналитическим представлениям.',
        { code: 'MARKETING_READONLY_RATE_LIMITED', statusCode: 429, retryable: true },
      );
    }
    this._recentQueryTimestamps.push(nowMs);
  }

  /**
   * Executes ONLY an allowlisted, parameterized read-only query inside BEGIN TRANSACTION READ ONLY.
   * Rejects arbitrary SQL, unauthorized projectIds, and scrubs any secrets/PII from errors.
   */
  async executeAllowlistedQuery(queryKey, { projectId, allowedProjectIds = null, limit = 200 } = {}) {
    this._assertEnabledAndValidated();

    const sqlText = ALLOWED_READONLY_QUERIES[String(queryKey || '')];
    if (!sqlText) {
      throw new MarketingApiError(
        'Запрос не входит в фиксированный белый список marketing_readonly (произвольный SQL запрещён).',
        { code: 'MARKETING_READONLY_QUERY_FORBIDDEN', statusCode: 403, retryable: false },
      );
    }

    const pid = Number(projectId);
    if (!Number.isInteger(pid) || pid <= 0) {
      throw new MarketingApiError(
        'Некорректный идентификатор проекта для read-only запроса.',
        { code: 'MARKETING_READONLY_INVALID_PROJECT', statusCode: 400, retryable: false },
      );
    }
    if (Array.isArray(allowedProjectIds) && !allowedProjectIds.map(Number).includes(pid)) {
      throw new MarketingApiError(
        `Проект ${pid} запрещён для текущего RBAC-контура (fail-closed).`,
        { code: 'MARKETING_PROJECT_FORBIDDEN', statusCode: 403, retryable: false },
      );
    }

    const safeLimit = Math.max(1, Math.min(this._maxRowsPerQuery, Number(limit || 200)));
    this._enforceRateLimit();

    if (!this._client) {
      if (typeof this._clientFactory !== 'function') {
        throw new MarketingApiError(
          'Production Read-Only DB client factory не подключён (fail-closed, без переключения на postgres/service_role).',
          { code: 'PRODUCTION_READONLY_UNAVAILABLE', statusCode: 503, retryable: true },
        );
      }
      this._client = await this._clientFactory(this._connectionUrl, this._meta);
    }

    try {
      await this._client.query('BEGIN TRANSACTION READ ONLY');
      await this._client.query(`SET LOCAL statement_timeout = '${this._statementTimeoutMs}ms'`);
      await this._client.query("SET LOCAL lock_timeout = '1000ms'");
      const res = await this._client.query(sqlText, [pid, safeLimit]);
      await this._client.query('COMMIT');
      return {
        queryKey,
        projectId: pid,
        rowCount: res.rows.length,
        rows: res.rows,
      };
    } catch (err) {
      await this._client.query('ROLLBACK').catch(() => {});
      const secrets = [this._connectionUrl];
      try {
        const u = new URL(this._connectionUrl);
        if (u.password) {
          secrets.push(u.password, decodeURIComponent(u.password));
        }
      } catch {
        // ignore URL parse error during scrubbing
      }
      const rawMsg = String(err?.message || 'Production read-only query failed')
        .replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_URI]');
      const safeMsg = scrubSecretsAndPii(rawMsg, secrets);
      throw new MarketingApiError(
        `Ошибка чтения аналитического представления Production: ${safeMsg}`,
        { code: 'PRODUCTION_READONLY_UNAVAILABLE', statusCode: 503, retryable: true },
      );
    }
  }
}
