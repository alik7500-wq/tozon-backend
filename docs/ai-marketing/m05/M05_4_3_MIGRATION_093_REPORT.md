# M05.4.3 — Migration 093 Report (Sandbox Verified, Production Blocked)

- **Статус:** `SANDBOX_VERIFIED_ONLY / NOT_APPLIED_TO_PRODUCTION`
- **Целевые объекты:** исключительно представления `marketing_readonly.v_receivables_and_schedules` и `marketing_readonly.v_barter_and_compensation_status` (таблицы `public.*`, RLS и права сотрудников CRM не затрагиваются).

---

## 1. Контрольные SHA256 файлов миграции 093

| Файл | SHA256 |
|---|---|
| `src/db/migrations/093_marketing_readonly_dq_remediation.sql` | `D7CEAD0B123BF699C89BDDD8B5D1F3E324D4DE2AEC0CBA9CA2BCB00A015FB2EF` |
| `src/db/migrations/093_marketing_readonly_dq_remediation.verify.sql` | `79856C93CCAA759201E83226FBE4A16A9470EB204CDFF582ECA497FEBBBDBA62` |
| `src/db/migrations/093_marketing_readonly_dq_remediation.down.sql` | `11F682A6575213D9B4BBC79AC835AE688E11507CD2E68799A5A826DC0C20733E` |

## 2. Суть изменений

1. **`marketing_readonly.v_receivables_and_schedules` (DQ-01 + R02):**
   - Исключены строки графика с `UPPER(COALESCE(sch.status, '')) IN ('CANCELLED', 'VOIDED')`.
   - Исключены неподписанные сделки (`DRAFT`, `RESERVED`) из обязательной дебиторской задолженности (`UPPER(COALESCE(d.status, '')) NOT IN ('CANCELLED', 'TERMINATED', 'DRAFT', 'RESERVED')`).
   - Сохранено строгое разделение контуров `CONTOUR_AB` и `CONTOUR_VG`.
2. **`marketing_readonly.v_barter_and_compensation_status` (DQ-07):**
   - Исправлен расчёт `contracted_area_m2_x100`: `COALESCE(SUM(COALESCE(u.area_m2_x100, 0)) FILTER (WHERE d.id IS NOT NULL), 0)::BIGINT` (суммируются исключительно законтрактованные квартиры без `RESERVED` и непроданных остатков).
3. **Безопасность и минимальные привилегии:**
   - Выполнен `REVOKE ALL` для `PUBLIC`, `anon`, `authenticated`.
   - Выдан исключительно `GRANT SELECT` для `tozon_marketing_readonly` на обновлённые представления. Расширение прав отсутствует.

## 3. Результаты проверки в PGlite (`m05_4_3_dqRemediationAndMigration093.test.js`)

- `092` → воспроизведение дефектов `DQ-01` и `DQ-07` → применение `093` → `093.verify.sql`: **4/4 checks PASS** (`NO_CANCELLED_SCHEDULE_ROWS`, `CONTRACTED_AREA_LE_TOTAL_AREA`, `NO_PRIVILEGE_EXPANSION_PUBLIC_TABLES`, `SELECT_ONLY_6_VIEWS`).
- Проверка под `SET ROLE tozon_marketing_readonly`:
  - `CANCELLED` / `VOIDED` строки и `RESERVED`-сделки отсутствуют в `v_receivables_and_schedules`;
  - `contracted_area_m2_x100` точно совпадает с площадью подписанных квартир (`6500` для проекта 3, `8400` для проекта 4);
  - Прямой `SELECT` к `public.deals`, `public.deal_payment_schedules` и `INSERT` в `marketing_readonly.allowed_projects` отклоняются с ошибкой `permission denied` (`42501`).
- Откат `093.down.sql`: полностью и безопасно восстанавливает определения `092` без потери `allowed_projects` и данных `public.*`.
