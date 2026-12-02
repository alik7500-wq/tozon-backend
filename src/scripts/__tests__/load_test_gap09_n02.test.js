import { describe, it, expect, vi } from 'vitest';
import {
  N02_CRITERIA,
  MANDATORY_METRIC_KEYS,
  parseLoadConfig,
  checkEnvironmentSafety,
  computePercentile,
  summarizeLatencies,
  parseOutboxRunOnceResult,
  evaluateN02Pass,
  seedSyntheticDataset,
  cleanupSyntheticDataset
} from '../load-test-gap09-n02.mjs';

function makeAllPassingMetrics() {
  const fast = summarizeLatencies([10, 20, 30, 40, 50], 0, 0, 1000);
  const out = {};
  for (const k of MANDATORY_METRIC_KEYS) {
    out[k] = fast;
  }
  out.export_separate = summarizeLatencies([2100], 0, 0, 1000);
  return out;
}

const CLEAN_INVARIANTS = {
  duplicateWebhookLeads: 0,
  webhookResponseMismatches: 0,
  accessViolations: 0,
  capacityViolations: 0,
  outboxDuplicateEffects: 0,
  taskEffectDuplicates: 0,
  notificationDuplicates: 0,
  automationExecutionDuplicates: 0,
  distributionAssignedCount: 5,
  outboxDoneCount: 4,
  outboxEffectsCreated: 4,
  cleanupErrors: []
};

describe('GAP-09A.2 Load Test Harness (N-02 / A52)', () => {
  it('enforces exact N-02 criteria from TZ without altering thresholds', () => {
    expect(N02_CRITERIA).toEqual({
      readApiP95MsMax: 1500,
      pushEventP95MsMax: 3000,
      pollingEventP95MsMax: 7000,
      minBackendProcesses: 2,
      minUserSessions: 10,
      requiredScale: 2
    });
  });

  it('returns NOT_RUN (exitCode 2) when test PostgreSQL/PostgREST is missing or production ref is present', () => {
    const missing = checkEnvironmentSafety({});
    expect(missing.ok).toBe(false);
    expect(missing.exitCode).toBe(2);
    expect(missing.status).toBe('NOT_RUN');

    const prod = checkEnvironmentSafety({
      TEST_DATABASE_URL: 'postgres://user:pass@yeslzrrcwgcqfxhgbrqk.supabase.co:5432/postgres',
      TEST_SUPABASE_URL: 'https://test.supabase.co',
      TEST_SUPABASE_SERVICE_ROLE_KEY: 'key'
    });
    expect(prod.ok).toBe(false);
    expect(prod.exitCode).toBe(2);
    expect(prod.reason).toMatch(/FATAL_PRODUCTION_REFERENCE_DETECTED/);
  });

  it('parses outbox run-once contract { claimed, done, retried, quarantined, leaseLost, skipped } and rejects empty effects or duplicates', () => {
    const parsed = parseOutboxRunOnceResult({
      status: 'success',
      data: { skipped: false, claimed: 5, done: 4, retried: 1, quarantined: 0, leaseLost: 0 }
    });
    expect(parsed).toEqual({
      skipped: false,
      reason: null,
      claimed: 5,
      done: 4,
      retried: 1,
      quarantined: 0,
      leaseLost: 0
    });

    const noEffects = evaluateN02Pass(
      makeAllPassingMetrics(),
      { ...CLEAN_INVARIANTS, outboxDoneCount: 0, outboxEffectsCreated: 0 },
      { baselineVolumeKnown: true, scale: 2, hasBrowserUiLatency: true, hasHistoryVerification: true }
    );
    expect(noEffects.apiBenchmarkStatus).toBe('FAIL');
    expect(noEffects.acceptanceStatus).toBe('FAIL');

    const dupNotif = evaluateN02Pass(
      makeAllPassingMetrics(),
      { ...CLEAN_INVARIANTS, notificationDuplicates: 1 },
      { baselineVolumeKnown: true, scale: 2, hasBrowserUiLatency: true, hasHistoryVerification: true }
    );
    expect(dupNotif.apiBenchmarkStatus).toBe('FAIL');
    expect(dupNotif.checks.invariantsOk).toBe(false);
  });

  it('requires baseline, scale>=2, browser UI latency, and history verification for full acceptance PASS (otherwise PARTIAL)', () => {
    const metrics = makeAllPassingMetrics();

    // scale=1 even with baseline + browser + history -> PARTIAL (cannot prove 2x)
    const scale1Cfg = parseLoadConfig({}, ['--baseline-leads', '500', '--scale', '1', '--browser-ui-verified', 'true', '--history-verified', 'true']);
    const scale1Res = evaluateN02Pass(metrics, CLEAN_INVARIANTS, scale1Cfg);
    expect(scale1Res.apiBenchmarkStatus).toBe('PASS');
    expect(scale1Res.acceptanceStatus).toBe('PARTIAL');

    // Missing browser UI latency -> PARTIAL
    const noUiCfg = parseLoadConfig({}, ['--baseline-leads', '500', '--scale', '2', '--history-verified', 'true']);
    const noUiRes = evaluateN02Pass(metrics, CLEAN_INVARIANTS, noUiCfg);
    expect(noUiRes.apiBenchmarkStatus).toBe('PASS');
    expect(noUiRes.acceptanceStatus).toBe('PARTIAL');

    // All conditions met -> full PASS
    const fullCfg = parseLoadConfig({}, ['--baseline-leads', '500', '--scale', '2', '--browser-ui-verified', 'true', '--history-verified', 'true']);
    const fullRes = evaluateN02Pass(metrics, CLEAN_INVARIANTS, fullCfg);
    expect(fullRes.apiBenchmarkStatus).toBe('PASS');
    expect(fullRes.acceptanceStatus).toBe('PASS');
  });

  it('tracks IDs on partial seed failure and reflects cleanup errors in final verdict', async () => {
    const tracker = {
      projectIds: [],
      buildingIds: [],
      unitIds: [],
      dealIds: [],
      managerUsers: [],
      leadIds: [],
      taskIds: [],
      commIds: [],
      stageHistoryIds: []
    };

    // Mock sql that inserts 1 project then throws on 2nd project
    let callNum = 0;
    const mockSql = (strings) => {
      const q = strings.join('?');
      callNum += 1;
      if (q.includes('INSERT INTO public.projects') && callNum === 1) {
        return Promise.resolve([{ id: 701 }]);
      }
      if (q.includes('INSERT INTO public.projects') && callNum === 2) {
        return Promise.reject(new Error('SEED_FAILURE_SIMULATED'));
      }
      if (q.includes('DELETE FROM public.projects')) {
        return Promise.resolve([]);
      }
      return Promise.resolve([]);
    };

    await expect(
      seedSyntheticDataset(mockSql, 't1', { projectsCount: 2, managersCount: 4, totalLeads: 20, managerCapacity: 50 }, tracker)
    ).rejects.toThrow(/SEED_FAILURE_SIMULATED/);

    // Partial ID 701 was already tracked and can be cleaned up
    expect(tracker.projectIds).toEqual([701]);

    const cleanErrs = await cleanupSyntheticDataset(mockSql, 't1', tracker);
    expect(cleanErrs).toEqual([]);

    // Cleanup error reflected in final result -> FAIL
    const failSql = vi.fn().mockRejectedValue(new Error('CLEANUP_FK_BLOCKED'));
    const errs = await cleanupSyntheticDataset(failSql, 't2', { ...tracker, projectIds: [701] });
    expect(errs.length).toBeGreaterThan(0);

    const verdictWithCleanupErr = evaluateN02Pass(
      makeAllPassingMetrics(),
      { ...CLEAN_INVARIANTS, cleanupErrors: errs },
      { baselineVolumeKnown: true, scale: 2, hasBrowserUiLatency: true, hasHistoryVerification: true }
    );
    expect(verdictWithCleanupErr.apiBenchmarkStatus).toBe('FAIL');
    expect(verdictWithCleanupErr.acceptanceStatus).toBe('FAIL');
    expect(computePercentile([10, 20, 30, 40, 50], 95)).toBe(50);
  });
});
