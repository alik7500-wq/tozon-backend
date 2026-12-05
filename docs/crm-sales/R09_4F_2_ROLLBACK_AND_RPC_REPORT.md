# R09.4F.2 — Достоверная проверка RPC и повторная приёмка отката на едином staging PostgreSQL 17.6

- **Дата:** 2026-12-05
- **Ветка backend:** `feat/crm-sales-completion` (база: `9412add58f0503295f780994a3252ef20b7d2b29`)
- **Старый backend для отката:** `261018ef` (временный worktree `D:\_r09_4c_old_server`, удалён после проверки)
- **Стенд:** изолированный `PostgreSQL 17.6-alpine` (`127.0.0.1:55432`) + `PostgREST v12.2.3` + `nginx:1.27-alpine` (`127.0.0.1:55433`), инициализированный через [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs) (`121` production-функция, `40` триггеров, `23/23` миграций `060–082`, `tozon_internal.customer_pko_counter`)
- **Ограничения соблюдены:** `main`, `production` и внешние отправки не затрагивались; длительная нагрузка не запускалась; привилегии `anon`/`authenticated` не расширялись.

---

## 1. PASS — Достоверная проверка RPC ([verify-r09-4f1-contract-run.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4f1-contract-run.mjs))

`runId`: `6750915b`. Все 4 RPC проверены на реальных сигнатурах с валидным синтетическим payload по единому маршруту (`/rest/v1/rpc/...`) для `service_role`, `anon` и `authenticated`, а также напрямую в PostgreSQL через `has_function_privilege(...)` и `SET LOCAL ROLE` в откатываемой транзакции:

| RPC | Сигнатура | `service_role` (PostgREST) | `anon` (PostgREST) | `authenticated` (PostgREST) | `has_function_privilege` (`public` / `anon` / `authenticated`) | `SET LOCAL ROLE anon` / `authenticated` (PG) |
|---|---|---|---|---|---|---|
| `fn_outbox_diagnostics` | `public.fn_outbox_diagnostics()` | `200` (`ok: true`) | `401` (`42501`) | `403` (`42501`) | `false` / `false` / `false` | `42501` / `42501` |
| `fn_assign_lead_atomic` | `public.fn_assign_lead_atomic(bigint, bigint, bigint, text, integer, boolean, integer)` | `200` (`ok: true`) | `401` (`42501`) | `403` (`42501`) | `false` / `false` / `false` | `42501` / `42501` |
| `fn_update_lead_stage_atomic` | `public.fn_update_lead_stage_atomic(bigint, character varying, character varying, text, bigint, integer, character varying, timestamp with time zone, bigint, timestamp with time zone, text)` | `200` (`ok: true`) | `401` (`42501`) | `403` (`42501`) | `false` / `false` / `false` | `42501` / `42501` |
| `fn_claim_outbox_batch` | `public.fn_claim_outbox_batch(text, integer, integer, boolean)` | `200` (`ok: true`) | `401` (`42501`) | `403` (`42501`) | `false` / `false` / `false` | `42501` / `42501` |

Дополнительно:
- Таблицы `crm_event_outbox`, `user_project_access`, `tasks` через PostgREST: `anon` → `401` (`42501`), `authenticated` → `403` (`42501`).
- Контрактный прогон: сидинг `2x` (`projects=4`, `users=20`, `sales_plans=6`, `leads=250`, `tasks=250`, `deals=216`, `lead_assignment_history=10`, `user_notifications=2408`), `VERSION_CONFLICT` (`409`), `outboxClaimed=10`, `outboxEffectsApplied=10`, `outboxDupKeys=0`, `taskDupEffects=0`.
- Очистка: `cleanupErrors=[]`, все остаточные счётчики (`leads`, `users`, `projects`, `tasks`, `deals`, `user_notifications`) = `0`.

---

## 2. PASS — Повторная приёмка отката на едином staging PG 17.6 ([verify-r09-4c-rollback-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4c-rollback-pg.mjs))

Скрипт [verify-r09-4c-rollback-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4c-rollback-pg.mjs) актуализирован под согласованную production-схему (`projects.code/address`, `buildings.code`, `sections.code`, `units.floor_id`, `crm_roles`, `users.password_hash`, `deals`, `dictionaries`/`payments`, `leads.created_at/updated_at`) и успешно выполнен:
- **Backup & Restore:** `pg_dump` → `tozon_staging_restore_test` (`3` синтетических лида подтверждены) → временная БД удалена.
- **Идемпотентный откат БД:** `app_rollback_060_082_preserve_data.sql` выполнен `2x` без ошибок.
- **Реальный `nginx:1.27-alpine` + старый backend `261018ef`:**
  - `nginxSyntaxOk: true` (`nginx -t`),
  - `networkIsolationProof: "200|\nDIRECT_BLOCKED"` (gateway доступен по `200`, прямой порт backend недоступен),
  - разрешённые `GET`-чтения (`200` на `/api/auth/me`, `/api/projects`, `/api/leads`, `/api/deals` с расчётом `paid_amount_minor = 25000000` и `first_payment_date`),
  - `blockedWritePathsCount: 14` (все `PUT`/`PATCH`/`DELETE`/`POST` записи, включая обходные пути `PUT/PATCH /api/leads/:id`, `POST /api/leads`, `POST /api/leads/webhook`, вернули `503`),
  - `dbUnchangedAfterBlockedWrites: true`.
- **Повторное обновление и инварианты:**
  - `init-r09-4a-staging.mjs` + `POST /api/outbox/run-once` (`200`),
  - `reUpgradeInvariantsVerified: true` (сохранены `MERGED`-контакт, точная задача `due_at`/`due_date_only`/`timezone`, Instagram `CONFIRMED`/`UNKNOWN`, Call AI `READY` + `confirmed_task_id`, `DONE` outbox `attempts = 0`, запрет `anon` RPC в PostgREST и `has_function_privilege('anon', ...) = false`).
- **Очистка и снос одноразового контура:**
  - Проверка таблиц в `tozon_staging_test`: `leads=0`, `projects=0`, `users=0`, `deals=0`, `tasks=0`, `contacts=0`, `dictionaries=0`.
  - Удалены временный worktree `D:\_r09_4c_old_server`, контейнеры, сеть и volume (`docker compose -p tozon-r09-4a-staging ... down -v`).

---

## 3. FAIL / NOT_RUN

- **FAIL:** нет.
- **NOT_RUN:**
  - длительный нагрузочный прогон `2x` + браузерные замеры `N-02`/`A52` на едином стенде PG 17.6 (не входил в scope `R09.4F.2`);
  - живые внешние отправки (`A02`/`A49`) и любые изменения `main` / `production`.
