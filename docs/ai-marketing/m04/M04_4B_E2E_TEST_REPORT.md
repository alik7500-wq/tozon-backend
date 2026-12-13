# M04.4B — E2E Test Report (All 18 Mandatory Scenarios + SLA)

**Date:** 2026-12-14 (Asia/Dushanbe)  
**Test Suites Executed:**
- `src/modules/marketing/__tests__/m04_4b_full18Scenarios.test.js` (4/4 PASS)
- `src/modules/marketing/__tests__/m04_4_e2eLeadProcessing.test.js` (4/4 PASS)
- Full Marketing Regression + Sandbox DB Guard (`src/modules/marketing/__tests__`): **22/22 files, 139/139 tests PASS**
- **Cloud E2E Run Confirmed (`d84704e` on Render + `sxhbruwgjaeoritzpmkh`):** `enqueuedTotal = 12`, `duplicateCheck = true`, `completed_queue = 12`, `quarantined_preserved = 1`, `sandbox_leads_created = 11`, `needs_review_leads = 1`, `touchpoints_recorded = 12`. Confirmed `CREATE_CONTACT_AND_LEAD`, `APPEND_REPEAT_TOUCHPOINT`, `CREATE_PROJECT_LEAD_FOR_EXISTING_CONTACT`, and `NEEDS_REVIEW`. Round-Robin Project 101: `SYNTH_P1_M1 = 4` (`3` normal + `1` `NEEDS_REVIEW`), `SYNTH_P1_M2 = 3`, `SYNTH_P1_M3 = 3`, `SYNTH_P1_OFF = 0`.

---

## 1. Scenario-by-Scenario Results (18/18 PASS)

| # | Mandatory Scenario | Result | Verified Proof |
|---|---|---|---|
| 1 | Новая заявка создаёт контакт и лид | **PASS** | `CREATE_CONTACT_AND_LEAD` creates canonical `mkt_sandbox_contacts` + `mkt_sandbox_leads` row. |
| 2 | Повторная доставка события не создаёт дубль | **PASS** | Duplicate webhook `rr_lead_1` returns `duplicates: 1, enqueued: 0` via DB `UNIQUE`. |
| 3 | Повторное обращение клиента сохраняет историю | **PASS** | `repeat_client_1` → `APPEND_REPEAT_TOUCHPOINT`, `touchpoint_count = 2`, preserves `assigned_manager_id` & `first_campaign_id`, updates `last_campaign_id`. |
| 4 | Один клиент интересуется двумя ЖК | **PASS** | `cross_proj_client_1` (Project 102) reuses same `contact_id` and creates independent active lead in Project 102. |
| 5 | Неизвестная страница направляется в карантин | **PASS** | `synth_unknown_999` → `quarantined: 1`, `status = QUARANTINED`, `project_id = NULL`. |
| 6 | Некорректный телефон направляется в NEEDS_REVIEW | **PASS** | `bad_phone_lead` (`123`) & ambiguous 10-digit foreign number → `intakeStatus = NEEDS_REVIEW`, `contact_id = NULL`, zero fabricated data. |
| 7 | Менеджер назначается автоматически | **PASS** | Atomic Round-Robin assigns active manager + sets `assigned_at` & `sla_due_at`. |
| 8 | 9 новых независимых заявок равномерно распределяются между 3 активными менеджерами ЖК1 | **PASS** | Exact **3 / 3 / 3** distribution across `P1_M1`, `P1_M2`, `P1_M3`. |
| 9 | Неактивный менеджер не получает заявки | **PASS** | `P1_OFF` (`is_active = false`) received **0** leads. |
| 10 | При отсутствии менеджеров заявка сохраняется как `UNASSIGNED_NO_MANAGER` | **PASS** | Project 103 (0 active managers) → `intakeStatus = UNASSIGNED_NO_MANAGER`, lead preserved. |
| 11 | Межпроектный доступ запрещён | **PASS** | User scoped to Project 101 sees ONLY Project 101 leads (`GET /sandbox-leads`) and gets `403 MARKETING_LEADS_PROJECT_FORBIDDEN` on cross-project bindings/replay. |
| 12 | Временная ошибка обрабатывается повторно | **PASS** | `META_TEMP_503` (retryable) → `RETRY_PENDING` → succeeds as `COMPLETED` on retry. |
| 13 | Постоянная ошибка направляется в DLQ | **PASS** | `META_PERM_400` (`retryable: false`) → immediate `DEAD_LETTER` + attempt history. |
| 14 | После перезапуска обработка восстанавливается | **PASS** | File-backed PGlite closed & reopened mid-retry → `temp_err_lead` recovered and completed cleanly. |
| 15 | Параллельная обработка не создаёт дубли | **PASS** | `Promise.all` parallel intakes for identical phone+project → partial unique index guarantees `1` contact & `1` active lead. |
| 16 | Рекламная атрибуция сохраняется | **PASS** | All 13 processed events recorded immutable `mkt_lead_touchpoints` + `first_*`/`last_*` campaign/adset/ad/form/page IDs. |
| 17 | Неавторизованный запуск Worker запрещён | **PASS** | Unauthenticated / `CASHIER` `POST /lead-ads/worker/run-once` → `403 MARKETING_LEADS_FORBIDDEN`; flags OFF → `503`. |
| 18 | Частичный сбой не приводит к потере заявки или дублю контакта/лида | **PASS** | Simulated crash right before `markCompleted()` → retry succeeds with `contactCnt = 1`, `leadCnt = 1`, `status = COMPLETED`. |

---

## 2. Per-Project Configurable SLA & Weekend Calendar Tests (4/4 PASS)

| Case | Input (`Asia/Dushanbe` UTC+5) | Schedule | Expected & Actual `sla_due_at` |
|---|---|---|---|
| Working hours | Mon 10:00 (05:00Z), 15m | 09:00–18:00, Sun off | Mon 10:15 (`05:15Z`) **PASS** |
| After work end | Mon 19:00 (14:00Z), 15m | 09:00–18:00, Sun off | Tue 09:15 (`04:15Z`) **PASS** |
| Before work start | Mon 07:30 (02:30Z), 15m | 09:00–18:00, Sun off | Mon 09:15 (`04:15Z`) **PASS** |
| Weekend day | Sun 12:00 / Sat 12:00 | Sun off (A) / Sat+Sun off (B) | Mon 09:15 (`04:15Z`) / Mon 10:20 (`05:20Z`) **PASS** |
