#!/usr/bin/env node
/**
 * M04.4C Phases C2–C4 — Controlled Single-Lead Live Meta E2E & Recovery Sync Runner
 *
 * - Strictly targets Sandbox Supabase `sxhbruwgjaeoritzpmkh` ONLY (NEVER Production).
 * - Requires explicit owner approval flag `--i-approve-live-meta-test-lead`.
 * - Processes AT MOST 1 lead (the owner's synthetic test lead from Meta Lead Ads Testing Tool).
 * - Runs AT MOST 1 page of Recovery Sync (`maxPages=1, windowDays=1`) to verify dedup & checkpoint.
 * - Permanent worker on Render remains OFF.
 * - Zero-echo prompts for DB password and META_LEAD_ADS_PAGE_TOKEN (never printed or saved).
 *
 * Usage:
 *   node scripts/runM044cLiveE2e.mjs --i-approve-live-meta-test-lead --page-id=<PAGE_ID> --form-id=<FORM_ID> [--project-id=3]
 */
import { createPostgresSandboxClient } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';
import { LeadQueueRepository } from '../src/modules/marketing/leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../src/modules/marketing/leadAds/leadQueueWorker.service.js';
import { LeadRecoverySyncService } from '../src/modules/marketing/leadAds/recoverySync.service.js';
import { LiveMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/liveMetaLeadAds.provider.js';
import { SandboxCrmIntakeService } from '../src/modules/marketing/leadAds/sandboxCrmIntake.service.js';
import { resolveLeadAdsConfig } from '../src/modules/marketing/leadAds/leadAds.config.js';

const EXPECTED_REF = 'sxhbruwgjaeoritzpmkh';
const POOLER_HOST = 'aws-1-eu-central-1.pooler.supabase.com';

function getArg(name, fallback = '') {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : fallback;
}

if (!process.argv.includes('--i-approve-live-meta-test-lead')) {
  console.error('Refused: requires explicit owner authorization flag --i-approve-live-meta-test-lead.');
  process.exit(1);
}

const pageId = getArg('page-id');
const formId = getArg('form-id');
const projectId = Number(getArg('project-id', '3'));

if (!pageId || !formId) {
  console.error('Usage: node scripts/runM044cLiveE2e.mjs --i-approve-live-meta-test-lead --page-id=<PAGE_ID> --form-id=<FORM_ID> [--project-id=3]');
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
  console.log(`=== M04.4C Controlled Single-Lead Live E2E (Sandbox=${EXPECTED_REF}, Project=${projectId}, Page=${pageId}, Form=${formId}) ===`);
  const dbPassword = await readSecretSilently('Enter Supabase Sandbox DB password (hidden): ');
  const pageToken = await readSecretSilently('Enter META_LEAD_ADS_PAGE_TOKEN (hidden): ');
  if (!dbPassword || !pageToken) throw new Error('Missing required secret input');

  const pgClient = createPostgresSandboxClient(
    `postgresql://postgres.${EXPECTED_REF}@${POOLER_HOST}:6543/postgres?sslmode=require`,
    { passwordOverride: dbPassword },
  );

  try {
    const repo = new LeadQueueRepository(pgClient);
    const intake = new SandboxCrmIntakeService({ pgClient });

    // Phase C2: Ensure active Page -> Form -> Project binding exists in Sandbox ONLY
    const existingBinding = await repo.resolveActiveBinding({ channelType: 'META_LEAD_ADS', metaPageId: pageId, metaFormId: formId });
    if (existingBinding.status === 'NOT_FOUND') {
      const created = await repo.upsertChannelBinding({
        projectId,
        metaPageId: pageId,
        metaAdAccountId: 'act_1487124836940471',
        metaFormId: formId,
        slaFirstContactMinutes: 15,
      });
      console.log('[C2] Created Sandbox binding:', { id: created.id, projectId, pageId, formId });
    } else {
      console.log('[C2] Existing active Sandbox binding verified:', { id: existingBinding.binding?.id, projectId: existingBinding.binding?.project_id });
    }

    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_RECOVERY_ENABLED: 'true',
      META_API_VERSION: 'v27.0',
    });
    const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: pageToken });

    // Phase C3: Process AT MOST 1 queued test lead
    const worker = new LeadQueueWorkerService({
      queueRepo: repo,
      provider,
      config: cfg,
      workerId: `m044c-live-single-${Date.now()}`,
      crmIntakeAdapter: intake,
    });
    const result = await worker.processNextJob();
    console.log('[C3] Controlled Single-Job Live Result (zero PII):', result
      ? {
        outcome: result.outcome,
        queueEventId: result.job?.id || null,
        projectId: result.job?.project_id ? Number(result.job.project_id) : null,
        crmLeadId: result.intakeResult?.crmLeadId ?? null,
        intakeAction: result.intakeResult?.action ?? null,
        intakeStatus: result.intakeResult?.intakeStatus ?? null,
        hasCampaignId: Boolean(result.job?.meta_campaign_id),
        hasAdId: Boolean(result.job?.meta_ad_id),
        testToolAdIdsNote: (!result.job?.meta_campaign_id || !result.job?.meta_ad_id) ? 'UNVERIFIED_ON_TEST_TOOL' : 'PRESENT',
      }
      : { outcome: 'QUEUE_EMPTY_SUBMIT_TEST_LEAD_FIRST' });

    // Phase C4: Bounded 1-page Recovery Sync check (verifies dedup + persistent checkpoint)
    const recovery = new LeadRecoverySyncService({ queueRepo: repo, provider, config: cfg });
    const syncReport = await recovery.syncForm({ metaPageId: pageId, formId, windowDays: 1, maxPages: 1, pageSize: 10 });
    console.log('[C4] Bounded Recovery Sync Report:', syncReport);
  } finally {
    await pgClient.close();
  }
}

main().catch((err) => {
  console.error('[M04.4C LIVE E2E ERROR]', err.code || 'ERROR', err.message);
  process.exit(1);
});
