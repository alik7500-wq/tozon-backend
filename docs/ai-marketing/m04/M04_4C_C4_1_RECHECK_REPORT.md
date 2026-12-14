# M04.4C-C4.1 — Отчёт о повторной проверке получения лидов (Recheck Report)

**Дата и время проверки:** `15.12.2026 04:15` (Asia/Dushanbe) / `2026-12-14T23:15:28Z`  
**Ветка:** `feat/ai-marketing`  
**Режим:** строго `GET`-only (заявки не создавались и не удалялись, новые токены не генерировались, секреты и ПДн не раскрывались).

## Итоговые статусы

- **Meta Lead Ads Read & Retrieval (Graph API `v27.0`):** **`PASS`** (разрешение «Лиды» для `TozonMarketing` устранило пустой ответ — тестовая заявка **`1155146997509754`** успешно получена через `/leads`, `/test_leads` и прямой `GET /1155146997509754`).
- **Сквозное подтверждение Webhook → Sandbox CRM → Дедупликация + Откат Render:** **`BLOCKED`** (Render Logs и изолированная БД `sxhbruwgjaeoritzpmkh` недоступны агенту напрямую; кроме того, выявлен важный дефект автостопа при холодном рестарте Render Free Tier).
- **`PRODUCTION_BLOCKED`** сохраняется.

---

## 1. Фактические результаты всех 9 проверок

| № | Проверка | Фактический ответ API / Сервиса | Статус |
|---|---|---|---|
| 1 | Идентичность System User & App | `GET /v27.0/me` → `TozonMarketing` (`122099482047578166`); `GET /v27.0/app` → `TOZON AI Marketing` (`1693612795557994`) | **PASS** |
| 2 | Обмен `PAGE_NODE_EXCHANGE` + идентичность Page | `GET /1353508414520413?fields=id,name,access_token` → `hasPageToken: true`; `GET /me` (Page Token) → `TOZON PLAZA` (`1353508414520413`) | **PASS** |
| 3 | Проверка `leadgen_tos_accepted` | `GET /1353508414520413?fields=id,name,leadgen_tos_accepted` → **`true`** | **PASS** |
| 4 | Подписка `leadgen` (`GET /subscribed_apps`) | `targetAppSubscribed: true` (`1693612795557994`) | **PASS** |
| 5 | `GET /1097543083291122/leads` | **`ok: true, count: 1`** → **`leadgen_id: "1155146997509754"`**, `created_time: "2026-12-14T22:45:58+0000"` (`15.12.2026 03:45:58` Душанбе), `form_id: "1097543083291122"`, `is_organic: true`, `platform: null`; поля: `email` (заполнено), `full_name` (Meta dummy placeholder), `phone_number` (Meta dummy placeholder) | **PASS** |
| 6 | `GET /1097543083291122/test_leads` | **`ok: true, count: 1`** → **`leadgen_id: "1155146997509754"`** | **PASS** |
| 7 | Прямой `GET /1155146997509754` (имитация Worker) | **`ok: true`** — Page Access Token успешно читает карточку лида и все 3 поля | **PASS** |
| 8 | Состояние Render Sandbox Worker и факт автостопа | `GET /health` в `04:15:28` Душанбе → `HTTP 200`, `provider: "LIVE_META_LEAD_ADS_PROVIDER"`, `isMock: false`, **`workerEnabled: true`**, **`workerActive: true`**, `liveWindowExpiresAt: "2026-12-14T23:45:42.156Z"` (**`04:45:42` Душанбе**), `liveWindowExpired: false`, `hasPageToken: true`, `dbReachable: true` | **FAIL (дефект автостопа при spin-down)** |
| 9 | Webhook, очередь `mkt_lead_ingest_queue`, `mkt_sandbox_leads` и дедупликация | Недоступно агенту (Render Logs и Supabase `sxhbruwgjaeoritzpmkh` физически изолированы) | **BLOCKED (нужна проверка владельца)** |

---

## 2. Критическое техническое наблюдение по автостопу на Render Free Tier

- При обращении в `04:15:28` (через 24 минуты после предыдущего запроса `03:51`) Render Free Tier выполнил **холодный старт (spin-up)** контейнера в `04:15:42` (`23:15:42Z`).
- Поскольку `liveWindowExpiresAtMs` вычислялся относительно времени старта процесса (`Date.now() + 30 min`), при холодном рестарте окно автоматически продлилось до `04:45:42` Душанбе.
- **Вывод:** in-memory относительный таймер НЕ гарантирует остановку при spin-down/spin-up на Render Free Tier. Для абсолютной гарантии автостопа перед будущими тестами следует добавить фиксированную переменную `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT` (ISO UTC), а **прямо сейчас владельцу необходимо вручную откатить Render Environment** (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN`).

---

## 3. Оставшиеся препятствия для закрытия `LIVE_E2E_PASS`

1. **Проверить в Render Logs (`tozon-marketing-webhook-sandbox`) с `03:45` Душанбе (`22:45 UTC`)** наличие `leadgen_id: "1155146997509754"` (`WEBHOOK_RECEIVED`, `LEAD_EVENT_ENQUEUED`, `WORKER_JOB_PROCESSED`).
2. **Проверить в Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) SQL Editor:**
   ```sql
   SELECT id, external_lead_id, meta_page_id, meta_form_id, status, quarantine_reason, last_error_code, created_at
   FROM public.mkt_lead_ingest_queue WHERE external_lead_id = '1155146997509754';
   SELECT id, project_id, external_source, intake_status, created_at
   FROM public.mkt_sandbox_leads ORDER BY created_at DESC LIMIT 5;
   ```
3. **Выполнить откат Render Sandbox** по `M04_4C_C4_ROLLBACK_PLAN.md` и подтвердить `isMock: true`, `workerEnabled: false`, `hasPageToken: false`.
