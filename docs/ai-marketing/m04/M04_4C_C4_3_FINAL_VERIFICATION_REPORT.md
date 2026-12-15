# M04.4C-C4.3 — Final E2E Verification & Recovery Preparation Report

**Дата:** `15.12.2026 23:09` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing`  
**Целевой лид:** `Lead ID = 1155146997509754` · `Page ID = 1353508414520413` (`TOZON PLAZA`) · `Form ID = 1097543083291122` · `App ID = 1693612795557994` · `Sandbox Project ID = 101` · `Supabase Sandbox = sxhbruwgjaeoritzpmkh`

---

## 1. Итоговая таблица статусов (строго по фактическим доказательствам)

| Этап | Статус | Фактическое доказательство / Причина |
|---|---|---|
| **ROLLBACK** | **`PASS`** | Подтверждено самостоятельным живым запросом `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` (`15.12.2026 23:09` Душанбе): `HTTP 200`, `ok: true`, `provider: "MOCK_META_LEAD_ADS_PROVIDER"`, `isMock: true`, `webhookEnabled: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`, `liveWindowExpiresAt: null`, `liveWindowExpired: false`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, `sandboxCrmIntakeEnabled: true`, `dbReachable: true` (`aws-1-eu-central-1.pooler.supabase.com:6543`) |
| **META RETRIEVAL** | **`PASS`** | Подтверждено в M04.4C-C4.1 (`GET /1097543083291122/leads`, `/test_leads`, прямой `GET /1155146997509754`, `leadgen_tos_accepted: true`, `targetAppSubscribed: true`) |
| **WEBHOOK** | **`UNVERIFIED / BLOCKED`** | Render Application Logs недоступны агенту (`RENDER_CLI_NOT_INSTALLED`). Требуется проверка логов Render владельцем за `15.12.2026 03:45–03:55` Душанбе (`2026-12-14 22:45–22:55 UTC`) |
| **QUEUE** | **`UNVERIFIED / BLOCKED`** | Изолированная БД `sxhbruwgjaeoritzpmkh` находится в отдельной организации Supabase (физически недоступна через Production MCP). Требуется read-only SQL-проверка владельцем |
| **SANDBOX CRM INTAKE** | **`UNVERIFIED / BLOCKED`** | Требуется read-only SQL-проверка `public.mkt_sandbox_leads` в `sxhbruwgjaeoritzpmkh` владельцем |
| **DEDUPLICATION** | **`PASS (LOCAL) / UNVERIFIED (CLOUD)`** | Локально в PGlite подтверждена для `1155146997509754` (`m04_4c_c4_2_liveAutoStopAndRecovery.test.js #4`: `1` запись, `duplicates: 1`, `NEEDS_REVIEW`). В облачной БД `sxhbruwgjaeoritzpmkh` ожидает SQL-подтверждения владельца |
| **RECOVERY REQUIRED** | **`PENDING_OWNER_SQL_CHECK`** | Если SQL-запрос №1 покажет `0` строк для `1155146997509754`, потребуется разовый контролируемый Recovery (скрипт готов, `--dry-run` проверен) |
| **READY FOR FINAL E2E** | **`YES (AFTER OWNER SQL CHECK & APPROVAL)`** | Откат завершён, абсолютный UTC-автостоп `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT` развёрнут на Render (`8d51176`), скрипт контролируемого Recovery готов |
| **PRODUCTION READINESS** | **`BLOCKED`** | `PRODUCTION_BLOCKED` сохраняется независимо от результатов Sandbox |

---

## 2. Read-only SQL-запросы для владельца в Supabase Sandbox (`sxhbruwgjaeoritzpmkh`)

Выполните в **Supabase Dashboard → проект `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`) → SQL Editor**:

```sql
-- 1. Проверка очереди mkt_lead_ingest_queue по Lead ID 1155146997509754
SELECT id, external_lead_id, meta_page_id, meta_form_id, project_id,
       status, quarantine_reason, attempt_count, last_error_code, created_at, updated_at
FROM public.mkt_lead_ingest_queue
WHERE external_lead_id = '1155146997509754'
ORDER BY created_at DESC;

-- 2. Проверка последних записей в mkt_sandbox_leads и статуса NEEDS_REVIEW
SELECT id, project_id, external_source, intake_status, needs_review_reason, assigned_manager_code, created_at
FROM public.mkt_sandbox_leads
ORDER BY created_at DESC
LIMIT 5;

-- 3. Проверка отсутствия дубликатов по Lead ID 1155146997509754
SELECT external_lead_id, COUNT(*) AS rows_count
FROM public.mkt_lead_ingest_queue
WHERE external_lead_id = '1155146997509754'
GROUP BY external_lead_id;
```

Дополнительно в **Render Dashboard → `tozon-marketing-webhook-sandbox` → Logs** проверьте наличие `1155146997509754` (или `WEBHOOK_RECEIVED` / `WEBHOOK_SIGNATURE_VERIFIED`) за `15.12.2026 03:45–03:55` Душанбе (`22:45–22:55 UTC`).

---

## 3. Подготовленный контролируемый Recovery существующей заявки `1155146997509754`

Создан и проверен в `--dry-run` режиме изолированный CLI-скрипт:
`D:\tozon-crm-marketing\server\scripts\runM044cLeadRecovery.mjs`

### Встроенные гарантии безопасности
- **Dry-run по умолчанию:** без `--execute --confirm-sandbox-only` ничего не пишет в БД и не обращается к Meta.
- **Абсолютный UTC-дедлайн (`--expires-at=<ISO_UTC>`):** обязателен; при отсутствии, некорректном формате или истечении срока немедленно завершается fail-closed (`assertLiveWindowActive`).
- **Жёсткий Sandbox DB Guard:** разрешает подключение исключительно к `sxhbruwgjaeoritzpmkh` (Production БД `yeslzrrcwgcqfxhgbrqk` блокируется до открытия соединения).
- **Жёсткий allowlist:** только `Page ID = 1353508414520413` и `Form ID = 1097543083291122`.
- **Строгая дедупликация:** `UNIQUE(external_lead_id)` в `mkt_lead_ingest_queue`; повторный запуск возвращает `DEDUPLICATED_ALREADY_EXISTS` и создаёт `0` дубликатов.
- **Валидация телефонов не ослабляется:** dummy-телефон Meta Testing Tool маршрутизируется в `NEEDS_REVIEW`.
- **Автоматическое прекращение Live-режима и нулевой риск зависшего Worker:** скрипт одноразовый (single-shot) — после обработки 1 заявки немедленно закрывает соединение с БД и завершается; **Render Sandbox вообще остаётся в Mock-режиме (`workerEnabled=false`)**!

### Команда запуска (ТОЛЬКО после SQL-проверки и отдельного разрешения владельца)
```powershell
# 1. Dry-run (безопасная проверка плана без записи)
cd D:\tozon-crm-marketing\server
node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --expires-at=<ISO_UTC_PLUS_15M>

# 2. Controlled Execute (ТОЛЬКО при 0 строк в SQL и после разрешения владельца)
# node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --expires-at=<ISO_UTC_PLUS_15M> --execute --confirm-sandbox-only
```

### План отката
- Render Sandbox **не переключается** в Live-режим при single-shot Recovery (остаётся `isMock: true, workerEnabled: false, hasPageToken: false`).
- Временные env-переменные в локальном PowerShell-окне (если передавались для `--execute`) очищаются сразу после закрытия окна.
- Новые заявки в Meta не создаются, существующая заявка `1155146997509754` не удаляется, Production не затрагивается.
