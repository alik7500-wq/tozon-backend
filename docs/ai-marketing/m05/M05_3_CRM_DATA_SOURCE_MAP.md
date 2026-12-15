# M05.3 — Фактическая карта финансовых источников TOZON CRM (CRM Data Source Map)

**Дата:** `16.12.2026` · **Источник аудита:** строго локальные миграции `D:\tozon-crm-marketing\server\src\db\migrations\001–091` (Production DB `yeslzrrcwgcqfxhgbrqk` **НЕ читалась**).

---

## 1. Фактические таблицы и поля TOZON CRM

| Домен | Таблица в CRM | Подтверждённые поля (из локальных миграций) | Статус |
|---|---|---|---|
| **Проекты / ЖК** | `projects` (`001`) | `id, name, code, developer_name, address, currency, archived_at` | **VERIFIED** |
| **Иерархия и квартиры** | `buildings`, `sections`, `floors`, `layout_types`, `units` (`002`) | `project_id, building_id, floor_id, unit_number, rooms, area_m2_x100, price_per_m2_minor, manual_total_price_minor, status` | **VERIFIED** |
| **Лиды и клиенты** | `leads` (`003`), `contacts` (`075–078`) | `id, full_name, phone, source, status, responsible_user_id, created_at, archived_at` | **VERIFIED** |
| **Сделки / Договоры / ПВ / Скидки / Расторжения / Бартер** | `deals` (`003`, `005`, `019`, `037`, `055`, `20261022125226`) | `id, contract_number, lead_id, unit_id, status, payment_type, currency, base_price_minor, discount_minor, final_price_minor, down_payment_minor, installment_months, deal_date, signed_at, cancelled_at, cancellation_reason, barter_description, barter_amount_minor, paid_at_termination_minor, refund_amount_minor, retained_amount_minor, refund_expense_id, sales_source, vehicle_details` | **VERIFIED** |
| **Графики погашения** | `deal_payment_schedules` (`003`, `030`) | `id, deal_id, payment_number, due_date, amount_minor, paid_amount_minor, status` | **VERIFIED** |
| **Платежи и ПКО** | `payments` (`006`, `017`, `018`, `032`, `034`) | `id, deal_id, schedule_id, amount_minor, payment_date, method, reference, comment, cash_desk_id` | **VERIFIED** |
| **Внутренние перемещения касс** | `cash_transfers` (`014`, `042`) | `id, operation_type, source_cash_desk_id, destination_cash_desk_id, currency, amount_minor, amount_tjs, amount_usd, exchange_rate, status` (**исключать из консолидированного Cash!**) | **VERIFIED** |
| **Расходы и возвраты (РКО)** | `expenses` (`011`, `014`) | `cash_desk_id, deal_id` + связь с `deals.refund_expense_id` | **VERIFIED** |
| **Планы продаж** | `sales_plans`, `sales_plan_audit_logs` (`044`, `045`) | `period, scope_type, project_id, building_id, target_deals_count, target_volume_minor, currency, status` | **VERIFIED** |
| **История источников и комиссии** | `deal_source_history`, `marketing_partners`, `marketing_commissions` (`055–059`) | `deal_id, old_source, new_source, partner_id, calculated_amount_minor, approved_amount_minor, paid_amount_minor, status` | **VERIFIED** |
| **Проектные права** | `user_project_access` (`066`) | `user_id, project_id, can_view` | **VERIFIED** |
| **Реализация бартерного имущества** | — *(отдельной таблицы в миграциях 001–091 нет)* | В `deals` есть только `barter_amount_minor`, `barter_description`, `vehicle_details`; факт продажи авто (100k → 85k) в локальных DDL не выделен | **MISSING** |
| **Переселение и компенсационные квартиры** | — *(явных колонок `compensation_area_m2` / `paid_area_m2` в локальных DDL нет)* | В клиенте существует раздел `ResettlementsPage`, но SQL-таблица переселения требует проверки в Production схеме | **UNVERIFIED** |
| **Блоки А/Б и В/Г (TOZON PLAZA)** | `buildings.code` + `cash_desk_id` | Явного столбца `accounting_scope` в локальных DDL нет; требуется сверка фактических кодов корпусов и касс в Production | **UNVERIFIED** |
| **Себестоимость строительства (ROI)** | — | Отсутствует в схеме CRM (`ROI = N/A`) | **MISSING** |
