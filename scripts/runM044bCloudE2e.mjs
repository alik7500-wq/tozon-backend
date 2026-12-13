#!/usr/bin/env node
/**
 * M04.4B — Controlled Cloud Sandbox E2E Acceptance Script (Mock Provider ONLY)
 *
 * - Strictly targets Render `tozon-marketing-webhook-sandbox` + Supabase `sxhbruwgjaeoritzpmkh`.
 * - Uses ONLY synthetic data & MockMetaLeadAdsProvider (NEVER calls Live Meta API).
 * - Preserves existing quarantined Meta test event untouched.
 * - Zero-echo prompts for DB password and Meta App Secret (never displayed, logged, or saved).
 * - Requires explicit owner approval before running (--i-approve-controlled-mock-worker).
 *
 * Usage:
 *   node scripts/runM044bCloudE2e.mjs --i-approve-controlled-mock-worker
 */
import { createPostgresSandboxClient } from '../src/modules/marketing/leadAds/postgresSandboxClient.js';
import { LeadQueueRepository } from '../src/modules/marketing/leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../src/modules/marketing/leadAds/leadQueueWorker.service.js';
import { MockMetaLeadAdsProvider } from '../src/modules/marketing/leadAds/mockMetaLeadAds.provider.js';
import { SandboxCrmIntakeService } from '../src/modules/marketing/leadAds/sandboxCrmIntake.service.js';
import { computeMetaSignature256 } from '../src/modules/marketing/leadAds/leadWebhook.service.js';
import { resolveLeadAdsConfig } from '../src/modules/marketing/leadAds/leadAds.config.js';

const EXPECTED_REF = 'sxhbruwgjaeoritzpmkh';
const POOLER_HOST = 'aws-1-eu-central-1.pooler.supabase.com';
const RENDER_URL = 'https://tozon-marketing-webhook-sandbox.onrender.com';

if (!process.argv.includes('--i-approve-controlled-mock-worker')) {
  console.error('Refused: pass --i-approve-controlled-mock-worker after owner authorization.');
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
        resolveSecret(value);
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

async function sendSignedWebhook(appSecret, { leadgenId, pageId, formId, adId = 'synth_ad_01', adsetId = 'synth_adset_01' }) {
  const bodyStr = JSON.stringify({
    object: 'page',
    entry: [{
      id: pageId,
      time: Math.floor(Date.now() / 1000),
      changes: [{
        field: 'leadgen',
        value: { leadgen_id: leadgenId, page_id: pageId, form_id: formId, ad_id: adId, adgroup_id: adsetId, created_time: Math.floor(Date.now() / 1000) },
      }],
    }],
  });
  const sig = computeMetaSignature256(Buffer.from(bodyStr, 'utf8'), appSecret);
  const res = await fetch(`${RENDER_URL}/api/marketing/webhooks/meta-leadgen`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Hub-Signature-256': sig },
    body: bodyStr,
  });
  return { status: res.status, body: await res.json() };
}

async function main() {
  const runTag = `m044b_${Date.now()}`;
  console.log(`=== M04.4B Controlled Cloud E2E Acceptance (runTag=${runTag}) ===`);

  const healthRes = await fetch(`${RENDER_URL}/health`);
  const health = await healthRes.json();
  console.log('[1] Live Render /health:', healthRes.status, health);
  if (healthRes.status !== 200 || !health.ok || !health.dbReachable || !health.isMock) {
    throw new Error('Render /health pre-check failed');
  }

  const dbPassword = await readSecretSilently('Enter Supabase Sandbox DB password (hidden): ');
  const appSecret = await readSecretSilently('Enter Meta App Secret for HMAC signing (hidden): ');
  if (!dbPassword || !appSecret) throw new Error('Missing required secret input');

  const pgClient = createPostgresSandboxClient(
    `postgresql://postgres.${EXPECTED_REF}@${POOLER_HOST}:6543/postgres?sslmode=require`,
    { passwordOverride: dbPassword },
  );

  try {
    const repo = new LeadQueueRepository(pgClient);
    const intake = new SandboxCrmIntakeService({ pgClient });

    // Ensure synthetic bindings for Project 101 and Project 102 exist (non-conflicting)
    const p1Page = `synth_p101_${runTag}`;
    const p2Page = `synth_p102_${runTag}`;
    await repo.upsertChannelBinding({ projectId: 101, metaPageId: p1Page, metaFormId: 'synth_f101', slaFirstContactMinutes: 15 });
    await repo.upsertChannelBinding({ projectId: 102, metaPageId: p2Page, metaFormId: 'synth_f102', slaFirstContactMinutes: 20 });

    // Build synthetic Mock leads (9 independent for Round-Robin + 1 TG repeat + 1 cross-project + 1 bad phone)
    const leadsById = {};
    const toSend = [];
    for (let i = 1; i <= 9; i += 1) {
      const id = `${runTag}_rr_${i}`;
      leadsById[id] = {
        externalLeadId: id,
        platform: i % 2 === 0 ? 'ig' : 'fb',
        createdTime: new Date().toISOString(),
        pageId: p1Page,
        formId: 'synth_f101',
        adId: `synth_ad_${i}`,
        adsetId: 'synth_adset_101',
        campaignId: 'synth_camp_101',
        fieldData: [
          { name: i % 2 === 0 ? 'ному_насаб' : 'фио', values: [i % 2 === 0 ? `Харидори Санҷишӣ ${i}` : `Синт Клиент ${i}`] },
          { name: i % 2 === 0 ? 'рақами_телефон' : 'телефон', values: [`+992927${String(Date.now()).slice(-5)}${i}`] },
        ],
      };
      toSend.push({ leadgenId: id, pageId: p1Page, formId: 'synth_f101' });
    }

    const client1Phone = leadsById[`${runTag}_rr_1`].fieldData[1].values[0];
    const repeatId = `${runTag}_repeat_1`;
    leadsById[repeatId] = {
      externalLeadId: repeatId,
      platform: 'ig',
      createdTime: new Date().toISOString(),
      pageId: p1Page,
      formId: 'synth_f101',
      adId: 'synth_ad_repeat',
      adsetId: 'synth_adset_repeat',
      campaignId: 'synth_camp_repeat',
      fieldData: [{ name: 'ному_насаб', values: ['Харидори Такрорӣ'] }, { name: 'рақами_телефон', values: [client1Phone] }],
    };
    toSend.push({ leadgenId: repeatId, pageId: p1Page, formId: 'synth_f101' });

    const crossId = `${runTag}_cross_102`;
    leadsById[crossId] = {
      externalLeadId: crossId,
      platform: 'fb',
      createdTime: new Date().toISOString(),
      pageId: p2Page,
      formId: 'synth_f102',
      adId: 'synth_ad_102',
      adsetId: 'synth_adset_102',
      campaignId: 'synth_camp_102',
      fieldData: [{ name: 'full_name', values: ['Синт Клиент 1'] }, { name: 'phone_number', values: [client1Phone] }],
    };
    toSend.push({ leadgenId: crossId, pageId: p2Page, formId: 'synth_f102' });

    const badPhoneId = `${runTag}_bad_phone`;
    leadsById[badPhoneId] = {
      externalLeadId: badPhoneId,
      platform: 'fb',
      createdTime: new Date().toISOString(),
      pageId: p1Page,
      formId: 'synth_f101',
      fieldData: [{ name: 'full_name', values: ['Bad Phone'] }, { name: 'phone_number', values: ['123'] }],
    };
    toSend.push({ leadgenId: badPhoneId, pageId: p1Page, formId: 'synth_f101' });

    // Send all signed webhooks to live Render + 1 duplicate of rr_1
    let enqueuedTotal = 0;
    for (const item of toSend) {
      const r = await sendSignedWebhook(appSecret, item);
      if (r.status !== 200 || r.body?.data?.enqueued !== 1) {
        throw new Error(`Webhook failed for ${item.leadgenId}: ${JSON.stringify(r)}`);
      }
      enqueuedTotal += 1;
    }
    const dupRes = await sendSignedWebhook(appSecret, toSend[0]);
    console.log('[2] Live Render Webhooks:', { enqueuedTotal, duplicateCheck: dupRes.body?.data?.duplicates === 1 });

    // Run controlled Mock Worker batch ONLY for our newly enqueued jobs
    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'false',
      MARKETING_LEAD_ADS_PROVIDER: 'mock',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      META_LEAD_ADS_APP_SECRET: appSecret,
    });
    const worker = new LeadQueueWorkerService({
      queueRepo: repo,
      provider: new MockMetaLeadAdsProvider({ leadsById }),
      config: cfg,
      workerId: `controlled-mock-${runTag}`,
      crmIntakeAdapter: intake,
    });

    const outcomes = [];
    for (let i = 0; i < toSend.length; i += 1) {
      const r = await worker.processNextJob();
      outcomes.push({ outcome: r?.outcome, action: r?.intakeResult?.action, status: r?.intakeResult?.intakeStatus });
    }
    console.log('[3] Controlled Mock Worker Outcomes:', outcomes);

    // Cloud SQL verification
    const rrDist = await pgClient.query(`
      SELECT m.manager_code, m.is_active, COUNT(l.id)::int AS assigned_in_run
      FROM public.mkt_sandbox_managers m
      LEFT JOIN public.mkt_sandbox_leads l
        ON l.assigned_manager_id = m.id AND l.first_external_lead_id LIKE $1
      WHERE m.project_id = 101
      GROUP BY m.manager_code, m.is_active
      ORDER BY m.manager_code
    `, [`${runTag}_%`]);

    const summary = await pgClient.query(`
      SELECT
        (SELECT COUNT(*)::int FROM public.mkt_lead_ingest_queue WHERE external_lead_id LIKE $1 AND status = 'COMPLETED') AS completed_queue,
        (SELECT COUNT(*)::int FROM public.mkt_lead_ingest_queue WHERE status = 'QUARANTINED') AS quarantined_preserved,
        (SELECT COUNT(*)::int FROM public.mkt_sandbox_leads WHERE first_external_lead_id LIKE $1) AS sandbox_leads_created,
        (SELECT COUNT(*)::int FROM public.mkt_sandbox_leads WHERE first_external_lead_id LIKE $1 AND intake_status = 'NEEDS_REVIEW') AS needs_review_leads,
        (SELECT COUNT(*)::int FROM public.mkt_lead_touchpoints WHERE external_lead_id LIKE $1) AS touchpoints_recorded
    `, [`${runTag}_%`]);

    console.log('[4] Project 101 Round-Robin Distribution:', rrDist.rows);
    console.log('[5] Cloud SQL Reconciliation:', summary.rows[0]);
  } finally {
    await pgClient.close();
  }
}

main().catch((err) => {
  console.error('[ERROR]', err.message);
  process.exit(1);
});
