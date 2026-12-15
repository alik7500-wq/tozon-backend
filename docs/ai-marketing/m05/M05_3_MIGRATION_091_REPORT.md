# M05.3 — Migration 091 Cloud Sandbox Report

**Дата:** `16.12.2026` · **Целевая БД Sandbox:** `sxhbruwgjaeoritzpmkh` (`aws-1-eu-central-1.pooler.supabase.com:6543`)  
**Статус `MIGRATION 091 CLOUD`:** **`BLOCKED`** *(локальный PGlite PASS; облачное применение ожидает запуска владельцем в SQL Editor `sxhbruwgjaeoritzpmkh`, т.к. пароль БД намеренно не хранится на диске агента).*

---

## 1. Безопасный порядок применения миграции `091` владельцем в `sxhbruwgjaeoritzpmkh`

### Шаг 1. Предварительная проверка (Pre-check)
```sql
-- 1. Проверка, что подключена именно Sandbox БД (10 существующих таблиц mkt_*)
SELECT table_name FROM information_schema.tables
WHERE table_schema = 'public' AND table_name LIKE 'mkt_%' ORDER BY table_name;

-- 2. Фиксация исходных счётчиков (ожидается queue=15, leads=13)
SELECT COUNT(*)::int AS queue_total FROM public.mkt_lead_ingest_queue;
SELECT COUNT(*)::int AS leads_total, MAX(id)::int AS max_lead_id FROM public.mkt_sandbox_leads;
```

### Шаг 2. Идемпотентное применение `091_mkt_financial_analytics_foundation.sql`
Скопировать и выполнить содержимое `D:\tozon-crm-marketing\server\src\db\migrations\091_mkt_financial_analytics_foundation.sql` (создаёт `mkt_fx_rate_snapshots`, `mkt_financial_source_overrides`, `mkt_analytics_test_exclusions` с `RLS = true`, `FORCE RLS = true`, `REVOKE ALL` от `PUBLIC`, `anon`, `authenticated`).

### Шаг 3. Пост-проверка (Post-check)
```sql
SELECT c.relname, c.relrowsecurity AS rls, c.relforcerowsecurity AS force_rls,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_sel,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS auth_sel
FROM pg_class c
WHERE c.relname IN ('mkt_fx_rate_snapshots','mkt_financial_source_overrides','mkt_analytics_test_exclusions')
ORDER BY c.relname;

SELECT COUNT(*)::int AS queue_total FROM public.mkt_lead_ingest_queue;
SELECT COUNT(*)::int AS leads_total FROM public.mkt_sandbox_leads;
```

### Шаг 4. Безопасный Rollback (при необходимости)
Выполнить `D:\tozon-crm-marketing\server\src\db\migrations\091_mkt_financial_analytics_foundation.down.sql` (`DROP TABLE IF EXISTS` для 3 новых таблиц; существующие 10 таблиц M04 и 13 лидов не затрагиваются).
