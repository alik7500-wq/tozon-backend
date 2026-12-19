# M05.4.4B — Authorized Production Migration 093 Execution Report

- **Статус этапа:**
  - **`M05.4.4 COMPLETED`**
  - **`MIGRATION 093 APPLIED`**
  - **`M05.4.5 READY`**
  - **`PRODUCTION APP DEPLOY BLOCKED`**
- **Целевая БД:** Production TOZON CRM (`yeslzrrcwgcqfxhgbrqk`, `eu-central-1`, PostgreSQL `17.6.1.155`, `ACTIVE_HEALTHY`)
- **Время применения миграции `093` (UTC):** `2026-12-19 10:56:13.590591 UTC` (единая транзакция `BEGIN ... COMMIT`)
- **Исходный Backend SHA:** `1fa4fa0052b7f15ae0d26a26f7713a03252f9831` (`feat/ai-marketing`)

---

## 1. Предпусковой контроль (Pre-Apply Gate)

- **Статус Supabase:** `All Systems Operational` (`ACTIVE_INCIDENTS=0`), Supabase Pro Daily Backup активен.
- **Сверка SHA256 (100% совпадение):**
  - `093_marketing_readonly_dq_remediation.sql`: `C79142964EBE8FC92A8CA3668B2BC2153380E72E0A5834E1B7C5D35A9CFBE9A8`
  - `093_marketing_readonly_dq_remediation.verify.sql`: `79856C93CCAA759201E83226FBE4A16A9470EB204CDFF582ECA497FEBBBDBA62`
  - `093_marketing_readonly_dq_remediation.down.sql`: `11F682A6575213D9B4BBC79AC835AE688E11507CD2E68799A5A826DC0C20733E`
- **Миграция `092` повторно не применялась.**

---

## 2. Результаты `093.verify.sql` (4/4 PASS)

| Проверка | Статус | Детали |
|---|---|---|
| `NO_CANCELLED_SCHEDULE_ROWS` | **PASS** | `cancelled_rows_in_view=0` |
| `CONTRACTED_AREA_LE_TOTAL_AREA` | **PASS** | `projects_checked=2` |
| `NO_PRIVILEGE_EXPANSION_PUBLIC_TABLES` | **PASS** | `public_tables_accessible=0` |
| `SELECT_ONLY_6_VIEWS` | **PASS** | `select_only_views=6/6` |

---

## 3. Сравнение фактических показателей «До / После `093`» (`tozon_marketing_readonly`)

### CONTOUR_AB (`project_id = 3`, Блоки А и Б)

| Показатель | До `093` (`05:55:40Z`) | После `093` (`05:56:33Z`) | Дельта |
|---|---:|---:|---:|
| `v_receivables_and_schedules`: строк `CANCELLED` | `24` | **`0`** | `-24` |
| `v_receivables_and_schedules`: `sum_planned` | `$2,677,446.05` | **`$2,648,816.05`** | `-$28,630.00` |
| `v_receivables_and_schedules`: `sum_receivables` | `$2,510,628.37` | **`$2,481,998.37`** | `-$28,630.00` |
| `v_receivables_and_schedules`: `sum_overdue` | `$115,105.02` | **`$106,754.02`** | `-$8,351.00` |
| `v_barter_and_compensation_status`: `contracted_area_m2_x100` | `1,114,474` (`11,144.74 m²`) | **`589,477`** (**`5,894.77 m²`**) | `-524,997` (`-5,249.97 m²`) |
| `v_commercial_deals_summary`: активные сделки (`98`, вкл. `6` `RESERVED`) | `$3,402,347.65` | **`$3,402,347.65`** | `$0.00` |
| `v_cash_collected_summary`: активные ПКО (`227`) | `$626,641.39` | **`$626,641.39`** | `$0.00` |

### CONTOUR_VG (`project_id = 4`, Блоки В и Г)

| Показатель | До `093` (`05:55:40Z`) | После `093` (`05:56:33Z`) | Дельта |
|---|---:|---:|---:|
| `v_receivables_and_schedules`: `sum_planned` / `sum_receivables` | `$95,476.74` | **`$95,476.74`** | `$0.00` |
| `v_receivables_and_schedules`: `sum_overdue` | `$4,576.13` | **`$4,576.13`** | `$0.00` |
| `v_barter_and_compensation_status`: `contracted_area_m2_x100` | `871,975` (`8,719.75 m²`) | **`14,996`** (**`149.96 m²`**) | `-856,979` (`-8,569.79 m²`) |
| `v_commercial_deals_summary`: активные сделки (`3`) | `$100,888.00` | **`$100,888.00`** | `$0.00` |

---

## 4. Живая проверка безопасности (`tozon_marketing_readonly`)

- **Результат `verifyProdReadOnlyConnection.ps1`:** **`PROD_READONLY_LIVE_CONNECTION_VERIFICATION = PASS`**
- **Параметры сессии:** `aws-0-eu-central-1.pooler.supabase.com:5432`, `currentUser = tozon_marketing_readonly`, `defaultTransactionReadOnly = on`, `statementTimeout = 5s`, `searchPath = "marketing_readonly, pg_catalog"`, `otherProjectsVisible = 0`.
- **Позитивные проверки (6/6 views):** `v_projects_and_contours (4)`, `v_commercial_deals_summary (8)`, `v_cash_collected_summary (3)`, `v_receivables_and_schedules (5)`, `v_barter_and_compensation_status (2)`, `v_fx_and_attribution_summary (4)`.
- **Негативные проверки безопасности (6/6 DENIED, код `42501`):** `select_public_deals`, `select_public_payments`, `select_public_leads`, `select_public_users`, `select_allowed_projects`, `write_after_ro_off`.

---

## 5. Контрольные суммы исходных финансовых таблиц и CRM Smoke Check

| Таблица | Строк (До / После) | `MAX(id)` (До / После) | Полный MD5 (До → После) | Статус |
|---|---|---|---|---|
| `public.deals` | `116` / `116` | `127` / `127` | `6f62c8c7d89876ccb380f17530909465` → `6f62c8c7d89876ccb380f17530909465` | **100% MATCH** |
| `public.payments` | `609` / `609` | `858` / `858` | `416f7ff33124f21ae9eadeae8f807c89` → `416f7ff33124f21ae9eadeae8f807c89` | **100% MATCH** |
| `public.deal_payment_schedules` | `3127` / `3127` | `3524` / `3524` | `9cb033acdd24d1455fb0ca49215bf6ea` → `9cb033acdd24d1455fb0ca49215bf6ea` | **100% MATCH** |

- **Изменённые определения view (`pg_get_viewdef` MD5):**
  - `v_receivables_and_schedules`: `b8b6a5a8297ea417d0fc296864fb2fa9` → `013fdcb4d80b1fe51842216e53b83fc4`
  - `v_barter_and_compensation_status`: `57bd56be0fc8680765ff253426f75321` → `a4209c27f27e9d0cb06891e7ab993c6c`
- **CRM Smoke Check:** `ACTIVE_HEALTHY`, `crm_active_projects = 2`, `crm_total_units = 330`, `crm_total_users = 11`, `allowed_projects_active = 2`.

---

## 6. Оставшиеся ограничения

- **Production App Deploy:** `BLOCKED` (не выполнялся; Render, `main`, Instagram Direct и `POPUTKI.ONLINE` не затрагивались).
- **M05.4.5 (Бухгалтерская ведомость):** готова к запуску после отдельного согласования строго внутри авторизованного финансового контура CRM (без передачи PII в Marketing Sandbox).
- **ROI / CAC / Бартер / Переселение:** `ROI = N/A` до ввода подтверждённой себестоимости; `CAC/ROAS` — после накопления подтверждённой связки `(campaign_id, ad_id, lead_id, deal_id)`.
