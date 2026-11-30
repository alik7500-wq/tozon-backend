import OpenAI from 'openai';
import { toFile } from 'openai/uploads';
import { CALL_AI_JSON_SCHEMA, validateCallAiResult } from './callAiResultSchema.js';

function classifyOpenAiError(err) {
  const status = Number(err?.status || err?.statusCode || 0);
  const name = String(err?.name || '');
  const msg = String(err?.message || '');

  if (err?.code === 'INVALID_AI_OUTPUT' || err?.code === 'AI_REFUSAL') {
    return err;
  }

  if (status === 429) {
    const wrapped = new Error('Превышен лимит запросов ИИ-провайдера (429)');
    wrapped.code = 'PROVIDER_RATE_LIMIT';
    wrapped.kind = 'TRANSIENT';
    return wrapped;
  }

  if (status === 401 || status === 403) {
    const wrapped = new Error('Ошибка авторизации ИИ-провайдера');
    wrapped.code = 'PROVIDER_AUTH_ERROR';
    wrapped.kind = 'PERMANENT';
    return wrapped;
  }

  if (status >= 400 && status < 500) {
    const wrapped = new Error(`Ошибка параметров запроса к ИИ-провайдеру (${status})`);
    wrapped.code = 'PROVIDER_BAD_REQUEST';
    wrapped.kind = 'PERMANENT';
    return wrapped;
  }

  if (
    name === 'AbortError' ||
    name === 'APIConnectionTimeoutError' ||
    status >= 500 ||
    /timeout|etimedout|econnreset|network|abort/i.test(msg)
  ) {
    // Explicit uncertainty policy: external OpenAI call does not guarantee exactly-once
    const wrapped = new Error('Неопределённый результат внешнего вызова ИИ (таймаут или сбой сети/5xx)');
    wrapped.code = 'PROVIDER_UNCERTAIN';
    wrapped.kind = 'UNCERTAIN';
    wrapped.providerRequestId = err?.request_id || err?.headers?.['x-request-id'] || null;
    return wrapped;
  }

  const wrapped = new Error('Сбой вызова ИИ-провайдера');
  wrapped.code = 'PROVIDER_ERROR';
  wrapped.kind = 'TRANSIENT';
  return wrapped;
}

export function createOpenAiCallAiProvider({
  apiKey = process.env.OPENAI_API_KEY,
  transcriptionModel = process.env.CALL_AI_TRANSCRIPTION_MODEL || 'whisper-1',
  analysisModel = process.env.CALL_AI_ANALYSIS_MODEL || 'gpt-4o-mini',
  timeoutMs = 60000,
  client = null
} = {}) {
  const getClient = () => {
    if (client) return client;
    if (!apiKey) {
      const err = new Error('OPENAI_API_KEY не настроен');
      err.code = 'NOT_CONFIGURED';
      err.kind = 'PERMANENT';
      throw err;
    }
    return new OpenAI({ apiKey, timeout: timeoutMs, maxRetries: 0 });
  };

  return {
    async analyzeCallAudio({ buffer, filename, contentType, checklistVersion = 'v1.0', maxDurationSeconds = 1800, signal = null }) {
      if (signal?.aborted) {
        const err = new Error('LEASE_LOST');
        err.code = 'LEASE_LOST';
        throw err;
      }

      const openai = getClient();

      let transcription;
      try {
        const file = await toFile(buffer, filename || 'call.mp3', { type: contentType || 'audio/mpeg' });
        transcription = await openai.audio.transcriptions.create(
          {
            model: transcriptionModel,
            file,
            response_format: 'verbose_json',
            timestamp_granularities: ['segment']
          },
          signal ? { signal } : undefined
        );
      } catch (err) {
        if (signal?.aborted) {
          const leaseErr = new Error('LEASE_LOST');
          leaseErr.code = 'LEASE_LOST';
          throw leaseErr;
        }
        throw classifyOpenAiError(err);
      }

      const transcriptText = String(transcription?.text || '').trim();
      const rawSegments = Array.isArray(transcription?.segments) ? transcription.segments : [];
      let segments = rawSegments.map((seg, idx) => ({
        ref_id: `seg_${idx + 1}`,
        start_sec: typeof seg.start === 'number' ? Number(seg.start.toFixed(2)) : null,
        end_sec: typeof seg.end === 'number' ? Number(seg.end.toFixed(2)) : null,
        text: String(seg.text || '').trim()
      })).filter((s) => s.text.length > 0);

      if (typeof transcription?.duration === 'number' && transcription.duration > maxDurationSeconds) {
        const err = new Error(`Длительность расшифровки превышает лимит (${maxDurationSeconds} сек)`);
        err.code = 'AUDIO_DURATION_EXCEEDED';
        err.kind = 'PERMANENT';
        throw err;
      }

      if (!transcriptText) {
        const err = new Error('Пустая расшифровка аудиозаписи');
        err.code = 'INVALID_AI_OUTPUT';
        err.kind = 'PERMANENT';
        throw err;
      }

      // If provider returned no timed segments, create one consistent segment without inventing timestamps
      if (segments.length === 0) {
        segments = [{ ref_id: 'seg_1', start_sec: null, end_sec: null, text: transcriptText }];
      }

      const numberedSegments = segments
        .map((s) => `[${s.ref_id}${s.start_sec !== null && s.end_sec !== null ? ` ${s.start_sec}s-${s.end_sec}s` : ' без-таймкода'}] ${s.text}`)
        .join('\n');

      if (signal?.aborted) {
        const leaseErr = new Error('LEASE_LOST');
        leaseErr.code = 'LEASE_LOST';
        throw leaseErr;
      }

      let completion;
      try {
        completion = await openai.chat.completions.create(
          {
            model: analysisModel,
            temperature: 0.1,
            messages: [
              {
                role: 'system',
                content: [
                  'Ты аналитик качества звонков отдела продаж застройщика (CRM).',
                  `Версия чек-листа: ${checklistVersion}.`,
                  'Отвечай строго по предоставленным сегментам расшифровки.',
                  'ЗАПРЕЩЕНО выдумывать разделение говорящих (если в тексте его нет, ставь speaker_diarization_available=false).',
                  'ЗАПРЕЩЕНО заявлять о высокой точности распознавания или качестве таджикского/русского языка без подтверждения.',
                  'Любые неразборчивые, двусмысленные или неподтверждённые места явно фиксируй в uncertainties.',
                  'Каждая потребность, возражение, договорённость и следующий шаг должны ссылаться на fragment_ref из fragments (например seg_1).'
                ].join(' ')
              },
              {
                role: 'user',
                content: `Расшифровка звонка с временными отметками:\n${numberedSegments}`
              }
            ],
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: 'call_ai_analysis',
                strict: true,
                schema: CALL_AI_JSON_SCHEMA
              }
            }
          },
          signal ? { signal } : undefined
        );
      } catch (err) {
        if (signal?.aborted) {
          const leaseErr = new Error('LEASE_LOST');
          leaseErr.code = 'LEASE_LOST';
          throw leaseErr;
        }
        throw classifyOpenAiError(err);
      }

      const message = completion?.choices?.[0]?.message;
      if (message?.refusal) {
        const err = new Error('ИИ-провайдер отклонил запрос анализа');
        err.code = 'AI_REFUSAL';
        err.kind = 'PERMANENT';
        throw err;
      }

      let parsedJson;
      try {
        parsedJson = typeof message?.content === 'string' ? JSON.parse(message.content) : message?.content;
      } catch {
        const err = new Error('Ответ ИИ-провайдера не является корректным JSON');
        err.code = 'INVALID_AI_OUTPUT';
        err.kind = 'PERMANENT';
        throw err;
      }

      const validated = validateCallAiResult(parsedJson, {
        transcriptSegments: segments,
        audioDurationSeconds: typeof transcription?.duration === 'number' ? transcription.duration : null
      });
      return {
        modelName: `${transcriptionModel}+${analysisModel}`,
        providerRequestId: completion?.id || transcription?._request_id || null,
        transcriptText,
        transcriptSegments: segments,
        structured: validated
      };
    }
  };
}
