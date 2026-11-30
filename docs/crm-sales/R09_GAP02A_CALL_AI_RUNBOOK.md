# Runbook: Очередь ИИ-анализа звонков (`GAP-02A` / `F-20`)

## 1. Контракт статусов, результата и ошибок
- **Статусы (`call_ai_analyses.status`):**
  - `NOT_CONFIGURED` — отсутствует `OPENAI_API_KEY` или `CALL_AI_ANALYSIS_ENABLED !== 'true'`.
  - `NO_RECORDING` — у проверенной записи звонка в «Мои Звонки» отсутствует аудиозапись.
  - `QUEUED` — задание поставлено в постоянную очередь (или возвращено на повтор с `next_retry_at`).
  - `PROCESSING` — захвачено воркером по `fn_claim_call_ai_batch` с `lease_token` и `lease_expires_at`.
  - `READY` — валидированный результат сохранён (`summary`, `transcript_text`, `transcript_segments_json`, `needs_json`, `agreements_json`, `objections_json`, `suggested_next_step_json`, `checklist_json`, `fragments_json`, `uncertainties_json`, `audio_meta_json`).
  - `FAILED` — постоянная ошибка или исчерпаны попытки (`attempt_count >= max_attempts`).
- **Коды ошибок (`error_code` / `error_kind`):**
  - `TRANSIENT`: `PROVIDER_RATE_LIMIT` (429), `AUDIO_DOWNLOAD_ERROR` (5xx/429), `DB_SAVE_INTERRUPTED`.
  - `UNCERTAIN`: `PROVIDER_UNCERTAIN` (таймаут / обрыв сети / 5xx OpenAI). Внешний вызов OpenAI не даёт гарантии exactly-once; задание переводится в `QUEUED` с backoff, а при исчерпании `max_attempts` — в `FAILED`.
  - `PERMANENT`: `INVALID_AI_OUTPUT`, `AI_REFUSAL`, `PROVIDER_AUTH_ERROR`, `PROVIDER_BAD_REQUEST`, `AUDIO_UNSAFE_URL`, `AUDIO_TOO_LARGE`, `AUDIO_DURATION_EXCEEDED`, `AUDIO_UNSUPPORTED_FORMAT`, `NO_RECORDING`, `NOT_CONFIGURED`, `MAX_ATTEMPTS_EXCEEDED`.
- **Сохранение полученного результата при сбое:**
  - После ответа OpenAI результат немедленно сохраняется через `fn_save_call_ai_intermediate` (`result_payload_json`, `ai_completed_at`). При сбое финальной записи `READY` повторный запуск воркера использует сохранённый `result_payload_json` и не вызывает OpenAI повторно.

## 2. Безопасность аудио, прав и логирования
- URL записи берётся **только** из проверенной истории «Мои Звонки» (не из тела запроса).
- Ограничения `fetchVerifiedCallRecording`: `https:`, белый список доменов (`moizvonki.ru` / `CALL_RECORDING_ALLOWED_HOSTS`), запрет приватных/loopback IP и редиректов (`redirect: 'error'`), таймаут `15s`, макс. размер `25 MB`, макс. длительность `1800s`, белый список MIME-типов аудио.
- **Ограничение потока и ресурсов (`callAudioAdapter.js`):** тело читается потоково с подсчётом байтов; при превышении `25 MB` (включая chunked-ответы без `Content-Length`) немедленно вызываются `reader.cancel()` и `abortController.abort()`.
- **Валидация фрагментов (`callAiResultSchema.js`):** каждый `fragment_ref` проверяется по реальным `transcript_segments`, проверяются уникальность `ref_id`, порядок/границы времени; при отсутствии таймкодов создаётся единый сегмент `seg_1` без вымышленных отметок; `limitations_json` сохраняется в БД.
- **Идемпотентность и подтверждение задачи (`081_gap02a_1_call_ai_hardening.sql`):** при совпадении `idempotency_key` сначала проверяется доступ к фактическому `analysis.lead_id` (`403` для чужого лида), затем `request_fingerprint` (`409 IDEMPOTENCY_CONFLICT` при несовпадении); подтверждение задачи выполняется в единой транзакционной RPC `fn_confirm_call_ai_task` с блокировками `FOR UPDATE` и валидацией `type`/`due_at`.
- **Завершение жизненного цикла lease и продление (`081`–`082`):** воркер захватывает по 1 заданию (`p_batch_size = 1`), продлевает lease через `fn_renew_call_ai_lease` с интервалом `1/3` от `leaseSeconds` во время получения записи, загрузки аудио и вызова ИИ. При потере/ошибке продления lease устанавливается `AbortController.abort()` (отменяет локальный HTTP-запрос/поток без гарантии остановки или отсутствия списания у внешнего провайдера), новые внешние шаги не начинаются, `READY` не записывается; все таймеры и активные продления очищаются в `finally`. Истёкшие `PROCESSING` на последней попытке переводятся в `FAILED` (`LEASE_EXPIRED_MAX_ATTEMPTS`), а при уже сохранённом `ai_completed_at`/`result_payload_json` восстанавливаются в `READY` без повторного вызова OpenAI.
- **Согласованный порядок блокировок (`082`):** `fn_confirm_call_ai_task` блокирует `call_ai_analyses` → `leads` → `users` (`ORDER BY id ASC FOR UPDATE`) → `user_project_access` (`ORDER BY user_id, project_id FOR UPDATE`) и проверяет актуальные `role`, `is_active`, `all_projects_access` и `can_view` по БД.
- Ключи, подписанные ссылки на аудио, байты аудио и тексты расшифровок **не выводятся** в логи `[call-ai-worker]`.
- На чтение и подтверждение задачи повторно проверяются права на звонок, лид и проект (`user_project_access`). ИИ не изменяет этапы, ответственных, договоры и финансы; задача создаётся только по явному `POST /api/calls/ai-analyses/:analysisId/confirm-task` с защитой от дубля (`confirmed_task_id IS NULL` + `idempotency_key`).

## 3. Выключение по умолчанию, диагностика и CLI
- По умолчанию выключены оба флага: `CALL_AI_WORKER_ENABLED` (env, не `'true'`) и `call_ai_settings.is_enabled = FALSE` в БД.
- Диагностика: `GET /api/calls/ai-analyses/diagnostics` (`ADMIN`/`DIRECTOR`, `settings.view`).
- Разовый CLI-запуск:
  - `node src/modules/calls/run-call-ai-worker.js --once` (пропускает обработку, если env или БД выключены)
  - `node src/modules/calls/run-call-ai-worker.js --once --force-override --batch-size=5` (ручной прогон одной партии при наличии разрешённых ключей).

## 4. Ограничения и `NOT_RUN` / `BLOCKED`
- Реальный PostgreSQL / PostgREST (миграция `080_gap02a_call_ai_queue.sql` и 2-процессный `SKIP LOCKED` тест) — `NOT_RUN`.
- Живая загрузка аудио из «Мои Звонки» и вызов реального OpenAI Whisper / Chat Completions — `BLOCKED` (production-расписание и передача реальных записей не включались).
- Контрольная проверка точности распознавания RU/TJ на реальной выборке звонков (`A49`) — `BLOCKED` (требует согласованной выборки и ключа в staging).
