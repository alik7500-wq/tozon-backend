import { MarketingApiError } from '../errors/marketingErrors.js';
import { classifyMetaLeadError } from './liveMetaLeadAds.provider.js';
import { scrubSecretsAndPii } from './leadAds.config.js';

export const TOZON_META_APP_ID = '1693612795557994';
export const TOZON_PLAZA_PAGE_ID = '1353508414520413';
export const DEPRECATED_WRONG_PAGE_IDS = Object.freeze(['2641662619923473']);

/**
 * M04.4C Phase C2.1 / C2.2 — Controlled Page Leadgen Subscription Service.
 *
 * Kept strictly separated from LiveMetaLeadAdsProvider so the provider itself remains 100% GET-only.
 * - Defaults to `mode = 'dry-run'` (performs ONLY GET checks, NEVER sends POST).
 * - Validates App ID, Page ID (blocks deprecated/wrong IDs), token validity, and mandatory scopes.
 * - Preserves all existing `subscribed_fields` and NEVER sends a duplicate POST if `leadgen` is already active.
 * - Executes at most ONE POST (zero automatic retries) in `mode = 'execute'`, then verifies via GET.
 * - NEVER logs or returns tokens or App Secret.
 */
export async function runPageLeadgenSubscription({
  provider,
  pageId,
  appId = TOZON_META_APP_ID,
  expectedPageId = TOZON_PLAZA_PAGE_ID,
  expectedAppId = TOZON_META_APP_ID,
  appSecret,
  mode = 'dry-run',
  baseUrl = 'https://graph.facebook.com',
  apiVersion = 'v27.0',
  fetchImpl = globalThis.fetch,
}) {
  if (!provider) {
    throw new MarketingApiError('Не передан LiveMetaLeadAdsProvider', {
      code: 'SUBSCRIPTION_PROVIDER_REQUIRED',
      statusCode: 500,
      retryable: false,
    });
  }

  const pid = String(pageId || '').trim();
  const aid = String(appId || '').trim();
  const safeMode = mode === 'execute' ? 'execute' : 'dry-run';

  if (!pid || DEPRECATED_WRONG_PAGE_IDS.includes(pid) || (expectedPageId && pid !== String(expectedPageId))) {
    throw new MarketingApiError(
      `Некорректный Facebook Page ID (${pid || 'empty'}). Ожидается подтверждённый Page ID ${expectedPageId}.`,
      { code: 'SUBSCRIPTION_INVALID_PAGE_ID', statusCode: 400, retryable: false },
    );
  }

  if (!aid || (expectedAppId && aid !== String(expectedAppId))) {
    throw new MarketingApiError(
      `Некорректный Meta App ID (${aid || 'empty'}). Ожидается App ID ${expectedAppId}.`,
      { code: 'SUBSCRIPTION_INVALID_APP_ID', statusCode: 400, retryable: false },
    );
  }

  // Step 1: Validate token & mandatory scopes via GET /debug_token
  const tokenInfo = await provider.inspectTokenScopes({ appId: aid, appSecret });
  if (!tokenInfo.isValid) {
    throw new MarketingApiError('Токен Meta недействителен или просрочен (INVALID_TOKEN)', {
      code: 'INVALID_TOKEN',
      statusCode: 401,
      retryable: false,
    });
  }
  if (tokenInfo.appId && tokenInfo.appId !== aid) {
    throw new MarketingApiError(`Токен принадлежит другому приложению Meta (${tokenInfo.appId} != ${aid})`, {
      code: 'SUBSCRIPTION_TOKEN_APP_MISMATCH',
      statusCode: 403,
      retryable: false,
    });
  }
  if (!tokenInfo.policyEval?.ready) {
    throw new MarketingApiError(
      `Токен не соответствует политике разрешений (missing=${JSON.stringify(tokenInfo.policyEval?.missingMandatory || [])}, forbidden=${JSON.stringify(tokenInfo.policyEval?.presentForbidden || [])})`,
      { code: 'SUBSCRIPTION_POLICY_FAILED', statusCode: 403, retryable: false },
    );
  }

  // Step 2: Confirm Page info & exchange SYSTEM_USER token -> Page Access Token (in memory only)
  const pageInfo = await provider.validateConnection({ pageId: pid });
  let exchangeInfo = { resolved: true, tokenSource: 'DIRECT_PAGE_TOKEN', pageId: pid, pageName: pageInfo.pageName };
  if (tokenInfo.type !== 'PAGE') {
    exchangeInfo = await provider.resolvePageAccessToken({ pageId: pid });
    if (!exchangeInfo.resolved) {
      throw new MarketingApiError('Не удалось получить Page Access Token из SYSTEM_USER токена', {
        code: 'PAGE_TOKEN_EXCHANGE_FAILED',
        statusCode: 403,
        retryable: false,
      });
    }
  }

  // Step 3: Check existing subscriptions via GET (preserve existing fields, avoid duplicate POST)
  const beforeSub = await provider.checkLeadgenSubscription({ pageId: pid, appId: aid });
  const mergedFields = Array.from(new Set([...(beforeSub.subscribedFields || []), 'leadgen']));

  if (beforeSub.appSubscribed && beforeSub.leadgenSubscribed) {
    return {
      status: 'ALREADY_SUBSCRIBED',
      mode: safeMode,
      postExecuted: false,
      pageId: pid,
      pageName: pageInfo.pageName,
      appId: aid,
      tokenType: tokenInfo.type,
      tokenSource: exchangeInfo.tokenSource,
      beforeSubscription: beforeSub,
      afterSubscription: beforeSub,
    };
  }

  const cleanBase = String(baseUrl || 'https://graph.facebook.com').replace(/\/+$/, '');
  const endpointUrl = `${cleanBase}/${apiVersion}/${encodeURIComponent(pid)}/subscribed_apps`;

  // Default DRY-RUN: strictly NO POST request sent
  if (safeMode !== 'execute') {
    return {
      status: 'DRY_RUN_READY',
      mode: 'dry-run',
      postExecuted: false,
      pageId: pid,
      pageName: pageInfo.pageName,
      appId: aid,
      tokenType: tokenInfo.type,
      tokenSource: exchangeInfo.tokenSource,
      beforeSubscription: beforeSub,
      plannedRequest: {
        method: 'POST',
        endpoint: `/${apiVersion}/${pid}/subscribed_apps`,
        subscribed_fields: mergedFields.join(','),
        preservesExistingFields: true,
      },
    };
  }

  // Step 4 (EXECUTE ONLY): Single non-retried POST with resolved Page Access Token in Authorization header
  const effectiveToken = provider._effectivePageToken();
  const bodyParams = new URLSearchParams({ subscribed_fields: mergedFields.join(',') });
  const res = await fetchImpl(endpointUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${effectiveToken}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    },
    body: bodyParams.toString(),
  });

  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new MarketingApiError('Meta Graph API вернул некорректный JSON при подписке страницы', {
      code: 'INVALID_RESPONSE',
      statusCode: 502,
      retryable: false,
    });
  }

  if (!res.ok || json?.error || json?.success !== true) {
    const err = classifyMetaLeadError({
      status: res.status || 500,
      body: json,
      rawMessage: scrubSecretsAndPii(text, [effectiveToken, appSecret]),
      knownSecrets: [effectiveToken, appSecret],
    });
    throw err;
  }

  // Step 5: Verify subscription immediately via GET
  const afterSub = await provider.checkLeadgenSubscription({ pageId: pid, appId: aid });
  const verified = Boolean(afterSub.appSubscribed && afterSub.leadgenSubscribed);

  return {
    status: verified ? 'SUBSCRIBED_AND_VERIFIED' : 'POST_OK_BUT_VERIFICATION_FAILED',
    mode: 'execute',
    postExecuted: true,
    pageId: pid,
    pageName: pageInfo.pageName,
    appId: aid,
    tokenType: tokenInfo.type,
    tokenSource: exchangeInfo.tokenSource,
    beforeSubscription: beforeSub,
    afterSubscription: afterSub,
    verified,
  };
}
