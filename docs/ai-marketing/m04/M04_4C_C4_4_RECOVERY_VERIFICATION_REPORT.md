# M04.4C-C4.4 — Controlled Lead Recovery & Final E2E Verification Report

**Дата:** `15.12.2026 23:58` (Asia/Dushanbe) / `2026-12-15T18:58Z`  
**Ветка:** `feat/ai-marketing`  
**Контрольный Backend SHA (до отчёта):** `688008c97428c44711f100dc247221a102d43842`  
**Целевой контур:** Marketing Sandbox (`sxhbruwgjaeoritzpmkh`), проект `101` (`TOZON PLAZA`)  
**Существующая тестовая заявка:** `Lead ID = 1155146997509754` · `Page ID = 1353508414520413` · `Form ID = 1097543083291122`

---

## 1. Итоговая таблица статусов (до фактического `--execute`)

| Компонент | Статус | Фактическое основание |
|---|---|---|
| **META RETRIEVAL** | **`PASS`** | Подтверждено в C4.1 (`GET /1097543083291122/leads`, `/test_leads` и прямой `GET /1155146997509754` → `ok: true`, `leadgen_tos_accepted: true`, `targetAppSubscribed: true`) |
| **WEBHOOK DELIVERY** | **`NOT_DELIVERED (INITIAL LEAD)`** | Подтверждено владельцем: в `mkt_lead_ingest_queue` **0 записей** по `1155146997509754`. Успешный Recovery **НЕ считается** доказательством автоматической доставки Webhook |
| **QUEUE INTAKE** | **`PENDING_EXECUTE_APPROVAL`** | Подготовлен штатный `enqueueEvent` в `runM044cLeadRecovery.mjs` (dry-run `PASS`, запись ожидает отдельного разрешения владельца) |
| **SANDBOX CRM INTAKE** | **`PENDING_EXECUTE_APPROVAL`** | В `mkt_sandbox_leads` сейчас 11 прежних записей; заявка `1155146997509754` ещё не записывалась (ожидает разрешения владельца на `--execute`) |
| **DEDUPLICATION** | **`PASS (LOCAL) / PENDING (CLOUD)`** | Локально в PGlite для `1155146997509754` подтверждено (`1` запись, `duplicates: 1`); в облачной БД будет подтверждено повторным запуском после `--execute` |
| **AUTO-STOP** | **`PASS`** | Абсолютный UTC-срок `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT` реализован, протестирован (`4/4` PASS) и развёрнут на Render (`8d51176`) |
| **ROLLBACK** | **`PASS`** | Подтверждено живым `GET /health` Render: `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"` |
| **FINAL E2E** | **`BLOCKED (PENDING RECOVERY EXECUTE & LIVE WEBHOOK RE-VERIFICATION)`** | Ожидает разрешения владельца на `--execute` Recovery; кроме того, автоматическая доставка живого `leadgen` Webhook от Meta для новой/повторной доставки остаётся отдельной проверкой |
| **PRODUCTION READINESS** | **`BLOCKED`** | `PRODUCTION_BLOCKED` сохраняется; переход к M05 запрещён до завершения проверки M04 |

---

## 2. Исправленные диагностические SQL-запросы (строго по фактической схеме миграций `086` и `090`)

Ранее ошибочно указанные `attempt_count` и `external_source` (в `mkt_sandbox_leads`) исправлены по реальным DDL-файлам (`086_mkt_lead_ingest_queue.sql` и `090_mkt_sandbox_crm_intake.sql`) без изменения структуры таблиц:

```sql
-- 1. Проверка очереди mkt_lead_ingest_queue по Lead ID 1155146997509754
SELECT id, external_source, external_lead_id, meta_page_id, meta_form_id, project_id,
       status, quarantine_reason, attempts, last_error_code, received_at, completed_at, updated_at
FROM public.mkt_lead_ingest_queue
WHERE external_lead_id = '1155146997509754'
ORDER BY received_at DESC;

-- 2. Проверка отсутствия/наличия заявки 1155146997509754 непосредственно в mkt_sandbox_leads
SELECT id, project_id, source_code, stage, intake_status, review_reason,
       first_external_lead_id, last_external_lead_id, first_page_id, first_form_id,
       assigned_manager_id, touchpoint_count, received_at
FROM public.mkt_sandbox_leads
WHERE first_external_lead_id = '1155146997509754'
   OR last_external_lead_id = '1155146997509754';

-- 3. Проверка целостности существующих 11 записей в mkt_sandbox_leads
SELECT COUNT(*)::int AS total_sandbox_leads,
       COUNT(*) FILTER (WHERE intake_status = 'NEEDS_REVIEW')::int AS needs_review_count
FROM public.mkt_sandbox_leads;
```

---

## 3. Результаты Dry-Run `runM044cLeadRecovery.mjs` (UTC-дедлайн ≤ 15 минут)

Команда:
```powershell
node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --page-id=1353508414520413 --form-id=1097543083291122 --project-id=101 --expires-at=2026-12-15T19:13:09Z
```

Фактический результат:
```json
{
  "ok": true,
  "dryRun": true,
  "plan": {
    "mode": "DRY_RUN",
    "leadId": "1155146997509754",
    "pageId": "1353508414520413",
    "formId": "1097543083291122",
    "projectId": 101,
    "allowedSandboxRef": "sxhbruwgjaeoritzpmkh",
    "liveWindowStatus": "ACTIVE",
    "liveWindowExpiresAt": "2026-12-15T19:13:09.000Z",
    "deduplication": "UNIQUE(external_lead_id) in mkt_lead_ingest_queue",
    "phoneValidation": "STRICT (never weakened; dummy phones -> NEEDS_REVIEW)",
    "autoStop": "Single-shot CLI exits immediately after 1 lead; Render stays in MOCK mode"
  }
}
```

- Запись в БД **не выполнялась**; Live Worker на Render **не включался**; новые заявки в Meta **не создавались**.

---

## 4. Диагностика Webhook: почему первоначальная заявка `1155146997509754` не попала в очередь

На основании фактических временных меток и ответов Meta Graph API:
1. **Хронология:** заявка `1155146997509754` была создана в `15.12.2026 03:45:58` Душанбе (`2026-12-14T22:45:58+0000`).
2. **Права в момент создания (`03:45:58`):** при диагностике в `03:51:16` Graph API вернул `leads_count: 1`, но `GET /1097543083291122/leads → []`, потому что на тот момент системному пользователю `TozonMarketing` ещё **не было включено** разрешение «Лиды» для страницы `TOZON PLAZA` (владелец включил его позже, перед C4.1 в `04:15`).
3. **Причина недоставки Webhook:** когда у приложения/системного пользователя отсутствует доступ к лидам страницы в Business Settings / Leads Access Manager в момент создания события, Meta помечает доставку в Testing Tool как `Pending` и не доставляет событие `leadgen` на Callback URL (в `mkt_lead_ingest_queue` зафиксировано `0` записей).
4. **Разделение статусов:** предстоящий контролируемый Recovery подтвердит цепочку **`Meta Graph API → Queue → Worker → Normalizer → Sandbox CRM Intake (NEEDS_REVIEW) → Deduplication`** (и сохранность 11 прежних записей), но **НЕ заменяет** подтверждение автоматической доставки живого Webhook от Meta.

---

## 5. Действия владельца для запуска фактической записи (`--execute`)

После вашего отдельного разрешения на фактическую запись в изолированную БД `sxhbruwgjaeoritzpmkh` (Render при этом остаётся в `MOCK`, `workerEnabled=false`):

1. В вашем локальном PowerShell (где `MARKETING_SANDBOX_DATABASE_URL` указывает строго на `sxhbruwgjaeoritzpmkh`, а `META_ACCESS_TOKEN` берётся из `.env.marketing.local` без вывода на экран) выполнить одноразовый `--execute` с новым абсолютным дедлайном `+15 минут` UTC:
   ```powershell
   cd D:\tozon-crm-marketing\server
   $exp = (Get-Date).ToUniversalTime().AddMinutes(15).ToString("yyyy-MM-ddTHH:mm:ssZ")
   # Первый запуск — фактический Recovery через штатный Queue + Worker + SandboxCrmIntakeService:
   node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --page-id=1353508414520413 --form-id=1097543083291122 --project-id=101 --expires-at=$exp --execute --confirm-sandbox-only
   # Второй запуск того же Lead ID — проверка дедупликации (ожидаем DEDUPLICATED_ALREADY_EXISTS):
   node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --page-id=1353508414520413 --form-id=1097543083291122 --project-id=101 --expires-at=$exp --execute --confirm-sandbox-only
   ```
2. Выполнить 3 исправленных SQL-запроса из раздела 2 и подтвердить:
   - `mkt_lead_ingest_queue`: ровно **1 запись** (`status='COMPLETED'`) по `1155146997509754`;
   - `mkt_sandbox_leads`: общее число увеличилось с **11 до 12** (прежние 11 не повреждены), новая запись имеет `intake_status='NEEDS_REVIEW'` и `first_external_lead_id='1155146997509754'`.
