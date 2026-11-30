import { getServiceDB, getDB } from '../../db/connection.js';
import { AppError } from '../../shared/errors/errorHandler.js';
import { isCallAiConfigured, validateCallAiResult } from './callAiResultSchema.js';
import { fetchVerifiedCallRecording } from './callAudioAdapter.js';
import { createOpenAiCallAiProvider } from './openAiCallAiProvider.js';
import { settings as moizvonkiSettings, history as moizvonkiHistory } from './moizvonki.js';

const getSafeDB = () => {
  try { return getServiceDB(); } catch { return getDB(); }
};

class CallAiLeaseLostError extends Error {
  constructor() {
    super('LEASE_LOST');
    this.code = 'LEASE_LOST';
  }
}

function logTechnical(level, payload) {
  // Never log secrets, signed recording URLs, audio bytes, or transcript text
  const safe = { ts: new Date().toISOString(), ...payload };
  if (level === 'warn') console.warn('[call-ai-worker]', safe);
  else console.info('[call-ai-worker]', safe);
}

/**
 * Default verified recording resolver: looks up the call in Moizvonki by lead phones
 * and matches external_call_id (or communication.external_event_id).
 */
export async function defaultResolveVerifiedRecording(db, analysis, { signal = null } = {}) {
  if (signal?.aborted) {
    const err = new Error('LEASE_LOST');
    err.code = 'LEASE_LOST';
    throw err;
  }
  if (!analysis.external_call_id && !analysis.communication_id) {
    return { found: false, reason: 'NO_CALL_REFERENCE' };
  }

  let targetCallId = analysis.external_call_id ? String(analysis.external_call_id) : null;
  if (!targetCallId && analysis.communication_id) {
    const { data: comm } = await db
      .from('lead_communications')
      .select('id, external_event_id')
      .eq('id', analysis.communication_id)
      .maybeSingle();
    if (comm?.external_event_id) {
      targetCallId = String(comm.external_event_id);
    }
  }
  if (!targetCallId) {
    return { found: false, reason: 'NO_CALL_REFERENCE' };
  }

  const { data: lead } = await db
    .from('leads')
    .select('id, phone, secondary_phone, responsible_user_id')
    .eq('id', analysis.lead_id)
    .maybeSingle();
  if (!lead) {
    return { found: false, reason: 'LEAD_NOT_FOUND' };
  }

  const config = moizvonkiSettings();
  const actorUser = { id: analysis.requested_by || lead.responsible_user_id, role: 'ADMIN' };
  const hist = await moizvonkiHistory(actorUser, [lead.phone, lead.secondary_phone], { config });
  const matched = (hist.calls || []).find((c) => String(c.id) === targetCallId);
  if (!matched || !matched.recording) {
    return { found: false, reason: 'NO_RECORDING' };
  }

  return {
    found: true,
    recordingUrl: matched.recording,
    durationSeconds: matched.duration ?? null,
    externalCallId: matched.id
  };
}

function buildCompletionPayload(resultPayload, audioMeta) {
  const transcriptSegments = resultPayload.transcriptSegments || [];
  const structured = validateCallAiResult(resultPayload.structured, {
    transcriptSegments,
    audioDurationSeconds: audioMeta?.duration_seconds ?? resultPayload.audioMeta?.duration_seconds ?? null
  });
  return {
    model_name: resultPayload.modelName || null,
    provider_request_id: resultPayload.providerRequestId || null,
    summary: structured.summary,
    transcript_text: resultPayload.transcriptText,
    transcript_segments_json: transcriptSegments,
    needs_json: structured.needs,
    agreements_json: structured.agreements,
    objections_json: structured.objections,
    suggested_next_step_json: structured.suggested_next_step,
    checklist_json: structured.checklist,
    fragments_json: structured.fragments,
    uncertainties_json: structured.uncertainties,
    limitations_json: structured.limitations,
    audio_meta_json: audioMeta || resultPayload.audioMeta || null,
    result_payload_json: resultPayload
  };
}

export class CallAiWorkerService {
  static async processClaimedAnalysis(
    db,
    analysis,
    {
      aiConfigured = isCallAiConfigured(),
      resolveRecording = defaultResolveVerifiedRecording,
      downloadRecording = fetchVerifiedCallRecording,
      aiProvider = null,
      leaseSeconds = 180,
      renewIntervalMs = null,
      injectFault = null
    } = {}
  ) {
    const effectiveLeaseSeconds = Math.max(1, Number(leaseSeconds || 180));
    const effectiveRenewMs = renewIntervalMs !== null && renewIntervalMs !== undefined
      ? Math.max(5, Number(renewIntervalMs))
      : Math.max(1000, Math.floor((effectiveLeaseSeconds * 1000) / 3));

    const jobAbortController = new AbortController();
    let leaseLost = false;
    let stopped = false;
    let activeRenewPromise = null;
    let renewTimer = null;

    const assertLeaseAlive = () => {
      if (leaseLost || jobAbortController.signal.aborted) {
        throw new CallAiLeaseLostError();
      }
    };

    const renewOnce = async () => {
      if (stopped || leaseLost || !analysis.lease_token) return false;
      try {
        const { data: renewRes, error: renewErr } = await db.rpc('fn_renew_call_ai_lease', {
          p_analysis_id: analysis.id,
          p_lease_token: analysis.lease_token,
          p_lease_seconds: effectiveLeaseSeconds
        });
        if (renewErr || !renewRes || renewRes.ok !== true) {
          leaseLost = true;
          jobAbortController.abort(new CallAiLeaseLostError());
          return false;
        }
        return true;
      } catch {
        leaseLost = true;
        jobAbortController.abort(new CallAiLeaseLostError());
        return false;
      }
    };

    if (analysis.lease_token) {
      renewTimer = setInterval(() => {
        if (stopped || leaseLost || activeRenewPromise) return;
        activeRenewPromise = renewOnce().finally(() => {
          activeRenewPromise = null;
        });
      }, effectiveRenewMs);
      renewTimer.unref?.();
    }

    try {
      let completionData;

      // Preserve already-obtained provider result if a previous attempt crashed after AI response before final save
      if (analysis.ai_completed_at && analysis.result_payload_json) {
        completionData = buildCompletionPayload(analysis.result_payload_json, analysis.audio_meta_json);
      } else {
        if (!aiConfigured && !aiProvider) {
          assertLeaseAlive();
          const { data: res } = await db.rpc('fn_complete_call_ai_analysis', {
            p_analysis_id: analysis.id,
            p_lease_token: analysis.lease_token,
            p_outcome: 'NOT_CONFIGURED',
            p_data: { last_error: 'ИИ-анализ звонков не настроен (OPENAI_API_KEY / CALL_AI_ANALYSIS_ENABLED)' }
          });
          if (res?.code === 'LEASE_LOST') throw new CallAiLeaseLostError();
          return { outcome: 'NOT_CONFIGURED' };
        }

        assertLeaseAlive();
        const rec = await resolveRecording(db, analysis, { signal: jobAbortController.signal });
        assertLeaseAlive();
        if (!rec?.found || !rec.recordingUrl) {
          const { data: res } = await db.rpc('fn_complete_call_ai_analysis', {
            p_analysis_id: analysis.id,
            p_lease_token: analysis.lease_token,
            p_outcome: 'NO_RECORDING',
            p_data: { last_error: 'Запись звонка отсутствует у провайдера' }
          });
          if (res?.code === 'LEASE_LOST') throw new CallAiLeaseLostError();
          return { outcome: 'NO_RECORDING' };
        }

        assertLeaseAlive();
        const audio = await downloadRecording({
          recordingUrl: rec.recordingUrl,
          durationSeconds: rec.durationSeconds,
          signal: jobAbortController.signal
        });
        assertLeaseAlive();
        const audioMeta = {
          content_type: audio.contentType,
          byte_length: audio.byteLength,
          duration_seconds: rec.durationSeconds ?? null
        };

        const provider = aiProvider || createOpenAiCallAiProvider();
        assertLeaseAlive();
        // Note: signal aborts the local HTTP request on lease loss, but does not guarantee external provider stops processing/billing
        const aiResult = await provider.analyzeCallAudio({
          buffer: audio.buffer,
          filename: audio.filename,
          contentType: audio.contentType,
          checklistVersion: analysis.checklist_version || 'v1.0',
          signal: jobAbortController.signal
        });
        assertLeaseAlive();

        const resultPayload = {
          modelName: aiResult.modelName,
          providerRequestId: aiResult.providerRequestId || null,
          transcriptText: aiResult.transcriptText,
          transcriptSegments: aiResult.transcriptSegments || [],
          structured: validateCallAiResult(aiResult.structured, {
            transcriptSegments: aiResult.transcriptSegments || [],
            audioDurationSeconds: audioMeta.duration_seconds
          }),
          audioMeta
        };

        assertLeaseAlive();
        const { data: saveRes, error: saveErr } = await db.rpc('fn_save_call_ai_intermediate', {
          p_analysis_id: analysis.id,
          p_lease_token: analysis.lease_token,
          p_model_name: resultPayload.modelName,
          p_provider_request_id: resultPayload.providerRequestId,
          p_audio_meta: audioMeta,
          p_result_payload: resultPayload
        });
        if (saveErr) throw new Error(`Intermediate save failed: ${saveErr.message}`);
        if (saveRes?.ok === false && saveRes?.code === 'LEASE_LOST') throw new CallAiLeaseLostError();

        if (injectFault === 'AFTER_AI_BEFORE_READY') {
          const crashErr = new Error('Simulated crash after AI result saved before READY');
          crashErr.kind = 'TRANSIENT';
          crashErr.code = 'DB_SAVE_INTERRUPTED';
          throw crashErr;
        }

        completionData = buildCompletionPayload(resultPayload, audioMeta);
      }

      if (injectFault === 'EXPIRE_LEASE_BEFORE_READY') {
        await db.rpc('fn_test_expire_call_ai_lease', { p_analysis_id: analysis.id }).catch(() => {});
      }

      assertLeaseAlive();
      const { data: completeRes, error: completeErr } = await db.rpc('fn_complete_call_ai_analysis', {
        p_analysis_id: analysis.id,
        p_lease_token: analysis.lease_token,
        p_outcome: 'READY',
        p_data: completionData
      });
      if (completeErr) throw new Error(`Complete call AI failed: ${completeErr.message}`);
      if (completeRes?.ok === false && completeRes?.code === 'LEASE_LOST') {
        throw new CallAiLeaseLostError();
      }

      logTechnical('info', {
        analysisId: analysis.id,
        leadId: analysis.lead_id,
        outcome: 'READY'
      });
      return { outcome: 'READY' };
    } catch (err) {
      if (err instanceof CallAiLeaseLostError || err?.code === 'LEASE_LOST' || leaseLost) {
        logTechnical('warn', { analysisId: analysis.id, leadId: analysis.lead_id, outcome: 'LEASE_LOST' });
        return { outcome: 'LEASE_LOST' };
      }

      const isPermanent = err?.kind === 'PERMANENT';
      const outcome = isPermanent ? 'FAILED' : 'RETRY';
      const backoffSeconds = Math.min(300, 30 * Math.max(1, Number(analysis.attempt_count || 1)));
      const errorCode = err?.code || 'CALL_AI_ERROR';
      const errorKind = err?.kind || 'TRANSIENT';

      const { data: failRes } = await db.rpc('fn_complete_call_ai_analysis', {
        p_analysis_id: analysis.id,
        p_lease_token: analysis.lease_token,
        p_outcome: outcome,
        p_data: {
          error_code: errorCode,
          error_kind: errorKind,
          last_error: String(err?.message || 'Ошибка анализа звонка').slice(0, 500),
          backoff_seconds: backoffSeconds
        }
      });

      if (failRes?.code === 'LEASE_LOST') {
        return { outcome: 'LEASE_LOST' };
      }

      logTechnical('warn', {
        analysisId: analysis.id,
        leadId: analysis.lead_id,
        outcome: failRes?.status || outcome,
        errorCode,
        errorKind
      });
      return { outcome: failRes?.status || outcome, errorCode };
    } finally {
      stopped = true;
      if (renewTimer) {
        clearInterval(renewTimer);
        renewTimer = null;
      }
      if (activeRenewPromise) {
        await activeRenewPromise.catch(() => {});
      }
    }
  }

  static async runOnce({
    workerId = `call_ai_${process.pid}`,
    batchSize = 5,
    leaseSeconds = 180,
    ignoreEnabled = false,
    actorUserId = null,
    aiProvider = null,
    resolveRecording = defaultResolveVerifiedRecording,
    downloadRecording = fetchVerifiedCallRecording,
    renewIntervalMs = null,
    injectFault = null
  } = {}) {
    const isManualOverride = ignoreEnabled === true;
    const db = getSafeDB();
    const empty = { claimed: 0, ready: 0, retried: 0, failed: 0, leaseLost: 0, skippedCount: 0 };

    const { data: settings, error: settingsErr } = await db
      .from('call_ai_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    if (settingsErr || !settings) {
      logTechnical('warn', { action: 'CALL_AI_RUN_SKIPPED', reason: 'SETTINGS_READ_ERROR', workerId });
      return { ...empty, skipped: true, reason: 'SETTINGS_READ_ERROR' };
    }

    const envWorkerEnabled = process.env.CALL_AI_WORKER_ENABLED === 'true';
    const dbEnabled = settings.is_enabled === true;

    if (!isManualOverride && (!envWorkerEnabled || !dbEnabled)) {
      const reason = !envWorkerEnabled && !dbEnabled
        ? 'CALL_AI_DISABLED_ENV_AND_DB'
        : (!envWorkerEnabled ? 'CALL_AI_DISABLED_ENV' : 'CALL_AI_DISABLED_DB');
      logTechnical('info', { action: 'CALL_AI_RUN_SKIPPED', reason, workerId });
      return { ...empty, skipped: true, reason };
    }

    if (isManualOverride) {
      logTechnical('info', { action: 'MANUAL_CALL_AI_RUN_ONCE', actorUserId, workerId });
    }

    const summary = { ...empty, claimed: 0 };
    const maxItems = Math.max(1, Math.min(Number(batchSize) || 5, 50));

    // Claim 1 item right before processing it so later items never sit idle with a ticking lease
    for (let i = 0; i < maxItems; i++) {
      const { data: claimed, error: claimErr } = await db.rpc('fn_claim_call_ai_batch', {
        p_worker_id: workerId,
        p_batch_size: 1,
        p_lease_seconds: leaseSeconds,
        p_ignore_enabled: isManualOverride
      });
      if (claimErr) {
        throw new AppError(`Не удалось захватить задания ИИ-анализа: ${claimErr.message}`, 503);
      }

      const rows = Array.isArray(claimed) ? claimed : [];
      if (rows.length === 0) break;

      const row = rows[0];
      summary.claimed += 1;
      const res = await CallAiWorkerService.processClaimedAnalysis(db, row, {
        aiProvider,
        resolveRecording,
        downloadRecording,
        leaseSeconds,
        renewIntervalMs,
        injectFault
      });
      if (res.outcome === 'READY') summary.ready += 1;
      else if (res.outcome === 'QUEUED') summary.retried += 1;
      else if (res.outcome === 'FAILED') summary.failed += 1;
      else if (res.outcome === 'LEASE_LOST') summary.leaseLost += 1;
      else summary.skippedCount += 1;
    }

    return summary;
  }

  static async getDiagnostics() {
    const db = getSafeDB();
    const { data: settings, error: settingsErr } = await db
      .from('call_ai_settings')
      .select('*')
      .eq('id', 1)
      .maybeSingle();

    const { data: rows, error: rowsErr } = await db
      .from('call_ai_analyses')
      .select('status');

    if (settingsErr || rowsErr) {
      throw new AppError('Ошибка чтения диагностики очереди ИИ-анализа', 503);
    }

    const counts = { QUEUED: 0, PROCESSING: 0, READY: 0, FAILED: 0, NO_RECORDING: 0, NOT_CONFIGURED: 0 };
    for (const r of (rows || [])) {
      if (counts[r.status] !== undefined) counts[r.status] += 1;
    }

    const envWorkerEnabled = process.env.CALL_AI_WORKER_ENABLED === 'true';
    const envAiEnabled = process.env.CALL_AI_ANALYSIS_ENABLED === 'true';
    const hasOpenAiKey = Boolean(process.env.OPENAI_API_KEY);
    const dbEnabled = settings?.is_enabled === true;

    return {
      envWorkerEnabled,
      envAiEnabled,
      hasOpenAiKey,
      dbEnabled,
      effectiveWorkerActive: envWorkerEnabled && dbEnabled,
      aiConfigured: hasOpenAiKey && envAiEnabled,
      settings: settings || null,
      counts
    };
  }
}
