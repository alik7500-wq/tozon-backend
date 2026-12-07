# R09.9 — Репетиция переключения на защищённый кандидат (Cutover & Rollback Runbook)

## 1. Итоговый статус

- **Статус этапа:** **`READY_FOR_APPROVAL`** *(при условии выполнения обязательного предрелизного шага бэкапа)*
- **Резервное копирование production:** **`SKIPPED_BY_OWNER`** — **пропущена по решению владельца, не пройдена и не создаётся в рамках этой задачи**. Без свежего проверенного `pg_dump` + `pg_restore` фактический выкат в production запрещён.
- **Ограничения соблюдены:** `production`, `main`, пароли, права живой БД и деплой не изменялись.

### Зафиксированные SHA
| Компонент | Ветка | SHA | Назначение |
|---|---|---|---|
| **Backend (кандидат)** | `integration/r09-8-crm-sales-with-r10` | `470e1bddf74fd213b74b25f96b1bb311afeeb61b` | CRM-sales + `R10`/`R11-A`/`R11-C` (`service_role` fail-closed) |
| **Frontend (кандидат)** | `integration/r09-8-crm-sales-with-r10` | `51794c0706db0bf8d5c32f04e82cf90ec6960183` | CRM-sales + `fix/r11-authorized-3d-refresh` (авторизованный 3D без прямого `public.units`) |
| **Backend (откат)** | — | `80b1b0bc3f338a5025d02d9a00e32a02081cff84` | Проверенная пара отката (с `SUPABASE_SERVER_ACCESS=service_role` и изоляцией маршрутов `060–082` через nginx) |
| **Frontend (откат)** | — | `3e8050b5db776f03751585dbaf01a6deab94f178` | Проверенная пара отката (при оставленном `R11-C` 3D-обновление требует совместимого API; публичные права БД **не восстанавливаются**) |

---

## 2. Проверенный порядок переключения (воспроизведён на одноразовом staging)

Стенд: `tozon-r09-4a-staging` (`PostgreSQL 17.6` + `PostgREST v12.2.3` + `nginx:1.27-alpine`), восстановленный из `pre-060` снимка (`Pre-cutover anon HTTP status`: `users=200`, `leads=200`, `deals=200`, `projects=200`, `units=200`).

### Почему именно такой порядок (по зависимостям)
1. **Сначала `SUPABASE_SERVER_ACCESS=service_role` + отключение воркеров/отправок на backend:** до любого отзыва `anon`/`authenticated` backend обязан работать через `SUPABASE_SERVICE_ROLE_KEY` (`BYPASSRLS`, отлично от `SUPABASE_KEY`).
2. **Затем выкладка совместимых Backend (`470e1bdd`) и Frontend (`51794c07`):** старый frontend (`3e8050b5`) напрямую подписывался на `public.units` в 3D; новый frontend (`51794c07`) переведён на авторизованный `/api/`, поэтому выкладка совместимого frontend должна предшествовать `R11-C`.
3. **Затем `R11-A` (`ops/r11/stop-default-client-grants.sql`) ДО миграций `060–082`:** `R11-A` меняет `ALTER DEFAULT PRIVILEGES FOR ROLE postgres` для будущих таблиц, последовательностей и функций; применение до `060–082` гарантирует, что все новые объекты `060–082` создаются уже закрытыми для `PUBLIC`/`anon`/`authenticated`.
4. **Затем `R10` (`ops/r10/restrict-sensitive-data.sql`) и `R11-C` (`ops/r11/restrict-remaining-tables.sql`):** закрывают 12 чувствительных таблиц + 6 RPC (`R10`) и 15 оставшихся таблиц инвентаря/3D/медиа (`R11-C`). После коммита PostgREST возвращает `401` (`anon`) и `403` (`authenticated`), `200` (`service_role`).
5. **Затем миграции CRM-sales `060–082` (`23/23`) + `NOTIFY pgrst, 'reload schema'`:** все новые таблицы, последовательности и RPC (`fn_assign_lead_atomic`, `fn_transition_lead_stage_atomic`, `fn_claim_outbox_batch`, `fn_apply_outbox_rule_effects`, `fn_claim_call_ai_batch`, `fn_instagram_send_claim`, `fn_merge_lead_contacts_atomic`) наследуют закрытые права `R11-A`.

### Результаты воспроизведения на staging
- `migCount = 23` (`060–082`)
- `OPEN_TABLES_FOR_ANON_AUTH = 0`
- `OPEN_SEQUENCES_FOR_ANON_AUTH = 0`
- `OPEN_OR_UNGRANTED_060_082_RPCS = 0`
- PostgREST после `R10`/`R11-C`/`060–082`: `users`, `leads`, `deals`, `payments`, `projects`, `units`, `crm_outbox_settings`, `call_ai_settings`, `user_project_access` → `anon=401`, `authenticated=403`, `service_role=200`.

---

## 3. Браузерная проверка после закрытия `anon` и аудит сети

Выполнена в реальном Chromium (`Playwright`) против собранного frontend `51794c07` (`http://127.0.0.1:4173`) и backend `470e1bdd` (`http://127.0.0.1:4100`) при закрытом `anon` в PostgREST (`:55433`):

| Сценарий | Результат | Детали |
|---|---|---|
| Вход (`/login`) | **`PASS`** | Успешный вход `admin@tozon.test`, переход на `/` |
| Проекты (`/projects`) | **`PASS`** | Отображается `Somon Staging ЖК` |
| Шахматка и обновление статуса квартиры (`/projects/5`) | **`PASS`** | Видны квартиры `101` и `102`; смена статуса квартиры `101` через UI выполнена (`PATCH /api/inventory/units/*/status` → `200`), сохранение после перезагрузки подтверждено |
| 3D (`/projects/showroom`) | **`PASS`** | Страница и проект `Somon Staging ЖК` загружаются без прямых обращений к Supabase |
| Лиды и карточка лида (`/leads`) | **`PASS`** | `Тестов Исмоил` отображается, карточка открывается (`+992900001122`) |
| Сделки и договоры (`/deals`, `/contracts`) | **`PASS`** | Отображается `DOG-R09-9-001` |
| Финансовые чтения (`/payments`, `/finance/income`, `/finance/debtors`) | **`PASS`** | Все три экрана загружаются и читают данные без 4xx/5xx ошибок |

- **Сетевой аудит и консоль:**
  - `directSupabaseRequestCount = 0` (`0` прямых запросов frontend к `:55433`, `/rest/v1/`, `/realtime/`, `supabase.co`).
  - Всего запросов `/api/`: `84`; ошибок страниц (`pageErrorCount`): `0`; единственное `401` — штатная первичная проверка `/api/auth/me` до логина.

---

## 4. Подтверждение отключённых внешних отправок и обработчиков

- **Instagram Send:** `liveInstagramSendEnabled() === false`, вызов `executeIdempotentInstagramSend()` отклоняется до обращения к Meta с `503` (`INSTAGRAM_LIVE_SEND_DISABLED`).
- **Call AI:** `CALL_AI_WORKER_ENABLED=false` и `call_ai_settings.id=1.is_enabled=false` → `CallAiWorkerService.runOnce()` возвращает `skipped: true, reason: "CALL_AI_DISABLED_ENV_AND_DB", claimed: 0`.
- **Outbox-воркер:** `OUTBOX_WORKER_ENABLED=false` и `crm_outbox_settings.id=1.is_enabled=false` → `OutboxWorkerService.runOnce()` возвращает `skipped: true, reason: "OUTBOX_DISABLED_ENV_AND_DB", claimed: 0`.
- **Постоянные обработчики (`/api/health`):** `finance_bot.configured=false, running=false`, `buyer_portal.enabled=false, notifications_enabled=false`, `integrations.leads_round_robin_enabled=false`.

---

## 5. Итоговый порядок выпуска в production и отката

### 5.1. Условия STOP (остановка выпуска немедленно)
- Отсутствует свежий проверенный `pg_dump` + `pg_restore` (сейчас бэкап в статусе **`SKIPPED_BY_OWNER`**).
- `SUPABASE_SERVER_ACCESS !== 'service_role'` или `SUPABASE_SERVICE_ROLE_KEY === SUPABASE_KEY`.
- `OPEN_TABLES_FOR_ANON_AUTH > 0`, `OPEN_SEQUENCES_FOR_ANON_AUTH > 0`, `OPEN_OR_UNGRANTED_060_082_RPCS > 0` или `anon`/`authenticated` получают `200` от PostgREST.
- Любой из флагов `INSTAGRAM_LIVE_SEND_ENABLED`, `CALL_AI_WORKER_ENABLED`, `OUTBOX_WORKER_ENABLED`, `BUYER_NOTIFICATIONS_ENABLED` включён без отдельного разрешения.

### 5.2. Команды и последовательность выпуска
1. **Обязательный предшаг (не выполнен в R09.9 — `SKIPPED_BY_OWNER`):**
   - Выполнить `pg_dump` и проверить `pg_restore` на изолированном экземпляре; зафиксировать время, размер и SHA-256.
2. **Подготовка env на Render (Backend):**
   - Установить `SUPABASE_SERVER_ACCESS=service_role`, `SUPABASE_SERVICE_ROLE_KEY=<secret>` (отличается от `SUPABASE_KEY`), и kill-switches `=false` (`INSTAGRAM_LIVE_SEND_ENABLED=false`, `INSTAGRAM_OAUTH_ENABLED=false`, `CALL_AI_WORKER_ENABLED=false`, `OUTBOX_WORKER_ENABLED=false`, `BUYER_NOTIFICATIONS_ENABLED=false`).
3. **Выкладка совместимых сборок:**
   - Backend: SHA `470e1bddf74fd213b74b25f96b1bb311afeeb61b` (`integration/r09-8-crm-sales-with-r10`).
   - Frontend: SHA `51794c0706db0bf8d5c32f04e82cf90ec6960183` (`integration/r09-8-crm-sales-with-r10`).
   - Контроль: `GET /api/health` → `200`, `finance_bot.running=false`, `buyer_portal.enabled=false`.
4. **Применение SQL-ограничений и миграций (строго в этом порядке):**
   - Выполнить `ops/r11/stop-default-client-grants.sql` (`R11-A`).
   - Выполнить `ops/r10/restrict-sensitive-data.sql` (`R10`).
   - Выполнить `ops/r11/restrict-remaining-tables.sql` (`R11-C`).
   - Применить миграции `060_*.sql` … `082_*.sql` по порядку, затем `NOTIFY pgrst, 'reload schema';`.
5. **Контрольные проверки после переключения:**
   - PG ACL: `OPEN_TABLES_FOR_ANON_AUTH = 0`, `OPEN_SEQUENCES_FOR_ANON_AUTH = 0`, `OPEN_OR_UNGRANTED_060_082_RPCS = 0`.
   - PostgREST: `anon` → `401`, `authenticated` → `403`, `service_role` → `200`.
   - Smoke в браузере: вход, проекты, шахматка, лиды, договоры, финансы; `0` прямых запросов к Supabase.

### 5.3. Порядок отката (БЕЗ восстановления публичных прав)
- **При ошибке SQL до `COMMIT`:** транзакция откатывается автоматически; публичные права не трогаются.
- **При проблеме приложения после `COMMIT` SQL:**
  1. **ЗАПРЕЩЕНО** восстанавливать `GRANT` для `anon`/`authenticated` или выключать `RLS` как способ отката.
  2. Изолировать маршруты `060–082` на уровне `nginx` по `nginx-rollback-060-082.conf` (`R09_GAP07_ROLLBACK_RUNBOOK.md`) и при необходимости выключить воркеры (`is_enabled=false`, env `=false`).
  3. Откатить приложение на проверенную пару с сохранением `SUPABASE_SERVER_ACCESS=service_role`:
     - Backend: `80b1b0bc3f338a5025d02d9a00e32a02081cff84`
     - Frontend: `3e8050b5db776f03751585dbaf01a6deab94f178` *(учесть совместимость 3D при закрытом `R11-C`: при откате frontend до `3e8050b5` 3D-подписка на `public.units` останется недоступной без восстановления прав, что допустимо как деградация режима до фикса)*.
  4. При необходимости отката схемы `060–082` без потери данных: выполнить `src/db/migrations/app_rollback_060_082_preserve_data.sql` (не затрагивает `R10`/`R11-A`/`R11-C`).
  5. Полный `pg_restore` из резервной копии выполнять **только** при подтверждённом повреждении данных.
