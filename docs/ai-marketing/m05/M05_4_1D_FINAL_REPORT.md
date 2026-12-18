# M05.4.1D — Final Execution & Acceptance Report (`COMPLETED`)

**Дата выполнения (UTC):** `2026-12-18 10:51–10:53 UTC`  
**Целевой проект Production CRM:** `yeslzrrcwgcqfxhgbrqk` (`tozon-crm`, `eu-central-1`, `ACTIVE_HEALTHY`, PostgreSQL `17.6.1.155`)  
**Ветка репозитория:** `feat/ai-marketing` (исходный Backend SHA: `90a4c934b4e5d6c51fa7097b08b28f7715b5ef42`)

---

## 1. Подтверждение условий `GO` перед применением

1. **Официальный статус Supabase (`status.supabase.com/api/v2/summary.json`, `2026-12-18 10:51:08Z`):**
   - `SUPABASE_INDICATOR = none` (`All Systems Operational`), **`ACTIVE_INCIDENTS = 0`**;
   - `Delayed project operations in EU regions`: **`resolved`** (`2026-12-17T20:24:19Z`);
   - `Some users experiencing issues accessing the dashboard`: **`resolved`** (`2026-12-18T00:07:33Z`);
   - `Intermittent 526 errors when connecting to projects`: **`resolved`** (`2026-12-18T03:11:22Z`).
2. **Контрольные SHA256 файлов миграции `092`:** 3/3 **100% совпадение** (`092...sql` `98ebc265...`, `verify.sql` `39af0051...`, `down.sql` `855fb682...`).
3. **Production Backup:** Supabase Pro Daily Physical Backups активны; безопасный откат `092_marketing_readonly_analytics_layer.down.sql` готов.

---

## 2. Обновлённый Production Baseline (`2026-12-18 10:51:50 UTC`)

- Отсечки: `max_deal_id = 127`, `max_payment_id = 854`, `max_schedule_id = 3524`.
- **`CONTOUR_AB` (`project_id = 3`, code `25601`):** `98` активных договоров, `340 234 765 minor`, `3` бартера (`3 782 400 minor`), `220` активных ПКО (`62 610 318 minor`), ДЗ `251 062 837 minor`, просрочка `11 309 502 minor`.
- **`CONTOUR_VG` (`project_id = 4`, code `TOZON-PLAZA-2`):** `3` активных договора, `10 088 800 minor`, `0` бартера, `0` ПКО, ДЗ `9 547 674 minor`, просрочка `457 613 minor`.

---

## 3. Применение миграции `092` и настройка проектов

- Миграция `092_marketing_readonly_analytics_layer` успешно применена в `yeslzrrcwgcqfxhgbrqk` (`{"success":true}`).
- В `marketing_readonly.allowed_projects` зарегистрированы **исключительно** проекты `3` (`ЖК TOZON PLAZA`, А/Б) и `4` (`ЖК ТОЗОН ПЛАЗА - 2`, В/Г) с `organization_id = 1`, `is_active = TRUE`.

---

## 4. Аудит безопасности роли `tozon_marketing_readonly` (`7/7 PASS`) и проверка 6 представлений

- `ROLE_ATTRIBUTES`: **PASS** (`connlimit=5; inherit=false; bypassrls=false`)
- `ZERO_ROLE_MEMBERSHIPS`: **PASS** (`memberships=0`)
- `ROLE_SESSION_DEFAULTS`: **PASS** (`default_transaction_read_only=on; statement_timeout=5000ms; lock_timeout=1000ms; search_path=marketing_readonly, pg_catalog`)
- `ZERO_PUBLIC_TABLE_PRIVILEGES`: **PASS** (`public_tables_accessible=0`)
- `CURATED_VIEWS_SELECT_ONLY`: **PASS** (`select_only_views=6/6; allowed_projects_denied=true`)
- `ZERO_PUBLIC_ANON_AUTH_ACL`: **PASS** (`public_anon_auth_grants=0`)
- `ZERO_SECURITY_DEFINER_EXEC`: **PASS** (`callable_secdef_funcs=0`)
- **Явная проверка привилегий на исходные таблицы и ПДн:** `public.deals`, `public.payments`, `public.leads`, `public.users`, `marketing_readonly.allowed_projects` — все **`false` (DENIED)**.
- **Работоспособность всех 6 представлений `marketing_readonly.v_*`:**
  - `v_projects_and_contours`: `4` строки (`other_projects = 0`, только проекты `3` и `4`);
  - `v_commercial_deals_summary`: `8` строк;
  - `v_cash_collected_summary`: `3` строки;
  - `v_receivables_and_schedules`: `6` строк;
  - `v_barter_and_compensation_status`: `2` строки;
  - `v_fx_and_attribution_summary`: `4` строки.

---

## 5. Контрольная сверка данных ДО и ПОСЛЕ миграции & CRM Smoke Check

| Контрольный показатель | ДО миграции (`10:51:49 UTC`) | ПОСЛЕ миграции (`10:52:53 UTC`) | Статус |
|---|---|---|---|
| `deals_le_127` / full-row MD5 | `116` / `9bc2dc4927d6f548fff75f21159b33ad` | `116` / `9bc2dc4927d6f548fff75f21159b33ad` | **EXACT MATCH (PASS)** |
| `payments_le_852` / full-row MD5 | `603` / `959a89f346bf0715b7f5ad5ae8bd26e5` | `603` / `959a89f346bf0715b7f5ad5ae8bd26e5` | **EXACT MATCH (PASS)** |
| `schedules_le_3524` / full-row MD5 | `3127` / `e60ad162e80a37f91cd28ef6daa49ba2` | `3127` / `e60ad162e80a37f91cd28ef6daa49ba2` | **EXACT MATCH (PASS)** |
| CRM Smoke (`projects`, `users`, `allowed_projects`) | — | `projects=2`, `users=11`, `allowed_projects=2`, статус `ACTIVE_HEALTHY` | **PASS** |

---

## 6. Следующий шаг владельца для перехода к M05.4.2

1. Задать стойкий пароль роли `tozon_marketing_readonly` напрямую в **Supabase SQL Editor (`yeslzrrcwgcqfxhgbrqk`)** без передачи пароля в чат:
   ```sql
   ALTER ROLE tozon_marketing_readonly WITH PASSWORD '<СГЕНЕРИРОВАННЫЙ_32+_СИМВОЛЬНЫЙ_ПАРОЛЬ>';
   ```
2. Дать разрешение на старт **M05.4.2** — реальная финансовая сверка по 11 направлениям через `marketing_readonly.v_*`.

**Статусы:** `M05.4.1D: COMPLETED` · `MIGRATION 092 PRODUCTION: PASS` · `DATA INTEGRITY: PASS` · `ROLE SECURITY: PASS (7/7)` · `M05.4.2: READY` · `PRODUCTION APP DEPLOY: BLOCKED`.
