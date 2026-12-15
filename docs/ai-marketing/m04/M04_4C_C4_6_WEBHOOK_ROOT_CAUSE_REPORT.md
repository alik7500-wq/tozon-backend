# M04.4C-C4.6 — Webhook Root Cause Investigation Report

**Дата расследования:** `16.12.2026 01:20` (Asia/Dushanbe) / `2026-12-15T20:19:51Z`  
**Ветка:** `feat/ai-marketing`  
**Базовый Backend SHA:** `f4680fe9e26e45dc1f6ac1f90112c6ef6f3f0649`  
**Режим:** строго `GET`-only по Meta, без создания/удаления заявок, без включения Live Worker, без изменения 12 существующих лидов и Production.

---

## 1. Итоговые статусы (строго по фактическим доказательствам)

| Параметр | Статус | Фактическое основание |
|---|---|---|
| **ROLLBACK** | **`PASS`** | Живой `GET /health` Render (`2026-12-15T20:19:51Z`): `HTTP 200`, `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`, `liveWindowExpiresAt: null`, `dbReachable: true` |
| **META LEAD CREATION** | **`PASS`** | Живой `GET /1097543083291122/leads` и `/test_leads` подтвердил создание **новой** тестовой заявки **`1027405279861596`** в **`2026-12-15T20:11:24+0000`** (`16.12.2026 01:11:24` Душанбе — за 2 мин 24 с до истечения Live-окна в `20:13:48Z`), `leads_count: 1`, `is_organic: true` |
| **APP WEBHOOK CONFIGURATION** | **`UNVERIFIED_ON_META_SIDE`** | Подписка страницы `GET /1353508414520413/subscribed_apps` → **`PASS`** (`TOZON AI Marketing`, `1693612795557994`, `subscribed_fields: ["leadgen"]`), `leadgen_tos_accepted: true`. Однако `GET /1693612795557994/subscriptions` требует App Access Token (`code 104`) — фактический `Callback URL`, `App Mode` и **Leads Access Manager → вкладка CRMs** требуют визуальной проверки владельцем в Meta UI |
| **WEBHOOK DELIVERY** | **`NOT_DELIVERED`** | В `mkt_lead_ingest_queue` `0` записей по `1027405279861596`; статус в Testing Tool оставался `Pending`; Render Logs за `20:08–20:16 UTC` недоступны агенту |
| **SIGNATURE VERIFICATION** | **`PASS (BACKEND & LOCAL)`** | Живой probe `POST /api/marketing/webhooks/meta-leadgen` без подписи → `HTTP 401 WEBHOOK_SIGNATURE_MISSING`; локальные тесты HMAC-SHA256 (`rawBody`, `timingSafeEqual`) — **PASS** |
| **QUEUE INTAKE** | **`PASS (LOCAL) / NOT_TRIGGERED (CLOUD)`** | Локальный синтетический E2E (Webhook → Queue → Worker → Sandbox CRM → Dedup) — **PASS**; в облачный Sandbox событие от Meta не поступило |
| **ROOT CAUSE** | **`HYPOTHESES_NARROWED_TO_META_SIDE`** | Дефектов в коде Backend Webhook не выявлено; точное подтверждение между 3 гипотезами на стороне Meta требует проверки Render Logs (`20:08–20:16 UTC`) и Meta Leads Access Manager → CRMs |
| **FIX** | **`NO_BACKEND_CODE_CHANGE_REQUIRED`** | Код маршрута, `express.raw`, `X-Hub-Signature-256`, `object=page`/`field=leadgen`, allowlist и UTC-автостопа корректен и подтверждён тестами |
| **READY FOR FINAL E2E** | **`NO (PENDING OWNER META & LOGS CHECK)`** | Станет `YES` сразу после проверки Render Logs (`20:08–20:16 UTC`) и добавления приложения `TOZON AI Marketing` (`1693612795557994`) в Leads Access Manager → CRMs |
| **PRODUCTION READINESS** | **`BLOCKED`** | `PRODUCTION_BLOCKED` сохраняется; переход к M05 запрещён |

---

## 2. Ключевое фактическое открытие

1. **Новая заявка в Meta РЕАЛЬНО создана:**
   - **`leadgen_id`:** **`1027405279861596`**
   - **`created_time`:** `2026-12-15T20:11:24+0000` (`16.12.2026 01:11:24` Asia/Dushanbe)
   - **`form_id`:** `1097543083291122`, `is_organic: true`, `leads_count: 1`.
   - Создана в момент, когда Live-окно Render было активно (до `20:13:48 UTC`) и сервер не находился в cold start (за 2 мин до этого выполнялся деплой).
2. **Backend Webhook на Render исправен и доступен:**
   - Маршрут `POST https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen` отвечает мгновенно (`401 WEBHOOK_SIGNATURE_MISSING` без подписи).
   - `express.raw({ type: 'application/json', limit: maxBodyBytes })` сохраняет `rawBody` до парсинга JSON.
   - `leadWebhook.service.js` корректно обрабатывает `object === 'page'`, `changes[].field === 'leadgen'`, `X-Hub-Signature-256`, allowlist (`1353508414520413`, `1097543083291122`), и принимает Webhook даже после истечения Live-окна (в очередь `RECEIVED`).
   - В M04.2.3 (`13.12.2026`) кнопка **Test** из Meta Developers Webhooks успешно доставляла POST-события на этот же Callback URL (`WEBHOOK_SIGNATURE_VERIFIED`, `HTTP 200`).

---

## 3. Непроверенные гипотезы первопричины (требуют 2-минутной проверки владельцем)

### Гипотеза №1 (наиболее вероятная) — Отсутствие доступа приложения (CRM) в **Leads Access Manager**
- В C4.1 системному пользователю `TozonMarketing` было включено разрешение «Лиды» (вкладка People/System Users), что сразу открыло `GET /leads`.
- Однако для доставки **Webhook `leadgen`** Meta отдельно проверяет **Business Settings → Integrations → Leads Access → страница `TOZON PLAZA` (`1353508414520413`) → вкладка CRMs**: приложение **`TOZON AI Marketing` (`1693612795557994`)** должно быть явно добавлено в список разрешённых CRM. Без этого Meta создаёт тестовый лид (`1027405279861596`), но не отправляет Webhook в приложение (и в Testing Tool висит `Pending`).

### Гипотеза №2 — Режим приложения (`Development` vs `Live`) / Callback URL / Подписка поля `leadgen` на уровне App
- `GET /1693612795557994/subscriptions` недоступен через System User Token (`code 104`), поэтому агент не может программно прочитать фактический `Callback URL` и статус поля `leadgen` в настройках App `1693612795557994` → Webhooks → Page.
- Также в `Development Mode` Meta Lead Ads Testing Tool доставляет `leadgen` только для пользователей с ролью Admin/Developer/Tester в приложении.

### Гипотеза №3 — Отклонение входящего POST на Render (`403` / `400` / таймаут)
- Проверяется однозначно по **Render Logs** за `2026-12-15 20:08–20:16 UTC` (`01:08–01:16` Душанбе):
  - Если за `20:08–20:16 UTC` **нет ни одной записи `WEBHOOK_RECEIVED`** → Meta **не отправляла** POST-запрос на Render (100% подтверждает Гипотезу №1 или №2 на стороне Meta).
  - Если есть `WEBHOOK_RECEIVED` + `WEBHOOK_SIGNATURE_REJECTED` (`403`) → несовпадение `META_LEAD_ADS_APP_SECRET` на Render.

---

## 4. Результаты локальных тестов (без обращения к Meta и облачной БД)

Проверены 4 тестовых файла (`m04_1_webhookHttpIntegration.test.js`, `m04_4c_c4_2_liveAutoStopAndRecovery.test.js`, `m04_4c_c4_4_1_recoveryBindingFix.test.js`, `m03_4_sandboxDbGuard.test.js`):
- Подписанный Webhook → `X-Hub-Signature-256` → Queue → Worker → Normalizer → Sandbox CRM → Deduplication: **PASS**
- Неверная/отсутствующая подпись (`401`/`403`): **PASS**
- Неправильная страница/форма (allowlist → `QUARANTINED`): **PASS**
- Истечение абсолютного UTC-дедлайна (`503 MARKETING_LEAD_ADS_LIVE_WINDOW_EXPIRED`): **PASS**
- Sandbox DB Guard (запрет Production `yeslzrrcwgcqfxhgbrqk`): **PASS (`4/4`)**

---

## 5. Точные действия владельца для окончательного подтверждения причины (2 минуты)

1. **Render Logs (`tozon-marketing-webhook-sandbox` → Logs):**
   - Отфильтровать период **`2026-12-15 20:08–20:16 UTC`** (`16.12.2026 01:08–01:16` Душанбе) и проверить наличие `WEBHOOK_RECEIVED` / `WEBHOOK_SIGNATURE_REJECTED` / `LEAD_EVENT_ENQUEUED`.
2. **Meta Business Settings → Integrations → Leads Access:**
   - Выбрать страницу **`TOZON PLAZA` (`1353508414520413`)**.
   - Открыть вкладку **CRMs** и проверить, добавлено ли приложение **`TOZON AI Marketing` (`1693612795557994`)**. Если его нет — нажать **Assign CRMs** и добавить `TOZON AI Marketing`.
3. **Meta Developers → App `TOZON AI Marketing` (`1693612795557994`) → Webhooks → Object `Page`:**
   - Убедиться, что Callback URL равен точно `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen`, а поле `leadgen` имеет статус **Subscribed**.
   - Проверить статус **App Mode** (Development / Live) и нажать **Track Status** в `https://developers.facebook.com/tools/lead-ads-testing/` для `1027405279861596`, чтобы увидеть точную причину статуса `Pending` / код ошибки Meta.

---

## 6. План одного финального E2E-теста (ТОЛЬКО после устранения причины и отдельного разрешения)

1. Убедиться, что `TOZON AI Marketing` (`1693612795557994`) добавлено в **Leads Access Manager → CRMs** для страницы `TOZON PLAZA`, а Callback URL и подписка `leadgen` подтверждены.
2. Включить 15-минутное Live-окно Render с абсолютным `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT=<UTC+15m>` и `META_LEAD_ADS_PAGE_TOKEN`.
3. Удалить тестовый лид `1027405279861596` в Meta Testing Tool (с разрешения владельца), создать **1 новый синтетический лид** и нажать **Track Status** → убедиться в `HTTP 200` от Render.
4. Зафиксировать `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` → `WORKER_JOB_PROCESSED` в Render Logs и создание 13-го лида в `mkt_sandbox_leads` (с сохранением всех 12 прежних записей) + дедупликацию.
5. Немедленно откатить Render в `MOCK`, удалить `META_LEAD_ADS_PAGE_TOKEN` и `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`, подтвердить `/health`.

---

## 7. Обновление статуса публикации приложения (M04.4C-C4.7)

Подтверждено владельцем `16.12.2026 01:44 GMT+5`:
- **Meta App Publication (`TOZON AI Marketing`, App ID `1693612795557994`):** **`PASS`** (`App Mode: PUBLISHED / LIVE`, `Required Actions: 0`).
- **Leads Access Manager:** CRM `TOZON AI Marketing` отображается в Leads Access Manager (в C4.7 дополнительно проверяется привязка к целевому `Page ID = 1353508414520413`).
- Переход к финальному контролируемому Live E2E оформлен в `M04_4C_C4_7_FINAL_LIVE_E2E_REPORT.md`.

