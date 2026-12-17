# M05.3.5 — Cloud Acceptance & Final Closure Report (`M05.3: COMPLETED`)

**Дата закрытия:** `17.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Целевой облачный проект:** `tozon-marketing-sandbox` (`sxhbruwgjaeoritzpmkh`)  
**Render Sandbox:** `tozon-marketing-webhook-sandbox` (Live, `isMock=true`, `workerEnabled=false`, `dbReachable=true`, `dbPort=6543`)  
**Production CRM (`yeslzrrcwgcqfxhgbrqk`):** **НЕ ЗАТРАГИВАЛСЯ (`BLOCKED`)**

---

## 1. Обязательные итоговые статусы M05.3.5 (11 статусов)

| Контрольный пункт | Статус | Подтверждённые доказательства |
|---|---|---|
| **BACKUP** | **`PASS`** | Локальный логический дамп PG 17.12 создан вне Git: `D:\TOZON_BACKUPS\MARKETING_SANDBOX\tozon_marketing_sandbox_sxhbruwgjaeoritzpmkh_20261217_094216Z.sql` (`86 091` байт) |
| **SHA256 INTEGRITY** | **`PASS`** | Независимый пересчёт SHA256 и сверка с `.sha256` sidecar: `5c6a3db999184d57bea702cbe11a156a691737b44f955098b23025da7c66064f` (100% совпадение) |
| **RESTORE VALIDATION** | **`PASS`** | Восстановление в изолированной локальной базе PGlite: **13/13** таблиц `mkt_*`, **13/13** `RLS + FORCE RLS = true`, 0 ошибок |
| **DATA PRESERVATION** | **`PASS`** | Побитовое совпадение канонических full-row контрольных сумм (`UTC md5(COALESCE(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY id), ''))`): `mkt_lead_ingest_queue` (`15` строк, `d1d4552d77a4c363988f38dd83575653`) и `mkt_sandbox_leads` (`13` строк, `299fbecefce0cc4ec89ec2d37a0a449b`) |
| **CLOUD SECURITY** | **`PASS`** | RLS + FORCE RLS на всех таблицах; права клиентских ролей `6/6 PASS`; наследование ролей `2/2 PASS`; ACL `PUBLIC` (`grantee = 0`), `anon`, `authenticated` на таблицы и последовательности отсутствуют |
| **SCHEMA PARITY** | **`PASS`** | `29/29` столбцов, `14/14` ограничений, `8/8` индексов, привязка последовательностей `3/3 PASS` |
| **SERVER ACCESS** | **`PASS`** | Render Application Logs (`17.12.2026` `12:49` и `13:28`): `SANDBOX_DB_CONNECTED` + `SANDBOX_M05_3_SERVER_ACCESS_CHECK` `PASS`, `current_user=postgres`, 3/3 таблицы доступны, `row_count=0`, `error_code=null` |
| **REGRESSION** | **`PASS`** | Backend `31/31` файлов (`172/172` тестов, вкл. `m03_4_sandboxDbGuard` `4/4`), Frontend `6/6` файлов (`15/15` тестов), Vite Build `PASS` |
| **M05.3** | **`COMPLETED`** | Все программные, браузерные, облачные, резервные и регрессионные критерии приёмки полностью закрыты |
| **M05.4** | **`READY`** | Актуальный план read-only сверки реальных данных по 11 направлениям зафиксирован в `M05_3_PRODUCTION_READ_ONLY_PLAN.md`; старт строго после отдельного разрешения владельца |
| **PRODUCTION** | **`BLOCKED`** | Production CRM, `main`, Instagram Direct и `POPUTKI.ONLINE` не затрагивались |

---

## 2. Расследование и подтверждение контрольных сумм (Full-Row Integrity)

- **Причина первоначального расхождения:** первая версия `verifySandboxBackupRestore.mjs` вычисляла контрольную сумму **только по колонке `id`** (`md5(COALESCE(string_agg(id::text, ',' ORDER BY id::text), ''))`), получив `dc58f08d32cadd59e5ff5305326fb8e4` (очередь) и `f37a0f1d9ba96bf3d00b62246054998f` (лиды).
- **Облачный алгоритм (Preflight / Postflight):** полная каноническая сериализация содержимого каждой строки в `UTC` с сортировкой по натуральному `id`:
  `md5(COALESCE(string_agg(md5(to_jsonb(t)::text), ',' ORDER BY id), ''))`
- **Результат после унификации `verifySandboxBackupRestore.mjs`:**
  - `mkt_lead_ingest_queue`: `15` строк → **`d1d4552d77a4c363988f38dd83575653`** (100% совпадение с облаком);
  - `mkt_sandbox_leads`: `13` строк → **`299fbecefce0cc4ec89ec2d37a0a449b`** (100% совпадение с облаком).
- **Восстановленные 13 таблиц `mkt_*` (13/13 `RLS + FORCE RLS = true`):**
  `mkt_analytics_test_exclusions (0)`, `mkt_deal_attributions (0)`, `mkt_financial_source_overrides (0)`, `mkt_fx_rate_snapshots (0)`, `mkt_lead_binding_audit_log (2)`, `mkt_lead_channel_bindings (3)`, `mkt_lead_ingest_queue (15)`, `mkt_lead_processing_attempts (14)`, `mkt_lead_recovery_checkpoints (0)`, `mkt_lead_touchpoints (14)`, `mkt_sandbox_contacts (9)`, `mkt_sandbox_leads (13)`, `mkt_sandbox_managers (6)`.

---

## 3. Защита локальных бэкапов и предпродакшн-требования

- Каталог `D:\TOZON_BACKUPS\MARKETING_SANDBOX` физически расположен вне Git-репозиториев `D:\tozon-crm-marketing\server` и `D:\tozon-crm-marketing\client`; ни один `.sql`/`.sha256` файл резервной копии не отслеживается и не публикуется в GitHub.
- Перед Production сохраняются обязательные технические требования: `MKT-TD-03`, `MKT-TD-05`, **`MKT-TD-06`** (выделенная least-privilege серверная роль БД вместо `postgres`), PostgreSQL Migration Registry (`mkt_schema_migrations`) и отдельное разрешение владельца.
