import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { LeadQueueRepository } from '../leadAds/leadQueue.repository.js';
import { LeadQueueWorkerService } from '../leadAds/leadQueueWorker.service.js';
import { SandboxCrmIntakeService } from '../leadAds/sandboxCrmIntake.service.js';
import { resolveLeadAdsConfig } from '../leadAds/leadAds.config.js';
import { resolveOrCreateRecoveryBinding } from '../leadAds/recoveryBinding.helper.js';

const MIGRATIONS_DIR = resolve(process.cwd(), 'src/db/migrations');
const ALL_MIGRATIONS = [
  '085_mkt_lead_channel_bindings.sql',
  '086_mkt_lead_ingest_queue.sql',
  '087_mkt_lead_touchpoints.sql',
  '088_mkt_deal_attributions.sql',
  '089_mkt_lead_persistent_recovery.sql',
  '090_mkt_sandbox_crm_intake.sql',
];

async function createIsolatedPg() {
  const pg = new PGlite();
  for (const f of ALL_MIGRATIONS) {
    await pg.exec(readFileSync(resolve(MIGRATIONS_DIR, f), 'utf8'));
  }
  return pg;
}

describe('M04.4C-C4.4.1 — Recovery Binding Conflict Fix & Idempotent Recovery', () => {
  it('1. reuses existing matching active binding (Page=1353508414520413, Form=1097543083291122, Project=101, Org=1) without mutating or duplicating it', async () => {
    const pg = await createIsolatedPg();
    const repo = new LeadQueueRepository(pg);

    const existing = await repo.upsertChannelBinding({
      projectId: 101,
      metaPageId: '1353508414520413',
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: '1097543083291122',
      slaFirstContactMinutes: 15,
    });

    // Repeated calls must reuse the EXACT existing binding row without throwing MARKETING_BINDING_CONFLICT
    const r1 = await resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    });
    const r2 = await resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    });

    expect(r1.action).toBe('REUSED_EXISTING_BINDING');
    expect(r2.action).toBe('REUSED_EXISTING_BINDING');
    expect(r1.binding.id).toBe(existing.id);
    expect(r2.binding.id).toBe(existing.id);

    const countRes = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_channel_bindings');
    expect(countRes.rows[0].cnt).toBe(1);
    await pg.close();
  });

  it('2. fails closed on project mismatch, organization mismatch, and foreign page-wide binding', async () => {
    const pg = await createIsolatedPg();
    const repo = new LeadQueueRepository(pg);

    // Binding belongs to Project 202 (mismatch with target Project 101)
    await repo.upsertChannelBinding({
      projectId: 202,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    });
    await expect(resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    })).rejects.toMatchObject({ code: 'MARKETING_RECOVERY_BINDING_PROJECT_MISMATCH', statusCode: 409 });

    // Organization mismatch (binding owned by org 2, recovery asks for org 1)
    await pg.query(
      `UPDATE public.mkt_lead_channel_bindings SET organization_id = 2, project_id = 101
       WHERE meta_page_id = '1353508414520413'`,
    );
    await expect(resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    })).rejects.toMatchObject({ code: 'MARKETING_RECOVERY_BINDING_ORG_MISMATCH', statusCode: 403 });

    // Foreign page-wide binding (meta_form_id IS NULL on another project) also fails closed
    await pg.query('DELETE FROM public.mkt_lead_channel_bindings');
    await repo.upsertChannelBinding({
      projectId: 303,
      metaPageId: '1353508414520413',
      metaFormId: null,
    });
    await expect(resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    })).rejects.toMatchObject({ code: 'MARKETING_RECOVERY_BINDING_PROJECT_MISMATCH', statusCode: 409 });

    await pg.close();
  });

  it('3. preserves 11 existing sandbox leads, recovers Lead 1155146997509754 into 12th lead (NEEDS_REVIEW), and deduplicates repeat run', async () => {
    const pg = await createIsolatedPg();
    const repo = new LeadQueueRepository(pg);
    const intake = new SandboxCrmIntakeService({ pgClient: pg });

    // Seed 11 pre-existing leads in mkt_sandbox_leads
    for (let i = 1; i <= 11; i++) {
      await pg.query(
        `INSERT INTO public.mkt_sandbox_leads
           (project_id, source_code, stage, intake_status, first_external_lead_id, last_external_lead_id)
         VALUES (101, 'FACEBOOK_LEAD_ADS', 'NEW', 'ASSIGNED', $1, $1)`,
        [`existing_seed_lead_${i}`],
      );
    }

    // Existing active binding already present in Sandbox DB
    const existingBinding = await repo.upsertChannelBinding({
      projectId: 101,
      metaPageId: '1353508414520413',
      metaAdAccountId: 'act_1487124836940471',
      metaFormId: '1097543083291122',
    });

    const cfg = resolveLeadAdsConfig({
      MARKETING_LEAD_ADS_ENABLED: 'true',
      MARKETING_LEAD_ADS_PROVIDER: 'live',
      MARKETING_LEAD_ADS_WORKER_ENABLED: 'true',
      MARKETING_LEAD_ADS_LIVE_EXPIRES_AT: '2099-01-01T00:00:00Z',
    });

    const provider = {
      getProviderId: () => 'LIVE_META_LEAD_ADS_PROVIDER',
      isMock: () => false,
      getLeadById: vi.fn(async () => ({
        externalLeadId: '1155146997509754',
        createdTime: '2026-12-14T22:45:58+0000',
        pageId: '1353508414520413',
        formId: '1097543083291122',
        platform: 'UNKNOWN',
        isOrganic: true,
        fieldData: [
          { name: 'email', values: ['test@fb.com'] },
          { name: 'full_name', values: ['<test lead: dummy data for full_name>'] },
          { name: 'phone_number', values: ['<test lead: dummy data for phone_number>'] },
        ],
      })),
    };

    const resolved = await resolveOrCreateRecoveryBinding({
      queueRepo: repo,
      organizationId: 1,
      projectId: 101,
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
    });
    expect(resolved.action).toBe('REUSED_EXISTING_BINDING');
    expect(resolved.binding.id).toBe(existingBinding.id);

    const enq1 = await repo.enqueueEvent({
      bindingId: resolved.binding.id,
      projectId: 101,
      externalSource: 'META_LEAD_ADS',
      externalLeadId: '1155146997509754',
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
      status: 'RECEIVED',
    });
    expect(enq1.duplicate).toBe(false);

    const worker = new LeadQueueWorkerService({ queueRepo: repo, provider, config: cfg, crmIntakeAdapter: intake });
    const processed = await worker.processNextJob();
    expect(processed.outcome).toBe('COMPLETED');
    expect(processed.intakeResult.intakeStatus).toBe('NEEDS_REVIEW');

    // Repeat enqueue of the SAME Lead ID -> deduplicated
    const enq2 = await repo.enqueueEvent({
      bindingId: resolved.binding.id,
      projectId: 101,
      externalSource: 'META_LEAD_ADS',
      externalLeadId: '1155146997509754',
      metaPageId: '1353508414520413',
      metaFormId: '1097543083291122',
      status: 'RECEIVED',
    });
    expect(enq2.duplicate).toBe(true);

    const totalLeads = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_sandbox_leads');
    expect(totalLeads.rows[0].cnt).toBe(12);
    const totalBindings = await pg.query('SELECT COUNT(*)::int AS cnt FROM public.mkt_lead_channel_bindings');
    expect(totalBindings.rows[0].cnt).toBe(1);

    await pg.close();
  });
});
