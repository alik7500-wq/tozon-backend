# R09.7 / R09.7.1 — Проверка допуска к выпуску CRM-sales (`Production Preflight`)

- **Дата проверки:** 2026-12-06
- **Кандидаты выпуска (`release/r09-crm-sales-candidate`):**
  - Backend: `4dfd3e3922244c36e10ba7e1675bfc5557d7746f`
  - Frontend: `5d5e7ac3175af6667b3633bc3a1f354711f381ad`
- **Проверенная пара отката:**
  - Backend: `80b1b0bc3f338a5025d02d9a00e32a02081cff84`
  - Frontend: `3e8050b5db776f03751585dbaf01a6deab94f178`
- **Итоговый статус допуска:** **`BLOCKED`** (остаётся `BLOCKED` до получения свежего production-дампа с проверкой восстановления и устранения подтверждённого `SECURITY_FAIL` по публичному доступу).

---

## 1. Разделение `PASS` / `SECURITY_FAIL` / `ACCESS_BLOCKED`

| # | Проверка | Классификация | Доказательство |
|---|---|---|---|
| 1a | `origin/main` backend и Render live SHA | **`PASS`** | `origin/main` = `80b1b0bc3f338a5025d02d9a00e32a02081cff84`; `GET https://tozon-backend.onrender.com/api/health` → `status: "ok"`, `commit_sha: "80b1b0bc3f338a5025d02d9a00e32a02081cff84"` (1:1 с парой отката) |
| 1b | `origin/main` frontend и Vercel live | **`ACCESS_BLOCKED`** (ответ `200` проверен) | `origin/main` = `3e8050b5db776f03751585dbaf01a6deab94f178`; `GET https://tozon-crm.vercel.app/` → `HTTP 200`, `bundle = index-D5d6jcdS.js`, `x-vercel-id = arn1::pj8pf-1796549261463-f769ebeb016e`. Точный git SHA в HTML/заголовках Vercel не публикуется, `vercel`/`gh` CLI и Vercel-токен локально отсутствуют |
| 2a | Применённые миграции и объекты `060–082` на production | **`ACCESS_BLOCKED`** (`anon`-срез проверен) | По `anon` PostgREST (`yeslzrrcwgcqfxhgbrqk`) таблицы `060–082` ещё не созданы (`PGRST205`). Прямая проверка `pg_catalog`/`supabase_migrations` после снимка `2026-12-03 19:18:34Z` невозможна локально: нет `$env:DATABASE_URL` и `service_role` |
| 2b | Публичный доступ `anon`/`authenticated` к `users`, `leads`, `deals`, `projects` | **`SECURITY_FAIL`** | **Подтверждено SQL-аудитом** ([TOZON_R09_4E_Production_Catalog_2026-12-04.json](file:///d:/tozon-crm/server/docs/crm-sales/TOZON_R09_4E_Production_Catalog_2026-12-04.json), `captured_at = 2026-12-03 19:18:34.921534+00`, PostgreSQL `17.6`): `deals`, `leads`, `projects`, `users` имеют `relrowsecurity = false`, `relforcerowsecurity = false` и ACL `anon=arwdDxtm/postgres, authenticated=arwdDxtm/postgres` (полные CRUD-права). **Подтверждено вживую `2026-12-06`** по `anon` PostgREST: `HTTP 206` (`projects=2`, `users=10`, `leads=100`, `deals=108`). При этом `tasks`, `sales_plans`, `user_notifications`, `lead_assignment_history`, `lead_distribution_settings` закрыты для `anon` (`401`, `42501`) |
| 2c | Настройки обработчиков и env-флаги Render | **`ACCESS_BLOCKED`** | Render `/api/health` подтверждает `leads_round_robin_enabled = false`, `webhook_secret_configured = true`; `crm_outbox_settings`/`call_ai_settings` на prod отсутствуют (`PGRST205`). Env-флаги Render (`OUTBOX_WORKER_ENABLED`, `LEAD_POOL_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED`, `INSTAGRAM_LIVE_*`) недоступны локально |
| 3 | Актуальный полный production-backup, SHA-256 и тест восстановления | **`ACCESS_BLOCKED`** | Последний полный дамп на диске — `D:\tozon-crm\backups\post_v3_20261113\full_production_backup_20261113.sql` от `2026-11-13` (устарел на 23 дня); `hot-exit-2026-12-05` не содержит SQL-дампа; `$env:DATABASE_URL` не задан (`HAS_DATABASE_URL_ENV=False`) |
| 4 | Список сотрудников и проектов для согласования допусков | **`PASS`** | Получен read-only список (`2` проекта, `10` активных сотрудников); права не назначались |
| 5 | Разделение логов и валидного JSON в `r09_6_1_rollback_result.json` | **`PASS`** | Исходный журнал сохранён в [r09_6_1_rollback_raw.log](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_raw.log); [r09_6_1_rollback_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_result.json) валиден (`JSON.parse` OK) |

---

## 2. Согласование с параллельной веткой безопасности `R10–R15`

Для устранения `SECURITY_FAIL` (`anon`/`authenticated` CRUD на `users`, `leads`, `deals`, `projects` и др.) в репозиториях уже ведётся параллельный трек безопасности **`R10–R15`**:
- Backend: `origin/fix/r10-supabase-access` (`825bbe4 Stage R11 default grants and project-scoped inventory`, `125109c`, `73558a3`) — содержит `ops/r10/restrict-sensitive-data.sql`, `ops/r11/restrict-remaining-tables.sql`, `ops/r11/stop-default-client-grants.sql`, `ops/r11/stop-managed-default-client-grants.sql`, fail-closed `src/db/connection.js` и `visual3d/projectScope.js`.
- Frontend: `origin/fix/r11-authorized-3d-refresh`.

**Решение по координации (без создания конкурирующего исправления в ветках CRM-sales):**
1. **Сначала (шаг 1):** снять свежий production `pg_dump` и проверить восстановление в изолированную БД (раздел 3).
2. **Далее (шаг 2 — трек `R10–R15`):** применить и принять изменения `R10–R15` (`fix/r10-supabase-access` + `fix/r11-authorized-3d-refresh`), закрыв `SECURITY_FAIL` на `users`, `leads`, `deals`, `projects` и default client grants и переведя backend-доступ на fail-closed `service_role`.
3. **Затем (шаг 3 — ре-интеграция CRM-sales):** обновить `release/r09-crm-sales-candidate` от нового `main` (учитывая изменения `src/db/connection.js` из `R10–R15`) и повторить staging smoke.
4. **После этого (шаг 4 — выпуск CRM-sales):** применить миграции `060–082`, выложить backend/frontend, назначить проектные права под `ADMIN`, оставить Instagram (`A02`) и Call AI (`A49`) выключенными.

---

## 3. Точный способ получения свежего production-дампа и проверки восстановления

1. **Создание дампа, манифеста и `SHA-256`:**
   - В защищённой PowerShell-сессии владельца задать `$env:DATABASE_URL` (без сохранения в файлы/git) и запустить [backup_production_pg.ps1](file:///d:/tozon-crm/server/scripts/backup_production_pg.ps1).
   - Скрипт проверяет `expectedRef = yeslzrrcwgcqfxhgbrqk`, снимает контрольные количества (`projects`, `deals`, `payments`, `buyer_portal_bindings`), создаёт `tozon_prod_full.dump` (`pg_dump --format=custom --compress=6 --no-owner --no-privileges`), `tozon_prod_full.sql` (`--format=plain`), проверяет оглавление `pg_restore --list` и сохраняет `sha256_manifest.json` в `D:\tozon-crm\backups\pre_buyer_cabinet_<timestamp>\` (вне git).
2. **Проверка целостности и восстановления в изолированной БД (`postgres:17.6-alpine`):**
   - Проверить контрольную сумму `Get-FileHash tozon_prod_full.dump -Algorithm SHA256` по `sha256_manifest.json`.
   - Поднять одноразовый контейнер `postgres:17.6-alpine`, создать изолированную БД `tozon_restore_verify`, выполнить `pg_restore -U postgres -d tozon_restore_verify --no-owner --no-privileges /backup/tozon_prod_full.dump`.
   - Сверить контрольные `COUNT(*)` (`projects`, `users`, `leads`, `deals`, `payments`, `tasks`, `buyer_portal_bindings`) с `sha256_manifest.json`, после чего удалить одноразовый контейнер и том.

---

## 4. Список сотрудников и проектов для согласования допусков (`ADMIN` назначает после миграций)

### Проекты (`public.projects`)
| ID | Название | Код |
|---:|---|---|
| `3` | `ЖК TOZON PLAZA` | `25601` |
| `4` | `ЖК ТОЗОН ПЛАЗА - 2` | `TOZON-PLAZA-2` |

### Сотрудники (`public.users`, `is_active = 1`)
| ID | ФИО / Имя | Роль | `is_sales_rep` | Рекомендация к согласованию |
|---:|---|---|---:|---|
| `1` | `Admin` | `ADMIN` | `false` | Системный администратор (`all_projects_access`) |
| `2` | `Руководитель Отдела Продаж` | `DIRECTOR` | `false` | Согласовать ЖК (`3`, `4` или «Все проекты») |
| `3` | `Менеджер по продажам (Дадочон)` | `SALES_MANAGER` | `true` | Назначить конкретные ЖК (`3` и/или `4`) |
| `4` | `Финансовый менеджер (Далер)` | `FINANCE_MANAGER` | `false` | Доступ к продажам по матрице ролей |
| `5` | `Махмуджонов Шерали Шухратович` | `ADMIN` | `false` | Администратор (`all_projects_access`) |
| `6` | `Усмонов Саидкодир` | `WAREHOUSE_MANAGER` | `false` | Складской учёт (без CRM-лидов) |
| `7` | `Холмирзоева Шоистахон` | `CASHIER` | `false` | Касса (без CRM-лидов) |
| `10` | `test` | `ADMIN` | `false` | Уточнить необходимость активности / деактивации |
| `11` | `Фирузи Хуршед` | `SALES_MANAGER` | `true` | Назначить конкретные ЖК (`3` и/или `4`) |
| `12` | `Юлдошев Мухаммад` | `SALES_MANAGER` | `true` | Назначить конкретные ЖК (`3` и/или `4`) |
