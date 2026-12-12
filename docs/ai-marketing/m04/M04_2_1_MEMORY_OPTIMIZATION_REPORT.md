# M04.2.1 — Sandbox Webhook Memory Optimization Report

- **Дата:** 2026-12-13 (Asia/Dushanbe)
- **Рабочая среда:** `D:\tozon-crm-marketing\server`, ветка `feat/ai-marketing`
- **Исходный SHA (с OOM на Render):** `597e9a60fb4c0fc1e424321275a14b6d42942ecb`
- **Флаг AI:** `MARKETING_AI_LIVE_ENABLED=false` (без изменений; Production, `main`, действующая БД, Instagram Direct и POPUTKI.ONLINE не затрагивались).

---

## 1. Причина OOM (>512 MiB) на Render Free

При первом деплое `webhookSandboxServer.js` статически импортировал `@electric-sql/pglite` (WebAssembly PostgreSQL) и инициализировал его вместе с 4 DDL-миграциями **до** вызова `app.listen()`.
- Замер до оптимизации показал **`382.76 MiB` RSS** на Windows (из них **`240.80 MiB` external WASM + `88.31 MiB` ArrayBuffers** при всего `22.02 MiB` JS heap), что в Linux-контейнере Render Free (`512 MiB` hard cgroup limit) приводило к немедленному **Out of Memory** ещё до открытия порта (`No open ports detected`).

---

## 2. Применённая оптимизация

1. Создан облегчённый репозиторий [inMemoryLeadQueue.repository.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/inMemoryLeadQueue.repository.js) (0 WASM-зависимостей, ограниченный размер очереди `maxQueueEntries=5000`), реализующий 100% того же контракта (`resolveActiveBinding`, `enqueueEvent` с дедупликацией по `leadgen_id`, `claimNextJob`, `recoverStuckJobs`, `markCompleted`/`markRetryOrDeadLetter` с fencing token, `replayEvent`, `recordTouchpoint`, `listQueue`).
2. Оптимизирован [webhookSandboxServer.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/webhookSandboxServer.js):
   - Полностью удалён статический импорт `@electric-sql/pglite` из тестового Webhook-сервера (PGlite остаётся только в DB-тестах миграций `085`–`088`).
   - Явная привязка к `0.0.0.0` и `process.env.PORT` (`app.listen(port, '0.0.0.0')`).
   - В `GET /health` честно указывается `dbMode: "EPHEMERAL_IN_MEMORY_SANDBOX"` и `ephemeralStorage: true` — временное хранилище **не выдаётся** за постоянное (состояние очереди и дедупликации сбрасывается при перезапуске / spin-down Render Free).
3. Сохранена вся функциональность и безопасность: `GET /health`, `GET` Meta Webhook Challenge (`timingSafeEqual`), `POST` `X-Hub-Signature-256` по сырым байтам `express.raw`, приём `leadgen`, дедупликация, очередь, DLQ, карантин неизвестных страниц и RBAC (`403` без прав).

---

## 3. Замер потребления памяти (ДО и ПОСЛЕ)

| Метрика | ДО (`PGlite` WASM) | ПОСЛЕ (`InMemoryLeadQueueRepository`, `--max-old-space-size=256`) | Изменение |
|---|---:|---:|---:|
| **RSS после старта** | `382.76 MiB` *(OOM `>512 MiB` в Linux Render)* | **`71.21 MiB`** | **`-81.4%`** (в `5.4×` ниже) |
| **JS Heap Used** | `22.02 MiB` | **`12.64 MiB`** | `-42.6%` |
| **External Memory** | `240.80 MiB` | **`4.05 MiB`** | **`-98.3%`** |
| **ArrayBuffers** | `88.31 MiB` | **`0.19 MiB`** | **`-99.8%`** |
| **Время инициализации** | `2 908 мс` | **`196 мс`** | в `14.8×` быстрее |
| **Целевой порог `<= 350 MiB`** | Не пройден | **Пройден (`71.21 MiB`)** | Запас `440 MiB` до лимита Render Free (`512 MiB`) |
| **Bind `0.0.0.0:$PORT`** | Неявный | **Подтверждён (`0.0.0.0`)** | `GET /health` → `200 OK` |

---

## 4. Результаты регрессионного тестирования

- **Backend Marketing + Sandbox DB Guard:** **`19/19` файлов, `124/124` тестов PASS** (`m04_1_webhookHttpIntegration.test.js` `2/2` за `166 мс`, `m04_1_leadFoundation.test.js` 26 проверок, `m04_2a_liveAdapterAndRecovery.test.js` 27 проверок, `m03_4_sandboxDbGuard.test.js` `4/4`, `0` обращений к Production БД).

---

## 5. Инструкция для повторного деплоя существующего сервиса на Render (`\$0/мес`)

1. Откройте существующий сервис **`tozon-marketing-webhook-sandbox`** в Render Dashboard (`https://dashboard.render.com/`).
2. Убедитесь, что **Branch** = `feat/ai-marketing`, **Instance Type** = `Free`, **Auto-Deploy** = `Off`, **Start Command** = `node src/modules/marketing/leadAds/webhookSandboxServer.js`, **Health Check Path** = `/health`.
3. Нажмите **Manual Deploy → Deploy latest commit** (подтянет новый коммит из `origin/feat/ai-marketing`).
4. В логах запуска убедитесь в появлении строки:
   `[tozon-marketing-webhook-sandbox] listening on http://0.0.0.0:<PORT> (ephemeral in-memory sandbox, RSS=~70 MiB)`
5. Откройте `https://<ваш-сервис>.onrender.com/health` и убедитесь в ответе `200 OK` (`dbMode: "EPHEMERAL_IN_MEMORY_SANDBOX"`).

---

## 6. Итоговые статусы

- `MEMORY_OPTIMIZATION_READY`
- `RENDER_FREE_TIER_COMPATIBLE`
- `WEBHOOK_SECURITY_VERIFIED`
- `SANDBOX_REDEPLOY_READY`
- `PRODUCTION_BLOCKED`
