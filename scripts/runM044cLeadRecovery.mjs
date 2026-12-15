#!/usr/bin/env node
/**
 * M04.4C-C4.4 — Controlled Single-Lead Recovery CLI (Dry-Run by default, Absolute UTC Guard)
 *
 * Recovers an EXISTING Meta Lead ID (1155146997509754) into the isolated
 * Marketing Sandbox Supabase DB (sxhbruwgjaeoritzpmkh) WITHOUT creating any new
 * lead in Meta and WITHOUT turning on Live Worker on Render.
 *
 * Safety invariants:
 * - Dry-run is DEFAULT. Requires explicit `--execute --confirm-sandbox-only` to write.
 * - Mandatory absolute UTC deadline `--expires-at=<ISO_UTC>` (max 15 min recommended).
 * - Hard allowlist: Page ID=1353508414520413, Form ID=1097543083291122.
 * - Hard Sandbox DB Guard: ONLY sxhbruwgjaeoritzpmkh (blocks Production yeslzrrcwgcqfxhgbrqk).
 * - Reads META_ACCESS_TOKEN from .env.marketing.local automatically (never prints it).
 * - Prompts silently (zero-echo TTY) for MARKETING_SANDBOX_DB_PASSWORD if not in env.
 * - Runs pre-check SQL -> single recovery -> repeat deduplication check -> post-check SQL.
 * - Zero secrets and zero raw PII in console output.
 */
import fs from 'node:fs';
import { resolve } from 'node:path';
import {
  resolveLeadAdsConfig,
  assertLiveWindowActive,
} from '../src/modules/marketing/leadAds/leadAds.config.js';
import { createPostgresSandboxClient } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';
import { LeadQueueRepository } from '../src/modules/marketing/leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../src/modules/marketing/leadAds/leadQueueWorker.service.js';
import { SandboxCrmIntakeService } from '../src/modules/marketing/leadAds/sandboxCrmIntake.service.js';
import { LiveMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/liveMetaLeadAds.provider.js';
import { resolveOrCreateRecoveryBinding } from '../src/modules/marketing/leadAds/recoveryBinding.helper.js';

const ALLOWED_PAGE_ID = '1353508414520413';
const ALLOWED_FORM_ID = '1097543083291122';
const DEFAULT_PROJECT_ID = 101;
const DEFAULT_ORG_ID = 1;
const ALLOWED_SANDBOX_REF = 'sxhbruwgjaeoritzpmkh';
const DEFAULT_SANDBOX_URI = `postgresql://postgres.${ALLOWED_SANDBOX_REF}@aws-1-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require`;

function getArg(name, fallback = '') {
  const prefix = `--${name}=`;
  const found = process.argv.find(a => a.startsWith(prefix));
  return found ? found.slice(prefix.length).trim() : fallback;
}

const hasFlag = (name) => process.argv.includes(`--${name}`);

function loadLocalMarketingEnv() {
  const envPath = resolve(process.cwd(), '.env.marketing.local');
  const out = {};
  if (!fs.existsSync(envPath)) return out;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim();
  }
  return out;
}

function readSecretSilently(promptText) {
  return new Promise((resolveSecret, reject) => {
    if (!process.stdin.isTTY) {
      reject(new Error('Interactive TTY required for silent Sandbox DB password input.'));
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
  const leadId = getArg('lead-id', '1155146997509754');
  const pageId = getArg('page-id', ALLOWED_PAGE_ID);
  const formId = getArg('form-id', ALLOWED_FORM_ID);
  const projectId = Number(getArg('project-id', String(DEFAULT_PROJECT_ID)));
  const organizationId = Number(getArg('org-id', String(DEFAULT_ORG_ID)));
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
    deduplication: 'UNIQUE(external_source, external_lead_id) in mkt_lead_ingest_queue',
    phoneValidation: 'STRICT (never weakened; dummy phones -> NEEDS_REVIEW)',
    autoStop: 'Single-shot CLI exits immediately after 1 lead + dedup check; Render stays in MOCK mode',
  };

  if (!execute) {
    console.log(JSON.stringify({ ok: true, dryRun: true, plan }, null, 2));
    return;
  }

  if (!confirmed) {
    throw new Error('Execute mode requires explicit --confirm-sandbox-only flag.');
  }

  const localEnv = loadLocalMarketingEnv();
  const metaToken = String(process.env.META_LEAD_ADS_PAGE_TOKEN || process.env.META_ACCESS_TOKEN || localEnv.META_ACCESS_TOKEN || '').trim();
  if (!metaToken) {
    throw new Error('Missing META_ACCESS_TOKEN in .env.marketing.local or environment.');
  }

  const dbUrl = String(process.env.MARKETING_SANDBOX_DATABASE_URL || DEFAULT_SANDBOX_URI).trim();
  if (!dbUrl.includes(ALLOWED_SANDBOX_REF)) {
    throw new Error(`Sandbox isolation guard: DB URL must target ${ALLOWED_SANDBOX_REF} only.`);
  }
  let dbPassword = String(process.env.MARKETING_SANDBOX_DB_PASSWORD || '').trim();
  const hasInlinePassword = /:\/\/[^:@]+:[^@]+@/.test(dbUrl);
  if (!dbPassword && !hasInlinePassword) {
    dbPassword = await readSecretSilently(`Enter Supabase Sandbox (${ALLOWED_SANDBOX_REF}) DB password (hidden): `);
    if (!dbPassword) throw new Error('Empty Sandbox DB password.');
  }

  // Fail-closed Production DB guard inside createPostgresSandboxClient
  const pgClient = createPostgresSandboxClient(dbUrl, {
    passwordOverride: dbPassword,
  });

  try {
    // 1. Pre-check SQL proofs
    const preQueue = await pgClient.query(
      'SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_ingest_queue WHERE external_lead_id = $1',
      [leadId],
    );
    const preLead = await pgClient.query(
      'SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads WHERE first_external_lead_id = $1 OR last_external_lead_id = $1',
      [leadId],
    );
    const preTotal = await pgClient.query(
      'SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads',
    );

    const queueRepo = new LeadQueueRepository(pgClient);
    const intake = new SandboxCrmIntakeService({ pgClient });
    const provider = new LiveMetaLeadAdsProvider({ config: cfg, pageAccessToken: metaToken });

    // Safe, idempotent, fail-closed binding resolution (reuses exact matching active binding)
    const bindingResolution = await resolveOrCreateRecoveryBinding({
      queueRepo,
      organizationId,
      projectId,
      channelType: 'META_LEAD_ADS',
      metaPageId: pageId,
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: formId,
      slaFirstContactMinutes: 15,
    });
    const activeBinding = bindingResolution.binding;

    // 2. First enqueue + normal worker processing
    const enq1 = await queueRepo.enqueueEvent({
      bindingId: activeBinding.id,
      projectId: Number(activeBinding.project_id),
      externalSource: 'META_LEAD_ADS',
      externalLeadId: leadId,
      metaPageId: pageId,
      metaAdAccountId: activeBinding.meta_ad_account_id,
      metaFormId: formId,
      status: 'RECEIVED',
      maxAttempts: 3,
      sanitizedPayload: {
        leadgen_id: leadId,
        page_id: pageId,
        form_id: formId,
        recovery_source: 'M04_4C_C4_4_CONTROLLED_RECOVERY',
      },
    });

    let processed = null;
    if (!enq1.duplicate) {
      const worker = new LeadQueueWorkerService({
        queueRepo,
        provider,
        config: cfg,
        workerId: 'c4-4-single-shot-recovery',
        crmIntakeAdapter: intake,
      });
      processed = await worker.processNextJob();
    }

    // 3. Repeat enqueue of the SAME Lead ID -> deduplication proof
    const enq2 = await queueRepo.enqueueEvent({
      bindingId: activeBinding.id,
      projectId: Number(activeBinding.project_id),
      externalSource: 'META_LEAD_ADS',
      externalLeadId: leadId,
      metaPageId: pageId,
      metaAdAccountId: activeBinding.meta_ad_account_id,
      metaFormId: formId,
      status: 'RECEIVED',
      maxAttempts: 3,
      sanitizedPayload: {
        leadgen_id: leadId,
        page_id: pageId,
        form_id: formId,
        recovery_source: 'M04_4C_C4_4_DEDUP_RECHECK',
      },
    });

    // 4. Post-check SQL proofs (strictly non-PII columns)
    const postQueue = await pgClient.query(
      `SELECT id, external_source, external_lead_id, meta_page_id, meta_form_id, project_id,
              status, attempts, last_error_code, received_at, completed_at
       FROM public.mkt_lead_ingest_queue
       WHERE external_lead_id = $1`,
      [leadId],
    );
    const postLead = await pgClient.query(
      `SELECT id, project_id, source_code, stage, intake_status, review_reason,
              first_external_lead_id, last_external_lead_id, first_page_id, first_form_id,
              assigned_manager_id, touchpoint_count, received_at
       FROM public.mkt_sandbox_leads
       WHERE first_external_lead_id = $1 OR last_external_lead_id = $1`,
      [leadId],
    );
    const postTotal = await pgClient.query(
      'SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads',
    );

    console.log(JSON.stringify({
      ok: true,
      executedAtUtc: new Date().toISOString(),
      sandboxRef: ALLOWED_SANDBOX_REF,
      leadId,
      bindingResolution: {
        action: bindingResolution.action,
        bindingId: activeBinding.id,
        organizationId: Number(activeBinding.organization_id),
        projectId: Number(activeBinding.project_id),
        metaPageId: activeBinding.meta_page_id,
        metaFormId: activeBinding.meta_form_id,
      },
      preCheckSql: {
        queueRowsForLead: preQueue.rows[0]?.cnt ?? null,
        sandboxLeadsForLead: preLead.rows[0]?.cnt ?? null,
        totalSandboxLeadsBefore: preTotal.rows[0]?.cnt ?? null,
      },
      firstRun: {
        enqueued: !enq1.duplicate,
        duplicate: Boolean(enq1.duplicate),
        outcome: processed?.outcome || null,
        intakeAction: processed?.intakeResult?.action || null,
        intakeStatus: processed?.intakeResult?.intakeStatus || null,
        errorCode: processed?.errorCode || null,
      },
      secondRunDedupCheck: {
        enqueued: !enq2.duplicate,
        duplicate: Boolean(enq2.duplicate),
      },
      postCheckSql: {
        queueRowsForLead: postQueue.rows,
        sandboxLeadRowsForLead: postLead.rows,
        totalSandboxLeadsAfter: postTotal.rows[0]?.cnt ?? null,
      },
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
