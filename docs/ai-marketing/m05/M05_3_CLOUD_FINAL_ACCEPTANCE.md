# M05.3.4 — Cloud Acceptance & Final Closure Report

**Дата обновления:** `17.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Целевой облачный проект:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`)  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (Live, SHA `8131c70a15c99d9ac318e45284620ad6b621ec29`, `isMock=true`, `workerEnabled=false`, `dbReachable=true`, `dbPort=6543`)  
**Production CRM (`yeslzrrcwgcqfxhgbrqk`):** **НЕ ЗАТРАГИВАЛСЯ (`BLOCKED`)**

---

## 1. Подтверждённые облачные доказательства

1. **Миграция `091` (`17.12.2026`):** применена владельцем в единой транзакции `BEGIN / COMMIT` в `sxhbruwgjaeoritzpmkh` (`Success. No rows returned`). Повторно не запускалась.
2. **`CLIENT ACCESS SECURITY: PASS`:** права клиентских ролей `6/6 PASS`, наследование ролей `2/2 PASS`, `RLS = enabled` и `FORCE RLS = enabled` на всех 3 таблицах, `PUBLIC` (`grantee = 0`), `anon` и `authenticated` права на таблицы и последовательности отсутствуют.
3. **`SCHEMA PARITY: PASS`:** `29/29` столбцов, `14/14` ограничений (`PK`, `UNIQUE`, `UNIQUE NULLS NOT DISTINCT`, `CHECK`), `8/8` индексов, привязка последовательностей `3/3 PASS`.
4. **`DATA PRESERVATION: PASS`:** `mkt_lead_ingest_queue` = `15` записей (`d1d4552d77a4c363988f38dd83575653`), `mkt_sandbox_leads` = `13` записей (`299fbecefce0cc4ec89ec2d37a0a449b`) — контрольные суммы до и после миграции идентичны.
5. **`SERVER ACCESS: PASS`:** подтверждено фактическими Render Application Logs от `17.12.2026` (`12:49` и `13:28`):
   - `SANDBOX_DB_CONNECTED` — `PASS`;
   - `SANDBOX_M05_3_SERVER_ACCESS_CHECK` — `PASS`;
   - `current_user = postgres`, `session_user = postgres`;
   - все 3 таблицы (`mkt_fx_rate_snapshots`, `mkt_financial_source_overrides`, `mkt_analytics_test_exclusions`) доступны для чтения, `row_count = 0`, `error_code = null`.

---

## 2. Обязательное требование безопасности перед Production (`MKT-TD-06`)

> [!IMPORTANT]
> В Marketing Sandbox сервер Render подключается под ролью `postgres` (владелец таблиц). **Перед выходом в Production** обязательно создать отдельную серверную роль PostgreSQL с минимальными привилегиями (например, `tozon_marketing_app`):
> - `NOINHERIT`, `NOSUPERUSER`, `NOBYPASSRLS` (либо строго скоупированные RLS-политики на `mkt_*`);
> - только `SELECT, INSERT, UPDATE` на таблицы `mkt_*` и `USAGE` на последовательности `mkt_*_id_seq`;
> - строго **read-only `SELECT`** на разрешённые таблицы/виды финансовой аналитики CRM без доступа к ПДн и без `DDL`/`DROP`/`TRUNCATE`.

---

## 3. Локальное резервное копирование Sandbox (Free Tier, `$0`)

- Supabase Dashboard подтвердил отсутствие автоматических резервных копий на тарифе Free.
- На локальном компьютере подтверждён `pg_dump (PostgreSQL) 16.15` (`C:\Program Files\PostgreSQL\16\bin\pg_dump.exe`) и создан каталог вне Git-репозиториев: `D:\TOZON_BACKUPS\MARKETING_SANDBOX`.
- Подготовлены скрипты без хранения секретов:
  - `server/scripts/backupMarketingSandbox.ps1` — интерактивный скрытый ввод пароля, подключение через Session Pooler (`aws-1-eu-central-1.pooler.supabase.com:5432`, `sslmode=require`), `--schema=public --inserts --no-owner` (включая ACL, RLS, ограничения, индексы, последовательности и данные), вычисление размера и SHA256;
  - `server/scripts/verifySandboxBackupRestore.mjs` — автоматическая проверка восстановления дампа в изолированном локальном PGlite (без обращения к облачной БД).
- **Текущий статус:** `BACKUP: BLOCKED` / `RESTORE VALIDATION: UNVERIFIED` до локального запуска `backupMarketingSandbox.ps1` владельцем.

---

## 4. Итоговые статусы M05.3.4

- **SERVER ACCESS:** **`PASS`**
- **CLIENT ACCESS SECURITY:** **`PASS`**
- **SCHEMA PARITY:** **`PASS`**
- **DATA PRESERVATION:** **`PASS`**
- **MIGRATION 091 CLOUD:** **`PASS`**
- **BACKUP:** **`BLOCKED`** *(ожидает локального запуска `backupMarketingSandbox.ps1` владельцем с вводом пароля)*
- **RESTORE VALIDATION:** **`UNVERIFIED`** *(выполняется автоматически сразу после создания локального дампа)*
- **M05.3:** **`PARTIAL`** *(переходит в `COMPLETED` сразу после подтверждения `BACKUP: PASS` и `RESTORE VALIDATION: PASS`)*
- **M05.4:** **`READY`** *(не начинать без отдельного разрешения владельца)*
- **PRODUCTION:** **`BLOCKED`**
