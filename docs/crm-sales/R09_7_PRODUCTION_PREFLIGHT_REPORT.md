# R09.7 — Проверка допуска к выпуску CRM-sales (`Production Preflight`)

- **Дата проверки:** 2026-12-06
- **Кандидаты выпуска (`release/r09-crm-sales-candidate`):**
  - Backend: `4dfd3e3922244c36e10ba7e1675bfc5557d7746f`
  - Frontend: `5d5e7ac3175af6667b3633bc3a1f354711f381ad`
- **Проверенная пара отката:**
  - Backend: `80b1b0bc3f338a5025d02d9a00e32a02081cff84`
  - Frontend: `3e8050b5db776f03751585dbaf01a6deab94f178`
- **Итоговый статус допуска:** **`BLOCKED`** (перечисленные ниже блокеры должны быть закрыты владельцем до запуска миграций и выкладки).

---

## 1. Сводная матрица проверок `R09.7`

| # | Проверка | Статус | Доказательство / Причина |
|---|---|---|---|
| 1a | `origin/main` backend и Render live SHA | **`PASS`** | `origin/main` = `80b1b0bc3f338a5025d02d9a00e32a02081cff84`; `GET https://tozon-backend.onrender.com/api/health` → `status: "ok"`, `commit_sha: "80b1b0bc3f338a5025d02d9a00e32a02081cff84"` (1:1 с парой отката) |
| 1b | `origin/main` frontend и Vercel live SHA | **`BLOCKED`** (частично `PASS`) | `origin/main` = `3e8050b5db776f03751585dbaf01a6deab94f178`; `GET https://tozon-crm.vercel.app/` → `HTTP 200`, `bundle = index-D5d6jcdS.js`, `x-vercel-id = arn1::pj8pf-1796549261463-f769ebeb016e`. Точный git SHA в HTML/заголовках Vercel не публикуется, `vercel`/`gh` CLI отсутствуют |
| 2a | Применённые миграции и объекты `060–082` на production | **`BLOCKED`** (частично проверено `anon`) | Через PostgREST (`yeslzrrcwgcqfxhgbrqk`, `anon`) подтверждено, что таблицы `060–082` (`user_project_access`, `crm_outbox_settings`, `crm_event_outbox`, `crm_instagram_send_operations`, `contact_merge_audit`, `crm_automation_rules`, `crm_automation_executions`, `call_ai_analyses`, `call_ai_settings`) ещё не созданы (`PGRST205`). Прямая проверка `pg_catalog`/`supabase_migrations` после `2026-12-05` невозможна: локально отсутствуют `DATABASE_URL` и `service_role` |
| 2b | Актуальные `RLS`/`GRANT` и доступ `anon` на production | **`PASS`** (для `060–082` отсутствует; зафиксирован pre-060 риск) | `lead_distribution_settings`, `tasks`, `sales_plans`, `user_notifications`, `lead_assignment_history` отклоняют `anon` (`401`, `42501`). Pre-060 таблицы `projects` (`2`), `users` (`10`), `leads` (`100`), `deals` (`108`) доступны `anon` (`206`), объёмы 1:1 совпадают со срезом `2026-12-03` |
| 2c | Настройки обработчиков и внешних каналов | **`BLOCKED`** | Render `/api/health`: `leads_round_robin_enabled = false`, `webhook_secret_configured = true`. Настройки `crm_outbox_settings`/`call_ai_settings` отсутствуют на prod (`PGRST205`). Env-переменные Render (`OUTBOX_WORKER_ENABLED`, `LEAD_POOL_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED`, `INSTAGRAM_LIVE_*`) недоступны локально для чтения |
| 3 | Актуальный полный production-backup, SHA-256 и тест восстановления | **`BLOCKED`** | Последний полный дамп на диске — `D:\tozon-crm\backups\post_v3_20261113\full_production_backup_20261113.sql` от `2026-11-13` (устарел на 23 дня); `hot-exit-2026-12-05` не содержит SQL-дампа; `$env:DATABASE_URL` не задан (`HAS_DATABASE_URL_ENV=False`) |
| 4 | Список сотрудников и проектов для согласования допусков | **`PASS`** | Получен read-only список (`2` проекта, `10` активных сотрудников); права не назначались |
| 5 | Разделение логов и валидного JSON в `r09_6_1_rollback_result.json` | **`PASS`** | Исходный журнал сохранён в [r09_6_1_rollback_raw.log](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_raw.log); [r09_6_1_rollback_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_6_1_rollback_result.json) очищен до валидного UTF-8 JSON (`JSON.parse` OK) |

---

## 2. Список сотрудников и проектов для согласования допусков (`ADMIN` назначает после миграций)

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

---

## 3. Точные причины статуса `BLOCKED` (что нужно закрыть до допуска)

1. **Нет свежего полного production `pg_dump` и доказательства восстановления:** выполнить [backup_production_pg.ps1](file:///d:/tozon-crm/server/scripts/backup_production_pg.ps1) с действующим `$env:DATABASE_URL`, зафиксировать дату, `SHA-256` и успешное восстановление в изолированную БД.
2. **Нет прямого read-only доступа к `pg_catalog`/`supabase_migrations`, env-флагам Render и git SHA Vercel:** проверить в Supabase SQL Editor (read-only), что после `2026-12-05` не было несовместимых DDL; проверить в Vercel, что прод соответствует `3e8050b5`; проверить в Render Dashboard, что `OUTBOX_WORKER_ENABLED`, `LEAD_POOL_WORKER_ENABLED`, `CALL_AI_ANALYSIS_ENABLED`, `INSTAGRAM_LIVE_SEND_ENABLED`, `INSTAGRAM_LIVE_INBOX_ENABLED`, `INSTAGRAM_OAUTH_ENABLED`, `INSTAGRAM_WEBHOOK_INGEST_ENABLED` выставлены в `false` (или отсутствуют).
3. **Живые каналы `A02` (Instagram) и `A49` (Call AI RU/TJ):** остаются `BLOCKED` и не должны включаться при этом релизе.
