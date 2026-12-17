# M05.4.1A — Secure Production Read-Only Architecture

**Дата:** `17.12.2026` · **Ветка:** `feat/ai-marketing` · **Статус Production:** **`BLOCKED (NOT APPLIED)`**

---

## 1. Выделенная PostgreSQL-роль `tozon_marketing_readonly`

Создаётся файлом `server/src/db/migrations/092_marketing_readonly_analytics_layer.sql`:
- **Атрибуты роли:** `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT CONNECTION LIMIT 5`.
- **Членство в ролях:** `0` (не входит в `postgres`, `service_role`, `authenticated`, `anon` или какие-либо привилегированные роли).
- **Защита от записи:** обеспечивается **фактическим отсутствием SQL-привилегий** (`REVOKE ALL` на `public.*`, `GRANT SELECT` исключительно на 6 представлений `marketing_readonly.v_*`). `default_transaction_read_only = on`, `statement_timeout = '5000ms'` и `lock_timeout = '1000ms'` используются как дополнительный эшелон защиты (defense-in-depth).

---

## 2. Изолированная схема `marketing_readonly` и модель владения представлениями

- **Модель владения (View Ownership & RLS):** представления создаются от имени владельца схемы (definer-mode без `security_invoker`), поскольку роль `tozon_marketing_readonly` **не имеет ни одного права `SELECT` на исходные таблицы `public.*`**.
- **Проектная изоляция внутри SQL:** каждое представление выполняет `INNER JOIN marketing_readonly.allowed_projects ap ON ap.project_id = p.id AND ap.is_active = TRUE` и исключает `archived_at IS NOT NULL` и `POPUTKI.ONLINE`. Роль `tozon_marketing_readonly` не имеет прав ни на чтение, ни на изменение `marketing_readonly.allowed_projects`.

### Перечень утверждённых представлений и полей (Zero-PII)

| Представление | Направления M05.4 | Подтверждённые поля (без ПДн) | Неподтверждённые (`UNVERIFIED`) |
|---|---|---|---|
| `marketing_readonly.v_projects_and_contours` | №8 (ЖК, А/Б и В/Г) | `organization_id, project_id, project_code, project_currency, building_id, building_code, contour_code, units_count, total_area_m2_x100` | Маппинг касс к `AB`/`VG` уточняется при M05.4.2 |
| `marketing_readonly.v_commercial_deals_summary` | №1, №5, №8 | `organization_id, project_id, contour_code, deal_status, payment_type, currency, is_active_commercial, deals_count, sum_base_price_minor, sum_discount_minor, sum_final_price_minor, sum_down_payment_minor, sum_barter_amount_minor, sum_refund_amount_minor, sum_retained_amount_minor` | — |
| `marketing_readonly.v_cash_collected_summary` | №2, №8, №9 | `organization_id, project_id, contour_code, payment_method, deal_currency, active_payments_count, cash_collected_minor, voided_payments_minor, excluded_internal_transfer_minor, min_historical_fx_rate, max_historical_fx_rate` | — |
| `marketing_readonly.v_receivables_and_schedules` | №3, №4, №8 | `organization_id, project_id, contour_code, schedule_status, currency, schedule_items_count, sum_planned_minor, sum_paid_minor, sum_receivables_minor, sum_overdue_minor` | — |
| `marketing_readonly.v_barter_and_compensation_status` | №5, №6, №7 | `organization_id, project_id, barter_deals_count, contract_barter_minor, contracted_area_m2_x100, barter_realization_status, resettlement_compensation_status` | Таблица реализации бартера (`UNVERIFIED_MISSING_BARTER_REALIZATION_LEDGER`), схема переселения (`UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED`) |
| `marketing_readonly.v_fx_and_attribution_summary` | №9, №10, №11 | `organization_id, project_id, sales_source, attribution_channel_group, currency, active_deals_count, sum_attributed_contract_minor, roi_status` | Себестоимость для ROI отсутствует (`N/A_MISSING_VERIFIED_COST_DATA`) |

---

## 3. Backend-адаптер `ProductionFinancialReadOnlyAdapter`

Файл: `server/src/modules/marketing/analytics/productionFinancialReadOnly.adapter.js`.
- Переменная подключения: `MARKETING_PROD_READONLY_DATABASE_URL` (по умолчанию адаптер отключён: `MARKETING_PROD_FINANCE_ADAPTER_ENABLED=false`).
- Жёсткая проверка URI до открытия сокета (`validateProductionReadOnlyDbUrl`): разрешена исключительно роль `tozon_marketing_readonly` и целевой проект `yeslzrrcwgcqfxhgbrqk`; `postgres`, `service_role`, `supabase_admin`, `POPUTKI.ONLINE` и `sslmode=disable` блокируются fail-closed.
- Фиксированный белый список из 6 параметризованных запросов (`ALLOWED_READONLY_QUERIES`), `BEGIN TRANSACTION READ ONLY`, `statement_timeout = 5000ms`, rate limit (`30/мин`), очистка секретов/ПДн из ошибок, отсутствие автопереключения на `postgres`/`service_role`.
