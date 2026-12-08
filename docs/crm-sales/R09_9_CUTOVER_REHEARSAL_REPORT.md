# R09.9 — Репетиция переключения на защищённый кандидат (Cutover & Rollback Runbook, актуализация R09.9.1)

## 1. Итоговый статус

- **Статус этапа:** **`READY_FOR_APPROVAL`**
- **Резервное копирование production:** **`SKIPPED_BY_OWNER`** — **пропущена по решению владельца, не пройдена и не создаётся в рамках задач `R09.8`–`R09.9.1`**.
  - **Ограничение:** при повреждении данных во время выката точка восстановления `pg_dump` отсутствует; откат приложения выполняется через совместимый rollback-кандидат без восстановления публичных прав БД. В соответствии с решением владельца отсутствие бэкапа не выставляется как `STOP`-блокер для переключения.
- **Ограничения соблюдены:** `production`, `main`, пароли, права живой БД и деплой не изменялись.

### Зафиксированные SHA
| Компонент | Ветка | SHA | Назначение |
|---|---|---|---|
| **Backend (кандидат)** | `integration/r09-8-crm-sales-with-r10` | `470e1bddf74fd213b74b25f96b1bb311afeeb61b` | CRM-sales + `R10`/`R11-A`/`R11-C` (`service_role` fail-closed) |
| **Frontend (кандидат)** | `integration/r09-8-crm-sales-with-r10` | `51794c0706db0bf8d5c32f04e82cf90ec6960183` | CRM-sales + `fix/r11-authorized-3d-refresh` (авторизованный 3D без прямого `public.units`) |
| **Backend (rollback-кандидат)** | `rollback/r09-9-1-80b1b0bc-service-role` | `53bd062274e239f7a9495da41a79a4f54458c033` | База `80b1b0bc3f338a5025d02d9a00e32a02081cff84` + минимальный fail-closed фикс `SUPABASE_SERVER_ACCESS=service_role` (`73558a3`, `125109c`) за обязательным `nginx` |
| **Frontend (откат)** | — | `3e8050b5db776f03751585dbaf01a6deab94f178` | Проверенная пара отката (при оставленном `R11-C` 3D-подписка на `public.units` не работает без восстановления прав — приемлемая деградация до фикса; публичные права **не восстанавливаются**) |

---

## 2. Проверенный порядок переключения (воспроизведён на одноразовом staging)

Стенд: `tozon-r09-4a-staging` (`PostgreSQL 17.6` + `PostgREST v12.2.3` + `nginx:1.27-alpine`), восстановленный из `pre-060` снимка (`Pre-cutover anon HTTP status`: `users=200`, `leads=200`, `deals=200`, `projects=200`, `units=200`).

1. **Открыть окно обслуживания:** закрыть внешний пользовательский трафик на шлюзе (`503 Maintenance`) до начала несовместимого переключения.
2. **Настроить `SUPABASE_SERVER_ACCESS=service_role` + `SUPABASE_SERVICE_ROLE_KEY`** (отдельный секретный ключ, не подменяющий публичный `SUPABASE_KEY`) и отключить воркеры/отправки (`INSTAGRAM_LIVE_SEND_ENABLED=false`, `INSTAGRAM_OAUTH_ENABLED=false`, `CALL_AI_WORKER_ENABLED=false`, `OUTBOX_WORKER_ENABLED=false`, `BUYER_NOTIFICATIONS_ENABLED=false`).
3. **Выложить совместимые сборки:** Backend `470e1bddf74fd213b74b25f96b1bb311afeeb61b` и Frontend `51794c0706db0bf8d5c32f04e82cf90ec6960183` (совместимый frontend выкладывается до `R11-C`).
4. **Применить `R11-A` (`ops/r11/stop-default-client-grants.sql`) ДО миграций `060–082`:** гарантирует, что все новые таблицы, последовательности и RPC из `060–082` создаются без прав для `PUBLIC`/`anon`/`authenticated`.
5. **Применить `R10` (`ops/r10/restrict-sensitive-data.sql`) и `R11-C` (`ops/r11/restrict-remaining-tables.sql`):** закрывают 12 чувствительных таблиц + 6 RPC и 15 оставшихся таблиц инвентаря/3D/медиа.
6. **Применить миграции CRM-sales `060–082` (`23/23`)** и выполнить `NOTIFY pgrst, 'reload schema';`.
7. **Назначить проектные права** (`user_project_access` / `all_projects_access`) пользователям CRM.
8. **Провести обязательный smoke** (аудит ACL, отказ PostgREST `401`/`403`, вход, проекты, шахматка/обновление статуса, лиды, сделки, финансы). **`GET /api/health` не является достаточным основанием для открытия трафика.**
9. **Закрыть окно обслуживания** (открыть пользовательский трафик) только после успешного завершения пп. 6–8.

### Результаты воспроизведения на staging
- `migCount = 23` (`060–082`)
- `OPEN_TABLES_FOR_ANON_AUTH = 0`, `OPEN_SEQUENCES_FOR_ANON_AUTH = 0`, `OPEN_OR_UNGRANTED_060_082_RPCS = 0`
- PostgREST: `users`, `leads`, `deals`, `payments`, `projects`, `units`, `crm_outbox_settings`, `call_ai_settings`, `user_project_access` → `anon=401`, `authenticated=403`, `service_role=200`.

---

## 3. Браузерная проверка кандидата после закрытия `anon` (R09.9)

Выполнена в реальном Chromium (`Playwright`) против `51794c07` (`http://127.0.0.1:4173`) и `470e1bdd` (`http://127.0.0.1:4100`) при закрытом `anon` (`:55433`):
- Вход (`/login`), Проекты (`/projects`), Шахматка и смена статуса квартиры `101` (`/projects/5`, `PATCH /api/inventory/units/*/status` → `200` + сохранение после reload), 3D (`/projects/showroom`), Лиды и карточка (`/leads`), Сделки и договоры (`/deals`, `/contracts`), Финансы (`/payments`, `/finance/income`, `/finance/debtors`) — все **`PASS`**.
- `directSupabaseRequestCount = 0` из `84` запросов `/api/`; `pageErrorCount = 0`.
- Отключены до внешнего вызова: `INSTAGRAM_LIVE_SEND_DISABLED` (`503`), `CALL_AI_DISABLED_ENV_AND_DB`, `OUTBOX_DISABLED_ENV_AND_DB`, `finance_bot.running=false`, `buyer_portal.enabled=false`, `leads_round_robin_enabled=false`.

---

## 4. Проверка rollback-кандидата `53bd0622` за `nginx` при активных `R10`/`R11` и `060–082` (R09.9.1)

- **Fail-closed подключение `service_role` (`src/db/connection.js`):**
  - `missingServiceKey` (`SUPABASE_SERVICE_ROLE_KEY=''`) → exit `1` (`SUPABASE_SERVICE_ROLE_KEY_REQUIRED`)
  - `sameAsAnonKey` (`SUPABASE_SERVICE_ROLE_KEY === SUPABASE_KEY`) → exit `1` (`SUPABASE_SERVICE_ROLE_KEY_REQUIRED`)
  - `distinctKeys` → exit `0` (`OK`)
- **Проверка через `nginx` (`nginx-rollback-060-082.conf`, порт `4102` → backend `4101`):**
  - `POST /api/auth/login` → `200`
  - `GET /api/projects` → `200` (`Somon Staging ЖК`)
  - `GET /api/leads` → `200` (`Тестов Исмоил`)
  - `GET /api/deals` → `200` (`DOG-R09-9-001`)
  - `GET /api/finance/income`, `GET /api/finance/cashflow`, `GET /api/finance/plan-fact` → `200`
- **Запрет несовместимых записей через `nginx`:**
  - `POST /api/leads` → `503` (`ROLLBACK_COMPAT_LEADS_WRITE_BLOCKED`)
  - `PATCH /api/leads/1/status` → `503` (`ROLLBACK_COMPAT_STAGE_BLOCKED`)
  - `PATCH /api/leads/1/assign` → `503` (`ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED`)
  - `POST /api/leads/1/notes` → `503` (`ROLLBACK_COMPAT_LEADS_WRITE_BLOCKED`)
  - `POST /api/tasks` → `503` (`ROLLBACK_COMPAT_TASKS_BLOCKED`)
  - `POST /api/contacts` → `503` (`ROLLBACK_COMPAT_CONTACTS_BLOCKED`)
  - `POST /api/calls/ai-analyses/1` → `503` (`ROLLBACK_COMPAT_CALL_AI_BLOCKED`)
  - `POST /api/integrations/instagram/send/1/2` → `503` (`ROLLBACK_COMPAT_READ_ONLY_INSTAGRAM`)
- **Изоляция прямого обхода шлюза:** `53bd0622` использует `app.listen(PORT)` без `rollbackWriteGuard`, поэтому прямой внешний доступ к порту backend (`4101`) должен быть заблокирован на уровне сети/firewall/Render private network (весь клиентский трафик проходит только через `nginx`).
- **Права БД не ослаблены:** на PostgREST `users`, `leads`, `deals`, `payments`, `projects`, `units` по-прежнему возвращают `anon=401`, `authenticated=403`.

---

## 5. Итоговые условия STOP и порядок отката

### Условия STOP (остановка выпуска немедленно)
- `SUPABASE_SERVER_ACCESS !== 'service_role'` или `SUPABASE_SERVICE_ROLE_KEY === SUPABASE_KEY`.
- `OPEN_TABLES_FOR_ANON_AUTH > 0`, `OPEN_SEQUENCES_FOR_ANON_AUTH > 0`, `OPEN_OR_UNGRANTED_060_082_RPCS > 0` или `anon`/`authenticated` получают `200` от PostgREST.
- Не пройдены проектные права или сквозной smoke (одного `/api/health` недостаточно — пользовательский трафик не открывать).
- Любой из флагов `INSTAGRAM_LIVE_SEND_ENABLED`, `CALL_AI_WORKER_ENABLED`, `OUTBOX_WORKER_ENABLED`, `BUYER_NOTIFICATIONS_ENABLED` включён без отдельного разрешения.

### Порядок отката (БЕЗ восстановления публичных прав)
1. **Не открывать / повторно закрыть пользовательский трафик** на время переключения отката.
2. **ЗАПРЕЩЕНО** восстанавливать `GRANT` для `anon`/`authenticated` или выключать `RLS`.
3. Включить `nginx-rollback-060-082.conf` на шлюзе и гарантировать сетевой запрет прямого обхода шлюза к backend.
4. Выложить rollback-кандидат backend **`53bd062274e239f7a9495da41a79a4f54458c033`** (`rollback/r09-9-1-80b1b0bc-service-role`) с `SUPABASE_SERVER_ACCESS=service_role` (и отдельным `SUPABASE_SERVICE_ROLE_KEY` != `SUPABASE_KEY`).
5. При необходимости откатить frontend на **`3e8050b5db776f03751585dbaf01a6deab94f178`** и при необходимости откатить схему `060–082` выполнить `src/db/migrations/app_rollback_060_082_preserve_data.sql` (не затрагивает `R10`/`R11-A`/`R11-C`).
6. Провести контрольный smoke через `nginx` (авторизация, проекты, лиды, сделки, финансы = `200`, несовместимые записи = `503`, PostgREST `anon=401`/`auth=403`) и только затем открыть трафик.
