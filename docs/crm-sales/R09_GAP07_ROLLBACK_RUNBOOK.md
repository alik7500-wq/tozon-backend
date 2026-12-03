# R09 / GAP-07 + R09.4C — Единый Runbook совместимого отката приложения (`060`–`082`)

## 1. Зафиксированные версии и миграции (`060`–`082`)
- **Базовая точка отката backend (`origin/main`):** `261018ef557e54fbcfd0b31475fcb538c164201f`
- **Совместимая точка отката frontend (`origin/main`):** `27371824b27b68f9b2ff5420fe3e7ea303982132`
- **Целевая ветка доработки (`feat/crm-sales-completion`):** актуальные миграции `060`–`082`
- **Политика схемы:** Все миграции `060`–`082` являются аддитивными. При откате кода расширенная схема БД **сохраняется** ([app_rollback_060_082_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_082_preserve_data.sql), шлюз [nginx-rollback-060-082.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-082.conf)), чтобы не уничтожать контакты и `MERGED`-алиасы, историю, проектные права, точные сроки задач, сделки/платежи, настройки автоматизации, outbox, `crm_instagram_send_operations` (`UNKNOWN`/`CONFIRMED`) и результаты ИИ (`confirmed_task_id`). Отчёт о проверке: [R09_4C_ROLLBACK_ACCEPTANCE_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_4C_ROLLBACK_ACCEPTANCE_REPORT.md).

---

## 2. Матрица совместимости «Точка отката `261018ef` / `27371824` ↔ Схема `060–074`»

| Область | Поведение кода `261018ef` на схеме `060–074` | Оценка | Обязательная мера при откате |
|---|---|---|---|
| **Чтение и запись лидов** | Работает через PostgREST; новые поля (`stage`, `version`, `contact_id`) nullable/default | **Совместимо с ограничениями** | Ограничение: `261018ef` не проверяет `version` (CAS) и не пишет `lead_stage_history` |
| **Назначение менеджера** | `261018ef` пишет `leads.responsible_user_id` напрямую и использует старый `roundRobin.service.js`, **обходя `user_project_access` (`066`/`074`) и `fn_assign_lead_atomic`** | **Частично совместимо** | Скрипт отката выключает `lead_distribution_settings.enabled = FALSE` и `pool_worker_enabled = FALSE` |
| **Задачи (`tasks`)** | Создаёт/читает `due_date`; игнорирует `due_at` и `due_date_only` | **Совместимо с ограничениями** | Запретить/избегать редактирования срока существующих точных задач (`due_date_only = FALSE`) в период отката |
| **Критерий покупателя (`SIGNED`)** | `deals.repository.js` использует `SIGNED`, но `leads.repository.js` считает `leads.status = 'WON'` закрытым лидом | **Совместимо после выравнивания** | `app_rollback_060_074_preserve_data.sql` переводит legacy `WON` без `SIGNED`-сделки в `NEGOTIATION` |
| **Отправка Instagram** | `261018ef` (`POST /api/integrations/instagram/send/:account/:contact`) **игнорирует `crm_instagram_send_operations`** и шлёт напрямую в Graph API | **НЕСОВМЕСТИМО (риск дубля `UNKNOWN`/`CONFIRMED`)** | **Явная блокировка** маршрута `POST /api/integrations/instagram/send*` (`403`/`503`) на reverse-proxy/gateway на весь период отката |

---

## 3. Порядок отката приложения (Runbook)

1. **Подтверждённая остановка фоновых обработчиков и автоматизаций (ДО сброса lease):**
   - Выставить `OUTBOX_WORKER_ENABLED=false`, `LEAD_POOL_WORKER_ENABLED=false`, `CALL_AI_ANALYSIS_ENABLED=false`.
   - Остановить процессы/контейнеры `run-outbox-worker.js` и `run-lead-pool-worker.js` и **подтвердить завершение PID/контейнеров** (`ps` / `pm2` / `docker ps`).
   - *Правило:* истечение `lease_expires_at` само по себе не останавливает уже выполняющийся процесс. Не переходить к шагу 2 до фактической остановки воркеров!
2. **Явная блокировка несовместимых операций на шлюзе:**
   - Заблокировать `POST /api/integrations/instagram/send*` (`403` или `503`) на reverse-proxy / API gateway, чтобы старый код `261018ef` не смог повторно отправить `UNKNOWN`/`CONFIRMED` сообщения из `crm_instagram_send_operations`.
3. **Процедура совместимости БД:**
   - Выполнить идемпотентный скрипт:
     `psql "$DATABASE_URL" -f server/src/db/migrations/app_rollback_060_074_preserve_data.sql`
   - Скрипт отключает `crm_outbox_settings.is_enabled=FALSE`, `lead_distribution_settings.enabled=FALSE`, `lead_distribution_settings.pool_worker_enabled=FALSE`, `crm_automation_rules.is_enabled=FALSE`, переводит `PROCESSING`-lease в `FAILED` без потери `idempotency_key`, выравнивает `leads.status` от `SIGNED`-сделок и подтверждает `RLS`/`REVOKE ALL`.
4. **Переключение приложения на совместимую точку отката:**
   - Развернуть backend `261018ef557e54fbcfd0b31475fcb538c164201f` и frontend `27371824b27b68f9b2ff5420fe3e7ea303982132`.
5. **Проверка после отката (без секретов):**
   - Проверить `/health`, чтение лидов, сделок, финансов, клиентов (`SIGNED`), блокировку `POST /api/integrations/instagram/send*`, сохранность `crm_instagram_send_operations` (`UNKNOWN`/`CONFIRMED`) и отсутствие `PROCESSING` lease.
6. **Повторное обновление (`re-upgrade`) на `feat/crm-sales-completion`:**
   - Развернуть `feat/crm-sales-completion` (backend + соответствующий frontend).
   - Запускать миграции **только через штатный трекер применённых миграций** (`migrations` / `schema_migrations`), не переисполняя вслепую уже применённые файлы `060`–`074`.
   - **Условия безопасного возобновления обработчиков и Instagram:**
     1. Проверена диагностика (`GET /api/outbox/diagnostics`, `GET /api/leads/distribution/pool-diagnostics`).
     2. Проверены `cutoff_at` и `QUARANTINED` события.
     3. Проведена сверка `UNKNOWN`-отправок в `crm_instagram_send_operations` по `external_message_id`; только после этого снимается блокировка `POST /api/integrations/instagram/send*`.
     4. Включены `OUTBOX_WORKER_ENABLED=true` / `crm_outbox_settings.is_enabled=true` (и при необходимости `lead_distribution_settings.enabled` / `pool_worker_enabled`).

---

## 4. Технические ограничения и статус проверок (разделение доказательств)

> [!WARNING]
> **Прямой доступ к backend `261018ef`:** непатченный коммит `261018ef557e54fbcfd0b31475fcb538c164201f` не содержит `rollbackWriteGuard.js`. При прямом доступе к backend в обход шлюза ([nginx-rollback-060-074.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-rollback-060-074.conf)) **точка отката `261018ef` НЕ ГОТОВА** для: отправки Instagram, ручного/автоматического изменения ответственного, изменения этапа в обход CAS/истории и изменения срока существующих точных задач (`due_at` + `due_date_only=false`). Защита обеспечивается **либо** закрытием прямого доступа к backend + Nginx-конфигом шлюза, **либо** запуском сборки с `rollbackWriteGuard.js` (`APP_ROLLBACK_COMPAT_MODE=true`).

| Категория проверки | Источник | Статус | Примечание |
|---|---|---|---|
| **Сохранность данных (`060`–`074`)** | `077_gap07_compatible_rollback.test.js` | `PASS` (PGlite) | Идемпотентный откат, `SIGNED` vs legacy `WON`, сохранение задач, истории, outbox, `crm_instagram_send_operations` |
| **Симуляция старого поведения на `060–074`** | `077_gap07_compatible_rollback.test.js` | `PASS` (PGlite) | Симуляция SQL/RPC-операций (не является запуском реального процесса `261018ef`) |
| **Шлюз / адаптер запрета несовместимых записей** | `rollbackWriteGuard.test.js`, `nginx-rollback-060-074.conf` | `PASS` (Vitest + Supertest) | Блокирует `503` Instagram send, assign/distribution, stage/status bypass, точные `due_at` задачи; чтения работают |
| **Запуск реального старого приложения (`261018ef` + `27371824`)** | — | `NOT_RUN` | Реальный процесс `261018ef` + `27371824` в связке со шлюзом в этой среде не поднимался |
| **Live PostgreSQL + PostgREST RPC** | `verify-gap07-rollback-pg.mjs` | `NOT_RUN` | Нет `TEST_DATABASE_URL`, `POSTGREST_URL`, `POSTGREST_ANON_KEY`, `POSTGREST_AUTH_TOKEN`, `POSTGREST_SERVICE_ROLE_KEY` |
