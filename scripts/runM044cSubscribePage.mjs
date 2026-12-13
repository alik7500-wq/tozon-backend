#!/usr/bin/env node
/**
 * M04.4C Phase C2 — Controlled Meta Page `leadgen` Subscription CLI (dry-run by default)
 *
 * - Default mode is DRY-RUN (strictly GET-only, sends ZERO POST requests).
 * - Actual POST requires BOTH `--execute` AND `--i-confirm-dry-run-passed`.
 * - Targets ONLY confirmed TOZON PLAZA Page ID `1353508414520413` and App ID `1693612795557994`.
 * - Exchanges SYSTEM_USER Token -> Page Access Token in memory (GET-only).
 * - Zero-echo prompts for token and App Secret (never logged or saved).
 *
 * Usage (dry-run — default):
 *   node scripts/runM044cSubscribePage.mjs
 *
 * Usage (execute — ONLY after owner approves dry-run output):
 *   node scripts/runM044cSubscribePage.mjs --execute --i-confirm-dry-run-passed
 */
import { LiveMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/liveMetaLeadAds.provider.js';
import { resolveLeadAdsConfig } from '../src/modules/marketing/leadAds/leadAds.config.js';
import {
  TOZON_META_APP_ID,
  TOZON_PLAZA_PAGE_ID,
  runPageLeadgenSubscription,
} from '../src/modules/marketing/leadAds/pageSubscription.service.js';

function getArg(name, fallback) {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : fallback;
}

const wantsExecute = process.argv.includes('--execute');
const confirmedDryRun = process.argv.includes('--i-confirm-dry-run-passed');

if (wantsExecute && !confirmedDryRun) {
  console.error('Refused: --execute requires explicit --i-confirm-dry-run-passed after owner reviews dry-run output.');
  process.exit(1);
}

const mode = wantsExecute && confirmedDryRun ? 'execute' : 'dry-run';
const pageId = getArg('page-id', TOZON_PLAZA_PAGE_ID);
const appId = getArg('app-id', TOZON_META_APP_ID);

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
  console.log(`=== M04.4C Phase C2 Page Leadgen Subscription (mode=${mode.toUpperCase()}, App=${appId}, Page=${pageId}, Graph=v27.0) ===`);
  const inputToken = await readSecretSilently('Enter SYSTEM_USER or PAGE Access Token (hidden): ');
  const appSecret = await readSecretSilently('Enter META_LEAD_ADS_APP_SECRET (hidden): ');
  if (!inputToken || !appSecret) throw new Error('Missing required secret input');

  const cfg = resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'live',
    META_API_VERSION: 'v27.0',
  });
  const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: inputToken });

  const result = await runPageLeadgenSubscription({
    provider,
    pageId,
    appId,
    appSecret,
    mode,
  });

  console.log('[RESULT]:', JSON.stringify(result, null, 2));
}

main().catch((err) => {
  console.error('[SUBSCRIBE PAGE ERROR]', {
    code: err?.code || 'UNKNOWN_ERROR',
    message: err?.message || 'Error',
    metaDiagnostics: err?.metaDiagnostics || null,
  });
  process.exit(1);
});
