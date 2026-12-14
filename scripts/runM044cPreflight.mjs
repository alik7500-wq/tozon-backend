#!/usr/bin/env node
/**
 * M04.4C Phase C1 — Read-Only Meta Lead Ads Preflight Verifier (Per-Endpoint Diagnostics)
 *
 * - Strictly GET-only: NEVER mutates subscriptions, campaigns, or ads, and NEVER fetches buyer PII.
 * - Supports BOTH SYSTEM_USER Token (auto-exchanges to Page Access Token in memory via GET) and PAGE Token.
 * - Zero-echo prompts for token and META_LEAD_ADS_APP_SECRET (never printed or saved).
 * - Reports per-endpoint status & safe Meta diagnostics (httpStatus, metaCode, metaSubcode, fbtraceId, responseKeys).
 *
 * Usage:
 *   node scripts/runM044cPreflight.mjs --page-id=2641662619923473
 */
import { LiveMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/liveMetaLeadAds.provider.js';
import { resolveLeadAdsConfig } from '../src/modules/marketing/leadAds/leadAds.config.js';

const APP_ID = '1693612795557994';
const pageArg = process.argv.find(a => a.startsWith('--page-id='));
const pageId = pageArg ? pageArg.slice('--page-id='.length).trim() : '';

if (!pageId) {
  console.error('Usage: node scripts/runM044cPreflight.mjs --page-id=<TOZON_PLAZA_PAGE_ID>');
  process.exit(1);
}

function readSecretSilently(promptText) {
  return new Promise((resolveSecret, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive TTY required for silent secret input.'));
      return;
    }
    process.stdout.write(promptText);
    const stdin = process.stdin;
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    let value = '';
    const onData = (ch) => {
      if (ch === '\r' || ch === '\n' || ch === '\u0004') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.stdout.write('\n');
        resolveSecret(value.trim());
        return;
      }
      if (ch === '\u0003') {
        stdin.setRawMode(false);
        stdin.pause();
        stdin.removeListener('data', onData);
        process.exit(130);
      }
      if (ch === '\u007f' || ch === '\b') {
        if (value.length > 0) value = value.slice(0, -1);
        return;
      }
      value += ch;
    };
    stdin.on('data', onData);
  });
}

function formatSafeError(err) {
  return {
    ok: false,
    code: err?.code || 'UNKNOWN_ERROR',
    message: err?.message || 'Error',
    metaDiagnostics: err?.metaDiagnostics || null,
  };
}

async function runStep(label, fn) {
  try {
    const data = await fn();
    console.log(`${label} [PASS]:`, JSON.stringify(data, null, 2));
    return { ok: true, data };
  } catch (err) {
    const diag = formatSafeError(err);
    console.error(`${label} [FAIL]:`, JSON.stringify(diag, null, 2));
    return { ok: false, error: diag };
  }
}

async function main() {
  console.log(`=== M04.4C Phase C1 Read-Only Meta Preflight (App=${APP_ID}, Page=${pageId}, Graph=v27.0) ===`);
  const inputToken = await readSecretSilently('Enter SYSTEM_USER or PAGE Access Token (hidden): ');
  const appSecret = await readSecretSilently('Enter META_LEAD_ADS_APP_SECRET (hidden): ');
  if (!inputToken || !appSecret) throw new Error('Missing required secret input');

  const cfg = resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'live',
    META_API_VERSION: 'v27.0',
  });
  const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: inputToken });

  const s1 = await runStep('[1/5] debug_token', () => provider.inspectTokenScopes({ appId: APP_ID, appSecret }));
  const s2 = await runStep('[2/5] Page Info', () => provider.validateConnection({ pageId }));

  let s3 = { ok: true, data: { skipped: true, reason: 'DIRECT_PAGE_TOKEN' } };
  if (s1.ok && s1.data?.type && s1.data.type !== 'PAGE') {
    s3 = await runStep('[3/5] Page Access Token Exchange (GET-only)', () => provider.resolvePageAccessToken({ pageId }));
  } else {
    console.log('[3/5] Page Access Token Exchange [SKIP]:', s3.data);
  }

  const s4 = await runStep('[4/5] leadgen_forms', () => provider.listPageLeadForms({ pageId, limit: 10 }));
  const s5 = await runStep('[5/5] subscribed_apps', () => provider.checkLeadgenSubscription({ pageId, appId: APP_ID }));

  const ready = Boolean(
    s1.ok && s1.data?.isValid && s1.data?.policyEval?.ready
    && s2.ok && s2.data?.connected
    && s3.ok && (s3.data?.skipped || s3.data?.resolved)
    && s4.ok
    && s5.ok && s5.data?.leadgenSubscribed,
  );
  console.log('\nC1 PREFLIGHT RESULT:', ready ? 'C1_READY_FOR_C2_C3' : 'C1_BLOCKED');
  process.exit(ready ? 0 : 1);
}

main().catch((err) => {
  console.error('[C1 PREFLIGHT FATAL]', formatSafeError(err));
  process.exit(1);
});
