# M04.2 — Sandbox Webhook Deployment Report

- **Дата:** 2026-12-13 (Asia/Dushanbe)
- **Среда:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, `D:\tozon-crm-marketing\client`, ветки `feat/ai-marketing`)
- **Контрольные SHA:**
  - **Backend (отправлено в `origin/feat/ai-marketing`):** `bdc110634f8f0d49fb45c0daf57392b8e2de4c3e` *(репозиторий `https://github.com/alik7500-wq/tozon-backend.git`, ветка `feat/ai-marketing`; `0` секретов в истории Git, `main` не изменялся)*
  - **Frontend:** `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`
- **Конфигурация Render:** [render.marketing-sandbox.yaml](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/render.marketing-sandbox.yaml) проверена.

---

## 1. Выявленные блокеры автоматического создания сервиса Render (честный статус)

1. **Отсутствие Render CLI и `RENDER_API_KEY` в локальной среде:**
   - Проверка среды: `RENDER_CLI=False`, `RENDER_API_KEY_ENV=False`, `HAS_RENDER_KEY_IN_ENV=False`.
   - Согласно политике безопасности, Antigravity не обходит контроль доступа и не создаёт облачные ресурсы без авторизованного API/CLI. Создание сервиса `tozon-marketing-webhook-sandbox` требует 2-минутного действия владельца в Render Dashboard (инструкция ниже) либо предоставления `RENDER_API_KEY`.
2. **Отсутствие `META_LEAD_ADS_APP_SECRET` (`HAS_APP_SECRET=False`):**
   - `META_LEAD_ADS_VERIFY_TOKEN` (64 hex-символа / 256 бит) уже сгенерирован и сохранён в gitignored `.env.marketing.local`.
   - `META_LEAD_ADS_APP_SECRET` должен быть добавлен владельцем напрямую в Render Dashboard Environment (без передачи в чат и Git).

---

## 2. Стоимость сервиса и целевые URL

- **Тариф Render:** **`Free` (`\$0 / мес`)** — дополнительные платные услуги **не требуются** для временного Sandbox-тестирования.
- **Ожидаемый URL сервиса после создания в Render Dashboard:**
  - Base URL: `https://tozon-marketing-webhook-sandbox.onrender.com`
  - Health Check URL: `https://tozon-marketing-webhook-sandbox.onrender.com/health`
  - **Callback URL для Meta Webhooks:** `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen`
- **Статус публичного Health Check:** `PENDING_RENDER_SERVICE_CREATION` (локальный HTTP-слой проверен: `200 OK`, `apiVersion: "v27.0"`, `dbMode: "ISOLATED_PGLITE_SANDBOX"`).

---

## 3. Результаты локальных HTTP-тестов и проверка перезапуска (задача #16)

| Проверка | Результат | Детали |
|---|---|---|
| `GET /health` (локальный Sandbox HTTP) | **PASS (`200`)** | `{ ok: true, apiVersion: "v27.0", dbMode: "ISOLATED_PGLITE_SANDBOX" }`, `0` секретов |
| `GET` challenge с верным / неверным Verify Token | **PASS (`200` / `403`)** | Timing-safe сравнение `META_LEAD_ADS_VERIFY_TOKEN` |
| `POST` Webhook без подписи / с неверной / с верной `X-Hub-Signature-256` | **PASS (`401` / `403` / `200`)** | `HMAC-SHA256` по сырым байтам `express.raw` |
| Дедупликация синтетической заявки до перезапуска | **PASS** | 1-й вызов: `enqueued: 1, duplicates: 0`; 2-й вызов: `enqueued: 0, duplicates: 1` |
| **Поведение при перезапуске сервера (in-memory PGlite)** | **ПОДТВЕРЖДЕНО ОГРАНИЧЕНИЕ** | После перезапуска процесса (`inst1.db.close()` → `inst2`) повторная доставка того же `leadgen_id` дала `enqueued: 1, duplicates: 0` (`inMemoryPgliteStateLostOnRestart: true`) |
| Изоляция от Production | **VERIFIED** | `0` переменных Production Supabase, отдельный сервис и ветка `feat/ai-marketing`, `main`, Instagram Direct и POPUTKI.ONLINE не затронуты |

### Зафиксированные ограничения тестовой среды (Render Free + in-memory PGlite)
1. **Потеря состояния при перезапуске / spin-down:** на тарифе Render Free сервис засыпает через ~15 минут бездействия (холодный старт ~30–50 сек) и сбрасывает in-memory PGlite — **очередь (`mkt_lead_ingest_queue`), DLQ, история дедупликации (`leadgen_id`) и `mkt_lead_touchpoints` теряются при каждом перезапуске**.
2. **Непригодность для постоянной эксплуатации:** in-memory PGlite допустим **исключительно** для контролируемой живой проверки Webhook M04.2. Для постоянного приёма лидов (M04.3+/Production) обязателен постоянный PostgreSQL и платный не засыпающий тариф Render.

---

## 4. Пошаговая инструкция владельцу (Render + безопасное копирование Verify Token + Meta Webhooks)

### Шаг A. Создать изолированный сервис на Render (2 минуты, `\$0/мес`)
1. Откройте **Render Dashboard → New → Web Service**: `https://dashboard.render.com/web/new`
2. Выберите репозиторий **`alik7500-wq/tozon-backend`** и ветку **`feat/ai-marketing`** (уже отправлена на GitHub, SHA `bdc110634f8f0d49fb45c0daf57392b8e2de4c3e`).
3. Задайте параметры:
   - **Name:** `tozon-marketing-webhook-sandbox`
   - **Region:** `Frankfurt (EU Central)`
   - **Branch:** `feat/ai-marketing`
   - **Build Command:** `npm ci`
   - **Start Command:** `node src/modules/marketing/leadAds/webhookSandboxServer.js`
   - **Instance Type:** `Free` (`\$0/month`)
   - **Advanced → Health Check Path:** `/health`
   - **Advanced → Auto-Deploy:** **`Off` (выключено!)**
4. В разделе **Environment Variables** добавьте **только** переменные Sandbox (никаких `SUPABASE_URL` / `SUPABASE_SERVICE_ROLE_KEY`!):
   - `NODE_ENV=production`
   - `MARKETING_AI_LIVE_ENABLED=false`
   - `MARKETING_LEAD_ADS_ENABLED=true`
   - `MARKETING_LEAD_ADS_PROVIDER=mock` *(пока не разрешён живой приём лидов)*
   - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=false`
   - `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`
   - `META_API_VERSION=v27.0`
   - `META_APP_ID=1693612795557994`
   - `META_BUSINESS_PORTFOLIO_ID=1837125720756139`
   - `META_AD_ACCOUNT_ID=act_1487124836940471`
   - `META_LEAD_ADS_PILOT_PROJECT_ID=3`
   - `META_LEAD_ADS_PAGE_ID=<Facebook Page ID TOZON PLAZA>`
   - `META_LEAD_ADS_VERIFY_TOKEN=<скопировать из Шага B>`
   - `META_LEAD_ADS_APP_SECRET=<скопировать из Meta App Settings → Basic → App Secret>`

### Шаг B. Безопасное копирование `META_LEAD_ADS_VERIFY_TOKEN` в буфер обмена (без вывода на экран)
Выполните в PowerShell на вашем компьютере — токен скопируется прямо в буфер обмена без печати в консоль:
```powershell
((Select-String -Path 'D:\tozon-crm-marketing\server\.env.marketing.local' -Pattern '^META_LEAD_ADS_VERIFY_TOKEN=').Line -split '=', 2)[1] | Set-Clipboard
```
После вставки в Render и Meta очистите буфер обмена: `Set-Clipboard -Value ''`.

### Шаг C. Настройка Meta Webhooks (после того как `/health` на Render вернёт `200 OK`)
1. Откройте **Meta for Developers → TOZON AI Marketing (`1693612795557994`) → Webhooks**:
   - `https://developers.facebook.com/apps/1693612795557994/webhooks/`
2. Выберите объект **`Page`** → нажмите **Edit Subscription**.
3. Введите:
   - **Callback URL:** `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen` *(или фактический URL вашего нового сервиса Render)*
   - **Verify Token:** вставьте из буфера обмена (Шаг B).
4. Нажмите **Verify and Save**, затем в списке полей включите подписку на **`leadgen`**.
5. Пришлите фактический URL сервиса Render (без секретов!) для выполнения удалённых HTTP-проверок `GET /health`, `GET` challenge, `POST` HMAC и дедупликации.

---

## 5. Итоговые статусы

- `SANDBOX_BLOCKED` *(ветка `feat/ai-marketing` отправлена на GitHub; создание сервиса в Render Dashboard заблокировано отсутствием `RENDER_API_KEY`/CLI)*
- `HTTPS_ENDPOINT_BLOCKED` *(ожидает создания сервиса `tozon-marketing-webhook-sandbox` на Render)*
- `WEBHOOK_CHALLENGE_BLOCKED` *(проверено локально `200`/`403`; ожидает публичный URL Render)*
- `WEBHOOK_SIGNATURE_BLOCKED` *(проверено локально `401`/`403`/`200`; ожидает `META_LEAD_ADS_APP_SECRET` в Render)*
- `PRODUCTION_ISOLATION_VERIFIED`
- `META_CALLBACK_CONFIGURATION_READY`
- `PRODUCTION_BLOCKED`
