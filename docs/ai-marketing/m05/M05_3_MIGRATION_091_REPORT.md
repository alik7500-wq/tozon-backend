# M05.3 / M05.3.2 — Migration 091 Cloud Sandbox Report

**Дата обновления:** `17.12.2026` · **Целевая БД Sandbox:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`)  
**Статус `MIGRATION 091 CLOUD`:** **`PASS`** *(применено владельцем 17.12.2026 в единой транзакции `BEGIN / COMMIT` через Supabase SQL Editor; результат `Success. No rows returned`)*.

---

## 1. Подтверждённые факты облачного применения

- **Файл миграции:** `src/db/migrations/091_mkt_financial_analytics_foundation.sql` (коммит `5ae17328fbbe47283766db9b1adf05f019f19ce3`, ветка `feat/ai-marketing`).
- **Автоматическая проверка SQL в PGlite:** `src/modules/marketing/__tests__/m05_3_1_migration091SqlChecks.test.js` — **PASS** (Preflight, транзакционная миграция + идемпотентный повтор, Postflight с `aclexplode` / `grantee = 0` и sequence ACL, Guarded Rollback с `LOCK TABLE IN ACCESS EXCLUSIVE MODE`).
- **Созданные и подтверждённые Postflight объекты (6/6 PASS):**
  1. `public.mkt_fx_rate_snapshots` + `public.mkt_fx_rate_snapshots_id_seq`
  2. `public.mkt_financial_source_overrides` + `public.mkt_financial_source_overrides_id_seq`
  3. `public.mkt_analytics_test_exclusions` + `public.mkt_analytics_test_exclusions_id_seq`
- **Безопасность:**
  - `RLS = enabled`, `FORCE RLS = enabled` на всех 3 таблицах;
  - `PUBLIC` ACL (`grantee = 0`), `anon` и `authenticated` права на таблицы и последовательности отсутствуют.
- **Сохранность данных M01–M04 (100% совпадение Preflight и Postflight):**
  - `mkt_lead_ingest_queue`: `15` записей, checksum `d1d4552d77a4c363988f38dd83575653`;
  - `mkt_sandbox_leads`: `13` записей, checksum `299fbecefce0cc4ec89ec2d37a0a449b`.

## 2. Повторный запуск и откат

- **Повторно миграцию `091` в `sxhbruwgjaeoritzpmkh` НЕ применять.**
- **Emergency Rollback:** выполнять исключительно при критической необходимости и после отдельного согласования с использованием защищённого скрипта с `LOCK TABLE ... IN ACCESS EXCLUSIVE MODE` и проверкой `COUNT(*) = 0` (не удаляет непустые таблицы автоматически и не затрагивает таблицы M01–M04).
- Подробная матрица проверок и `UNVERIFIED`-пунктов зафиксирована в `docs/ai-marketing/m05/M05_3_CLOUD_FINAL_ACCEPTANCE.md`.
