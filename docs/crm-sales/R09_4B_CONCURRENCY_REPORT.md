# R09.4B: Отчёт о двухпроцессной приёмке на локальном PostgreSQL / PostgREST

- **Дата:** 2026-12-03
- **Статус `R09.4B`:** **`PASS` на локальном контуре** (при явном ограничении: **соответствие production-схеме = `NOT_VERIFIED`**, т.к. канонический dump production-схемы в репозитории отсутствует)
- **Контрольный Backend (`alik7500-wq/tozon-backend`, ветка `feat/crm-sales-completion`):** база `88489c52a3b52569aa341d3aa9f71b787cc4c026`
- **Среда:** Docker Compose `tozon-r09-4a-staging` (`postgres:16.4-alpine`, `postgrest/postgrest:v12.2.3`, `nginx:1.27-alpine`), Windows x64, Node `v24.18.0`; все данные синтетические, внешние каналы отключены.

---

## 1. Границы соответствия production-схеме (`NOT_VERIFIED`)

1. В репозитории отсутствует канонический dump production-схемы; базовые таблицы до `060` (`users`, `projects`, `buildings`, `units`, `leads`, `deals`, `tasks`, `lead_notes`, `lead_assignment_history`, `lead_distribution_settings`) созданы в [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs), после чего применены `30` штатных миграций (`038`, `043`, `046`, `047`, `050`–`052`, `060`–`082`).
2. **Привилегии, выданные инициализатором сверх штатных миграций:**
   - `GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;`
   - `GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;`
   - `GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;`
   - `setval` на `public.lead_distribution_settings_id_seq` после вставки `id = 1`.
3. **Вывод:** все конкурентные, блокировочные и PostgREST RPC-сценарии доказаны на реальном `PostgreSQL 16.4` + `PostgREST v12.2.3` в пределах инициализированной схемы `038..082`, однако финальное соответствие production-схеме остаётся **`NOT_VERIFIED`**.

---

## 2. Результаты двухпроцессных сценариев (`PASS`)

| Набор / Скрипт | Сценарии и барьеры | Результат | Доказательство |
|---|---|---|---|
| **R09.4A.1 Smoke** ([verify-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4a-staging.mjs)) | SQL/REST сверка, auth/list/card, этап + `409`, `outbox/run-once`, `service_role`/`anon`/`authenticated` RPC, cleanup | **`PASS`** | `outboxDone: 2`, `tasksCreated: 1`, `notificationsCreated: 2`, `cleanupErrors: []` |
| **GAP-01 Распределение** ([verify-gap01-two-process-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap01-two-process-pg.mjs)) | 6 сценариев (2 процесса + IPC-барьер): кросс-проектная вместимость, manual vs auto, 2 воркера пула, многопроектные блокировки | **`PASS`** | `[verify-gap01-two-process] PASS: all 6 2-process PostgreSQL scenarios succeeded without deadlock` |
| **GAP-02C ИИ-звонки + PostgREST** ([verify-gap02c-call-ai-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap02c-call-ai-pg.mjs)) | 9 сценариев (2 процесса + IPC-барьер + lock): захват, heartbeat, потеря lease, восстановление без вызова ИИ, max attempts, параллельный confirm, гонки с отзывом/деактивацией, откат по SQL-триггеру + `service_role`/`anon`/`authenticated` RPC | **`PASS`** | `{"status":"PASS","scenarios":{...9/9 PASS...},"postgrest":{"service_role":"PASS","anon":"PASS","authenticated":"PASS"}}` |
| **R09.4B Гонка этапа и назначения** ([verify-r09-4b-stage-assign-race-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-r09-4b-stage-assign-race-pg.mjs)) | 2 процесса + IPC-барьер: `stage_vs_stage_same_version`, `stage_vs_assign_same_version` (`VERSION_CONFLICT`, 0 дублей истории/outbox) | **`PASS`** | `{"status":"PASS","scenarios":{"stage_vs_stage_same_version":"PASS","stage_vs_assign_same_version":"PASS"}}` |

### Найденные и исправленные дефекты тестовых скриптов
- [init-r09-4a-staging.mjs](file:///d:/tozon-crm/server/src/scripts/init-r09-4a-staging.mjs): после явной вставки `id = 1` в `lead_distribution_settings` добавлен `setval(...)` на sequence.
- [verify-gap01-two-process-pg.mjs](file:///d:/tozon-crm/server/src/scripts/verify-gap01-two-process-pg.mjs): `${JSON.stringify([rep.id])}::jsonb` заменён на `sql.json([Number(rep.id)])`, т.к. драйвер `postgres.js` сериализовал строку как JSONB string вместо JSONB array (`jsonb_typeof <> 'array'`).

---

## 3. Очистка и оставшиеся этапы
- После прогонов проверено: `leads: 0`, `projects: 0`, `call_ai_analyses: 0`; стек остановлен и том удалён командой `docker compose -p tozon-r09-4a-staging -f server/docker-compose.r09-4a.yml down -v`.
- Не запускались на этом этапе: нагрузка `N-02`/`A52` (`load-test-gap09-n02.mjs`), проверка точки отката (`verify-gap07-rollback-pg.mjs`), живые каналы (`A02`, `A49`).
