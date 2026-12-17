# M05.3.2 — Cloud Acceptance & Final Closure Report

**Дата:** `17.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Целевой облачный проект:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`)  
**Production CRM (`yeslzrrcwgcqfxhgbrqk`):** **НЕ ЗАТРАГИВАЛСЯ (`BLOCKED`)**

---

## 1. Подтверждённые владельцем результаты облачной миграции `091`

17.12.2026 владелец выполнил полный файл `091_mkt_financial_analytics_foundation.sql` (коммит `5ae17328fbbe47283766db9b1adf05f019f19ce3`) в Supabase SQL Editor проекта `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`) в единой транзакции `BEGIN / COMMIT`.

- **Результат применения:** `Success. No rows returned` (повторно не запускать).
- **Источник доказательств:** фактические скриншоты SQL Editor владельца.
- **Проверенные объекты (6/6 PASS):**
  - Таблицы: `mkt_fx_rate_snapshots`, `mkt_financial_source_overrides`, `mkt_analytics_test_exclusions`;
  - Последовательности `BIGSERIAL`: `mkt_fx_rate_snapshots_id_seq`, `mkt_financial_source_overrides_id_seq`, `mkt_analytics_test_exclusions_id_seq`.
- **Безопасность таблиц и последовательностей:**
  - `RLS = enabled`, `FORCE RLS = enabled` на всех 3 таблицах;
  - эффективные права клиентских ролей `anon` и `authenticated` на таблицы и последовательности отсутствуют;
  - ACL для `PUBLIC` (`grantee = 0`) отсутствуют.
- **Сохранность данных M01–M04 (100% совпадение до/после):**
  - `mkt_lead_ingest_queue`: `queue_total = 15`, `queue_checksum = d1d4552d77a4c363988f38dd83575653`;
  - `mkt_sandbox_leads`: `leads_total = 13`, `leads_checksum = 299fbecefce0cc4ec89ec2d37a0a449b`.

---

## 2. Матрица 9 технических проверок M05.3.2 (разделение Cloud vs Local)

> Агент намеренно не хранит пароль/ключи подключения к облачной БД `sxhbruwgjaeoritzpmkh`. Все проверки, требующие прямого подключения к облачной БД и не вошедшие в переданную сводку Postflight, честно зафиксированы как **`UNVERIFIED`** без подмены локальными PGlite-тестами.

| № | Проверка | Облачный статус | Локальная / кодовая проверка | Минимальное действие для закрытия `UNVERIFIED` (при необходимости) |
|---|---|---|---|---|
| 1–2 | **Schema Parity** (столбцы, типы, ограничения, индексы, уникальность) | **`UNVERIFIED`** *(SQL `5ae1732` применён без ошибок, 6 объектов PASS, но сырой вывод строк `SCHEMA_PARITY_*`/`CONSTRAINTS_*`/`INDEXES_*` не приложен)* | PGlite `m05_3_1_migration091SqlChecks.test.js` PASS (8/13/8 колонок, 3 индекса, `uq_mkt_fx_org_date_pair_source`, `uq_mkt_ate_rule NULLS NOT DISTINCT`, `chk_mkt_fx_diff_currency`) | Выполнить read-only блок A ниже в SQL Editor `sxhbruwgjaeoritzpmkh` |
| 3 | **Server Access** (доступ финансового адаптера через фактическую серверную роль) | **`UNVERIFIED`** *(у агента нет кредов к `sxhbruwgjaeoritzpmkh`; `SandboxFinancialDataAdapter` работает поверх in-memory fixtures)* | Код адаптера read-only, Zero-PII, `ProductionCrmFinancialAdapterStub` fail-closed (`503`) | Выполнить read-only блок B под серверной ролью БД (или проверить на этапе подключения живого пула M05.4) |
| 4 | **Client Access Security** (права на уровне столбцов и наследуемых ролей) | **`UNVERIFIED`** *(табличные и sequence ACL для `PUBLIC`/`anon`/`authenticated` = **PASS**; column-level privileges и `pg_auth_members` не проверялись в SQL №3)* | В миграции `091` отсутствуют любые `GRANT` на столбцы/роли; в PGlite `aclexplode` = `false` | Выполнить read-only блок C ниже в SQL Editor `sxhbruwgjaeoritzpmkh` |
| 5 | **API Compatibility** (совместимость API финансовой аналитики с облачной схемой `091`) | **Совместимо по контракту** | `financialAnalytics.router.js`, `financialDataAdapter.service.js`, `financialAccountingRules.service.js` полностью соответствуют полям `mkt_fx_rate_snapshots` (4-уровневый приоритет FX), `mkt_financial_source_overrides` (`project_id`, `entity_type`, `new_source_code`) и `mkt_analytics_test_exclusions` (`rule_type`, `match_value`) | Закрывается интеграционным smoke-тестом при подключении живого пула в M05.4 |
| 6 | **Migration Tracking** (учёт применённых миграций без повторного запуска `091`) | **Подтверждён ручной режим** | `server/src/db/migrate.js` — legacy SQLite runner; в облачной Supabase Sandbox миграции `085`–`091` применяются вручную через SQL Editor. Файл `091` защищён `IF NOT EXISTS`, но не имеет реестра `mkt_schema_migrations` | До Production (в M05.4/Pre-Prod) внедрить таблицу учёта миграций PostgreSQL (`mkt_schema_migrations`) |
| 7 | **Sandbox DB Guard** | **N/A (локальный guard)** | `m03_4_sandboxDbGuard.test.js` — **4/4 PASS** (блокирует любые URL/ref Production `yeslzrrcwgcqfxhgbrqk`) | — |
| 8 | **Backup** (наличие резервной копии `sxhbruwgjaeoritzpmkh`) | **`UNVERIFIED`** *(нет доступа агента к Supabase Dashboard Backups)* | Сохранность строк подтверждена контрольными суммами Preflight/Postflight | Владелец проверяет *Supabase Dashboard → tozon-marketing-sandbox → Database → Backups* или делает логический экспорт |
| 9 | **Final Regression (Backend + Frontend)** | — | **PASS** (Backend `30/30` файлов / `170/170` тестов + Frontend `6/6` файлов / `15/15` тестов + Vite Build `PASS`) | — |

---

## 3. Минимальный read-only SQL для закрытия оставшихся `UNVERIFIED` в `sxhbruwgjaeoritzpmkh` (опционально)

```sql
-- READ-ONLY: Проверка column-level privileges (C), наследуемых ролей (C) и паритета колонок/индексов (A)
SELECT 'COLUMN_PRIVS' AS check_type,
       COALESCE(string_agg(grantee || ':' || table_name || '.' || column_name || '(' || privilege_type || ')', ', '), 'NONE') AS result
FROM information_schema.column_privileges
WHERE table_schema = 'public'
  AND table_name IN ('mkt_fx_rate_snapshots', 'mkt_financial_source_overrides', 'mkt_analytics_test_exclusions')
  AND grantee IN ('PUBLIC', 'anon', 'authenticated')
UNION ALL
SELECT 'INHERITED_ROLES',
       COALESCE(string_agg(r_member.rolname || '->' || r_role.rolname, ', '), 'NONE')
FROM pg_auth_members m
JOIN pg_roles r_role ON r_role.oid = m.roleid
JOIN pg_roles r_member ON r_member.oid = m.member
WHERE r_member.rolname IN ('anon', 'authenticated')
UNION ALL
SELECT 'SERVER_ROLE_CHECK',
       'current_user=' || current_user
       || '; fx=' || (SELECT COUNT(*) FROM public.mkt_fx_rate_snapshots)
       || '; fso=' || (SELECT COUNT(*) FROM public.mkt_financial_source_overrides)
       || '; ate=' || (SELECT COUNT(*) FROM public.mkt_analytics_test_exclusions);
```

---

## 4. Обязательные итоговые статусы M05.3.2

- **MIGRATION 091 CLOUD:** **`PASS`**
- **CLOUD RLS:** **`PASS`**
- **CLIENT ACCESS SECURITY:** **`UNVERIFIED`** *(table & sequence ACLs = `PASS`; column-level privileges & inherited roles не проверялись напрямую)*
- **DATA PRESERVATION:** **`PASS`**
- **SCHEMA PARITY:** **`UNVERIFIED`** *(verbatim SQL `5ae1732` выполнен без ошибок и 6 объектов = `PASS`, локальный PGlite = `PASS`; сырой дамп колонок/индексов/ограничений облака не инспектировался агентом)*
- **SERVER ACCESS:** **`UNVERIFIED`** *(Render Shell недоступен на тарифе Free; подготовлена безопасная read-only boot-диагностика `SANDBOX_M05_3_SERVER_ACCESS_CHECK` в приватных Render Application Logs без публичного endpoint, без раскрытия секретов и без платного тарифа — ожидает отдельного разрешения владельца на Sandbox Deploy в `tozon-marketing-webhook-sandbox`)*
- **BACKUP:** **`UNVERIFIED`** *(нет доступа агента к Supabase Dashboard Backups)*
- **REGRESSION:** **`PASS`** *(Backend `30/30` файлов / `170/170` тестов, Frontend `6/6` файлов / `15/15` тестов, Vite Build `PASS`)*
- **M05.3:** **`PARTIAL`** *(облачная миграция `091`, RLS, сохранность данных и полная регрессия — `PASS`; 4 узких облачных проверки помечены `UNVERIFIED` из-за отсутствия прямого доступа агента к `sxhbruwgjaeoritzpmkh`)*
- **M05.4:** **`READY`** *(план read-only сверки реальных данных TOZON CRM детализирован в `M05_3_PRODUCTION_READ_ONLY_PLAN.md`; старт строго по отдельному разрешению владельца)*
- **PRODUCTION:** **`BLOCKED`**
