# M04.4C-C4.4.1 — Recovery Binding Conflict Fix Report

**Дата:** `16.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing`  
**Предыдущий Backend SHA:** `2e28ba20bbf75293f25c2249c91ec0e1918eddf6`

---

## 1. Точная причина ошибки `MARKETING_BINDING_CONFLICT`

1. В `src/modules/marketing/leadAds/leadQueue.repository.js` метод `upsertChannelBinding()` намеренно выполняет строгий `INSERT INTO public.mkt_lead_channel_bindings ...` без `ON CONFLICT` и при нарушении уникального индекса (`23505`) возвращает `MARKETING_BINDING_CONFLICT (409)` — это защита от создания дублирующих привязок, которую ослаблять запрещено.
2. В `scripts/runM044cLeadRecovery.mjs` (коммит `2e28ba2`) этот метод вызывался **безусловно** до поиска существующей привязки, хотя активная привязка `(Page ID = 1353508414520413, Form ID = 1097543083291122, Project ID = 101)` уже существовала в изолированной БД `sxhbruwgjaeoritzpmkh` (создана при запуске Render Sandbox).
3. **Проверка на частичные записи:** ошибка произошла **до** `enqueueEvent()`, **до** `LeadQueueWorkerService.processNextJob()` и **до** любой записи в `mkt_lead_ingest_queue` и `mkt_sandbox_leads` — следовательно, неудачный запуск не оставил ни одной частичной записи.

---

## 2. Реализованное исправление

Создан изолированный fail-closed хелпер `src/modules/marketing/leadAds/recoveryBinding.helper.js` (`resolveOrCreateRecoveryBinding`) и подключён в `scripts/runM044cLeadRecovery.mjs`:

- **Повторное использование существующей привязки (`REUSED_EXISTING_BINDING`):** выполняется только при полном совпадении всех параметров (`channel_type = 'META_LEAD_ADS'`, `organization_id`, `project_id`, `meta_page_id`, `meta_form_id`, `is_active = TRUE`). Существующая привязка не удаляется, не деактивируется и не перезаписывается.
- **Fail-closed при любом несовпадении:**
  - чужая организация → `MARKETING_RECOVERY_BINDING_ORG_MISMATCH (403)`;
  - чужой проект (включая page-wide привязку с `meta_form_id IS NULL`) → `MARKETING_RECOVERY_BINDING_PROJECT_MISMATCH (409)`;
  - неоднозначная привязка → `MARKETING_RECOVERY_BINDING_AMBIGUOUS (409)`.
- **Создание новой привязки (`CREATED_NEW_BINDING`):** выполняется только при отсутствии точной активной привязки, без ослабления уникальных ограничений БД.
- **Идемпотентность Recovery CLI:** повторный запуск с тем же `Lead ID 1155146997509754` безопасно переиспользует существующую привязку и дедуплицирует заявку на уровне БД (`UNIQUE(external_source, external_lead_id)`).

---

## 3. Результаты тестирования

Полная регрессия Backend Marketing + Sandbox DB Guard (`npx.cmd vitest run --fileParallelism=false --testTimeout=15000 src/modules/marketing/__tests__`):

- **`m04_4c_c4_4_1_recoveryBindingFix.test.js`:** **3/3 PASS** (повторное использование существующей привязки, отсутствие дублей, блокировка чужого проекта/организации/page-wide привязки, сохранение 11 существующих лидов + 12-й `NEEDS_REVIEW` для `1155146997509754` + дедупликация).
- **`m04_4c_c4_2_liveAutoStopAndRecovery.test.js`:** **4/4 PASS** (абсолютный UTC-автостоп).
- **`m03_4_sandboxDbGuard.test.js`:** **4/4 PASS** (Sandbox DB Guard).
- **ИТОГО Backend Marketing:** **26/26 файлов, 156/156 тестов PASS**.

---

## 4. Точные PowerShell-команды для повторного запуска Recovery (после проверки отчёта владельцем)

```powershell
cd D:\tozon-crm-marketing\server
$exp = (Get-Date).ToUniversalTime().AddMinutes(15).ToString("yyyy-MM-ddTHH:mm:ssZ")

# 1. Контрольный dry-run с новым 15-минутным UTC-дедлайном
node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --page-id=1353508414520413 --form-id=1097543083291122 --project-id=101 --expires-at=$exp

# 2. Фактический одноразовый Recovery + встроенная проверка дедупликации и SQL-доказательства
node scripts/runM044cLeadRecovery.mjs --lead-id=1155146997509754 --page-id=1353508414520413 --form-id=1097543083291122 --project-id=101 --expires-at=$exp --execute --confirm-sandbox-only
```

*(Live Worker на Render остаётся выключенным, новые заявки в Meta не создаются, Production не затрагивается.)*

---

## 5. Фактическое подтверждение в облачном Sandbox (`PASS`)

Подтверждено фактическим запуском владельца `2026-12-15T19:37:38.803Z` на Backend SHA `95c5478aacf1a54369274e5dac39e1b57e6c33cb` в `sxhbruwgjaeoritzpmkh`:
- `bindingResolution`: **`REUSED_EXISTING_BINDING`** (`Organization ID = 1`, `Project ID = 101`, `Page ID = 1353508414520413`, `Form ID = 1097543083291122`).
- `mkt_lead_ingest_queue`: `status = 'COMPLETED'`, `attempts = 1`, `last_error_code = null`.
- `mkt_sandbox_leads`: создана запись **`ID = 12`** (`source_code = 'FACEBOOK_LEAD_ADS'`, `stage = 'NEW'`, `intake_status = 'NEEDS_REVIEW'`, `review_reason = 'MISSING_OR_INVALID_PHONE'`, `assigned_manager_id = 2`, `touchpoint_count = 1`); итог `11 → 12`.
- Повторный прогон того же `Lead ID 1155146997509754`: `enqueued = false`, `duplicate = true`.
- **Итог M04.4C-C4.4.1:** **`PASS`**.

