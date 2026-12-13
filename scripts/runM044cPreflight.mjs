#!/usr/bin/env node
/**
 * M04.4C Phase C1 — Read-Only Meta Lead Ads Preflight Verifier
 *
 * - Strictly GET-only: NEVER mutates subscriptions, campaigns, or ads, and NEVER fetches buyer PII.
 * - Zero-echo prompts for META_LEAD_ADS_PAGE_TOKEN and META_LEAD_ADS_APP_SECRET.
 * - Verifies:
 *   1. Token validity, type, expiry & scopes (mandatory vs forbidden ads_management/business_management).
 *   2. TOZON PLAZA Page ownership (GET /{page_id}?fields=id,name).
 *   3. Lead Forms visibility (GET /{page_id}/leadgen_forms — confirms leads_retrieval & Leads Access).
 *   4. App 1693612795557994 `leadgen` webhook subscription (GET /{page_id}/subscribed_apps).
 *
 * Usage:
 *   node scripts/runM044cPreflight.mjs --page-id=<TOZON_PLAZA_PAGE_ID>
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

async function main() {
  console.log(`=== M04.4C Phase C1 Read-Only Meta Preflight (App=${APP_ID}, Page=${pageId}) ===`);
  const pageToken = await readSecretSilently('Enter META_LEAD_ADS_PAGE_TOKEN (hidden): ');
  const appSecret = await readSecretSilently('Enter META_LEAD_ADS_APP_SECRET (hidden): ');
  if (!pageToken || !appSecret) throw new Error('Missing required secret input');

  const cfg = resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'live',
    META_API_VERSION: 'v27.0',
  });
  const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: pageToken });

  const tokenInfo = await provider.inspectTokenScopes({ appId: APP_ID, appSecret });
  console.log('[1] Token & Permission Audit:', tokenInfo);

  const pageInfo = await provider.validateConnection({ pageId });
  console.log('[2] Page Ownership:', pageInfo);

  const forms = await provider.listPageLeadForms({ pageId, limit: 10 });
  console.log('[3] Leadgen Forms Accessible:', forms);

  const sub = await provider.checkLeadgenSubscription({ pageId, appId: APP_ID });
  console.log('[4] Page leadgen Subscription:', sub);

  const ready = tokenInfo.isValid && tokenInfo.policyEval.ready && pageInfo.connected && sub.leadgenSubscribed;
  console.log('\nC1 PREFLIGHT RESULT:', ready ? 'C1_READY_FOR_C2_C3' : 'C1_BLOCKED');
}

main().catch((err) => {
  console.error('[C1 PREFLIGHT ERROR]', err.code || 'ERROR', err.message);
  process.exit(1);
});
