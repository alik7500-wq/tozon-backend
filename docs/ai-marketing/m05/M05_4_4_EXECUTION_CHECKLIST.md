# M05.4.4 — Migration 093 Execution Checklist (Production `yeslzrrcwgcqfxhgbrqk`)

- **Статус:** `FINAL_GO / READY_FOR_OWNER_APPROVAL` (**НЕ ВЫПОЛНЯТЬ** без прямого разрешения владельца)
- **Целевая БД:** Production TOZON CRM (`yeslzrrcwgcqfxhgbrqk`, `eu-central-1`, PostgreSQL `17.6.1.155`)
- **Backend SHA:** `da8dfcf2719e6b928591011971292e5a8e27d504` (ветка `feat/ai-marketing`)

---

## 1. Контрольные SHA256 (обязательно сверить перед запуском)

| Файл | SHA256 |
|---|---|
| `src/db/migrations/093_marketing_readonly_dq_remediation.sql` | `C79142964EBE8FC92A8CA3668B2BC2153380E72E0A5834E1B7C5D35A9CFBE9A8` |
| `src/db/migrations/093_marketing_readonly_dq_remediation.verify.sql` | `79856C93CCAA759201E83226FBE4A16A9470EB204CDFF582ECA497FEBBBDBA62` |
| `src/db/migrations/093_marketing_readonly_dq_remediation.down.sql` | `11F682A6575213D9B4BBC79AC835AE688E11507CD2E68799A5A826DC0C20733E` |

---

## 2. Пошаговая процедура внедрения (после разрешения владельца)

### Шаг 1 — Предпусковая проверка (Pre-Apply Gate)
1. Проверить отсутствие активных инцидентов Supabase (`https://status.supabase.com/api/v2/summary.json` → `ACTIVE_INCIDENTS=0`).
2. В Supabase Dashboard (`yeslzrrcwgcqfxhgbrqk` → **Database → Backups**) визуально подтвердить наличие актуального **Supabase Pro Daily Backup** за последние 24 часа.
3. Повторно зафиксировать свежий read-only Baseline через DPAPI-канал:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\tozon-crm-marketing\server\scripts\runM0542LiveReconciliation.ps1
   ```
   Убедиться, что `current_user = tozon_marketing_readonly`, `ro_default = on`, все 6 представлений отвечают `PASS`.

### Шаг 2 — Применение миграции `093` (Supabase SQL Editor, единая транзакция `BEGIN ... COMMIT`)
1. Открыть **Supabase SQL Editor** исключительно в проекте **`yeslzrrcwgcqfxhgbrqk`** (`tozon-crm`).
2. Скопировать точное содержимое `src/db/migrations/093_marketing_readonly_dq_remediation.sql` (сверив SHA256 `C7914296...BE9A8`).
3. Выполнить скрипт. Ожидаемый результат: `Success. No rows returned`.
   - Затрагиваются **только** 2 представления в схеме `marketing_readonly`: `v_receivables_and_schedules` и `v_barter_and_compensation_status`.
   - Таблицы `public.*`, финансовые записи, RLS и миграция `092` **не изменяются** и повторно не применяются.

### Шаг 3 — Верификация `093.verify.sql` (Read-Only)
1. В том же Supabase SQL Editor выполнить содержимое `src/db/migrations/093_marketing_readonly_dq_remediation.verify.sql` (`SHA256: 79856C93...`).
2. Проверить обязательный результат **4/4 PASS**:
   - `NO_CANCELLED_SCHEDULE_ROWS` = `PASS` (`cancelled_rows_in_view=0`)
   - `CONTRACTED_AREA_LE_TOTAL_AREA` = `PASS` (`projects_checked=2`)
   - `NO_PRIVILEGE_EXPANSION_PUBLIC_TABLES` = `PASS` (`public_tables_accessible=0`)
   - `SELECT_ONLY_6_VIEWS` = `PASS` (`select_only_views=6/6`)

### Шаг 4 — Контрольный read-only прогон и сверка «До / После»
1. Повторно запустить read-only сверку под `tozon_marketing_readonly`:
   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File D:\tozon-crm-marketing\server\scripts\runM0542LiveReconciliation.ps1
   ```
2. Подтвердить ожидаемые дельты:
   - `v_receivables_and_schedules` (`CONTOUR_AB`): исчезли `24` строки `CANCELLED` (`-$28,630.00` planned/receivables, `-$8,351.00` overdue); `OVERDUE`/`PAID`/`PARTIAL`/`UPCOMING` сохранились без потерь; `CONTOUR_VG` не изменился.
   - `v_barter_and_compensation_status`: `contracted_area_m2_x100` = **`589,477`** (`5,894.77 m²`, AB) и **`14,996`** (`149.96 m²`, VG) — ровно по `92` и `3` `SIGNED` квартирам без дублирования `unit_id`, свободных и `RESERVED` квартир.
   - `v_commercial_deals_summary`: `RESERVED`-сделки (`6` сделок, `$248,637.00` в АБ) полностью доступны для отдельной аналитики бронирований.
   - `v_cash_collected_summary`, `v_projects_and_contours`, `v_fx_and_attribution_summary`: `0` расхождений с Baseline.

### Шаг 5 — Критерий немедленного отката
При любом `FAIL` в `093.verify.sql`, ошибке доступа `tozon_marketing_readonly`, неожиданном падении числа `SIGNED`-строк или расхождении в `v_cash_collected_summary` — **немедленно** выполнить [M05_4_4_ROLLBACK_PLAN.md](M05_4_4_ROLLBACK_PLAN.md).
