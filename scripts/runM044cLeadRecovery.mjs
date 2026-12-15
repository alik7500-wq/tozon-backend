#!/usr/bin/env node
/**
 * M04.4C-C4.3 — Controlled Single-Lead Recovery CLI (Dry-Run by default, Absolute UTC Guard)
 *
 * Recovers an EXISTING Meta Lead ID (e.g. 1155146997509754) into the isolated
 * Marketing Sandbox Supabase DB (sxhbruwgjaeoritzpmkh) WITHOUT creating any new
 * lead in Meta and WITHOUT leaving Live Worker running on Render.
 *
 * Safety invariants:
 * - Dry-run is DEFAULT. Requires explicit `--execute` + `--confirm-sandbox-only` to write.
 * - Mandatory absolute UTC deadline `--expires-at=<ISO_UTC>` (checked via assertLiveWindowActive).
 * - Hard allowlist: Page ID=1353508414520413, Form ID=1097543083291122.
 * - Hard Sandbox DB Guard via createPostgresSandboxClient (blocks Production yeslzrrcwgcqfxhgbrqk).
 * - Strict DB deduplication on external_lead_id (re-running is idempotent, 0 duplicates).
 * - Phone validation is NEVER weakened (dummy phones route to NEEDS_REVIEW).
 * - Zero secrets and zero raw PII in console output.
 *
 * Usage (Dry-Run):
 *   node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --expires-at=2026-12-16T00:00:00Z
 *
 * Usage (Execute — ONLY after explicit Owner approval):
 *   node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --expires-at=<ISO_UTC> --execute --confirm-sandbox-only
 */
import {
  resolveLeadAdsConfig,
  assertLiveWindowActive,
} from '../src/modules/marketing/leadAds/leadAds.config.js';
import { createPostgresSandboxClient } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';
import { LeadQueueRepository } from '../src/modules/marketing/leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../src/modules/marketing/leadAds/leadQueueWorker.service.js';
import { SandboxCrmIntakeService } from '../src/modules/marketing/leadAds/sandboxCrmIntake.service.js';
import { LiveMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/liveMetaLeadAds.provider.js';

const ALLOWED_PAGE_ID = '1353508414520413';
const ALLOWED_FORM_ID = '1097543083291122';
const DEFAULT_PROJECT_ID = 101;
const ALLOWED_SANDBOX_REF = 'sxhbruwgjaeoritzpmkh';

function getArg(name, fallback = '') {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : fallback;
}

const hasFlag = (name) => process.argv.includes(`--${name}`);

async function main() {
  const leadId = getArg('lead-id', '1155146997509754');
  const pageId = getArg('page-id', ALLOWED_PAGE_ID);
  const formId = getArg('form-id', ALLOWED_FORM_ID);
  const projectId = Number(getArg('project-id', String(DEFAULT_PROJECT_ID)));
  const expiresAt = getArg('expires-at', '');
  const execute = hasFlag('execute');
  const confirmed = hasFlag('confirm-sandbox-only');

  if (!/^\d{6,30}$/.test(leadId)) {
    throw new Error(`Invalid --lead-id: ${leadId}`);
  }
  if (pageId !== ALLOWED_PAGE_ID || formId !== ALLOWED_FORM_ID) {
    throw new Error(`Allowlist violation: only Page=${ALLOWED_PAGE_ID} and Form=${ALLOWED_FORM_ID} are permitted.`);
  }

  const cfg = resolveLeadAdsConfig({
    MARKETING_LEAD_ADS_ENABLED: 'true',
    MARKETING_LEAD_ADS_PROVIDER: 'live',
    MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
    MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: expiresAt,
    MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS: ALLOWED_PAGE_ID,
    MARKETING_LEAD_ADS_ALLOWED_FORM_IDS: ALLOWED_FORM_ID,
    META_API_VERSION: 'v27.0',
  });

  // Fail-closed: blocks missing, invalid, or expired absolute UTC deadline
  const winState = assertLiveWindowActive(cfg);

  const plan = {
    mode: execute ? 'EXECUTE' : 'DRY_RUN',
    leadId,
    pageId,
    formId,
    projectId,
    allowedSandboxRef: ALLOWED_SANDBOX_REF,
    liveWindowStatus: winState.status,
    liveWindowExpiresAt: winState.expiresAtIso,
    deduplication: 'UNIQUE(external_lead_id) in mkt_lead_ingest_queue',
    phoneValidation: 'STRICT (never weakened; dummy phones -> NEEDS_REVIEW)',
    autoStop: 'Single-shot CLI exits immediately after 1 lead; Render stays in MOCK mode',
  };

  if (!execute) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }

  if (!confirmed) {
    throw new Error('Execute mode requires explicit --confirm-sandbox-only flag.');
  }

  const dbUrl = String(process.env.MARKETING_SANDBOX_DATABASE_URL || '').trim();
  if (!dbUrl || !dbUrl.includes(ALLOWED_SANDBOX_REF)) {
    throw new Error(`Sandbox isolation guard: MARKETING_SANDBOX_DATABASE_URL must target ${ALLOWED_SANDBOX_REF} only.`);
  }
  const metaToken = String(process.env.META_LEAD_ADS_PAGE_TOKEN || process.env.META_ACCESS_TOKEN || '').trim();
  if (!metaToken) {
    throw new Error('Missing META_LEAD_ADS_PAGE_TOKEN or META_ACCESS_TOKEN in process environment.');
  }

  // Fail-closed Production DB guard inside createPostgresSandboxClient
  const pgClient = createPostgresSandboxClient(dbUrl, {
    passwordOverride: process.env.MARKETING_SANDBOX_DB_PASSWORD || '',
  });

  try {
    const queueRepo = new LeadQueueRepository(pgClient);
    const intake = new SandboxCrmIntakeService({ pgClient });
    const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: metaToken });

    await queueRepo.upsertChannelBinding({
      projectId,
      metaPageId: pageId,
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: formId,
      slaFirstContactMinutes: 15,
    });
    const bindingRes = await queueRepo.resolveActiveBinding({
      channelType: 'META_LEAD_ADS',
      metaPageId: pageId,
      metaFormId: formId,
    });
    if (bindingRes.status !== 'MATCHED') {
      throw new Error(`Channel binding not matched: ${bindingRes.status}`);
    }

    const enq = await queueRepo.enqueueEvent({
      bindingId: bindingRes.binding.id,
      projectId: Number(bindingRes.binding.project_id),
      externalSource: 'META_LEAD_ADS',
      externalLeadId: leadId,
      metaPageId: pageId,
      metaAdAccountId: bindingRes.binding.meta_ad_account_id,
      metaFormId: formId,
      status: 'RECEIVED',
      maxAttempts: 3,
      sanitizedPayload: {
        leadgen_id: leadId,
        page_id: pageId,
        form_id: formId,
        recovery_source: 'M04_4C_C4_3_CONTROLLED_RECOVERY',
      },
    });

    if (enq.duplicate) {
      console.log(JSON.stringify({
        ok: true,
        action: 'DEDUPLICATED_ALREADY_EXISTS',
        leadId,
        duplicate: true,
      }, null, 2));
      return;
    }

    const worker = new LeadQueueWorkerService({
      queueRepo,
      provider,
      config: cfg,
      workerId: 'c4-3-single-shot-recovery',
      crmIntakeAdapter: intake,
    });

    const processed = await worker.processNextJob();
    console.log(JSON.stringify({
      ok: true,
      action: 'RECOVERED_AND_PROCESSED',
      leadId,
      outcome: processed?.outcome || null,
      projectId: processed?.projectId || null,
      intakeAction: processed?.intakeResult?.action || null,
      intakeStatus: processed?.intakeResult?.intakeStatus || null,
      leadRowId: processed?.intakeResult?.leadId || null,
      contactRowId: processed?.intakeResult?.contactId || null,
      errorCode: processed?.errorCode || null,
    }, null, 2));
  } finally {
    await pgClient.close();
  }
}

main().catch((err) => {
  console.error(JSON.stringify({
    ok: false,
    code: err?.code || 'RECOVERY_ERROR',
    message: err?.message || 'Unknown error',
  }, null, 2));
  process.exit(1);
});
