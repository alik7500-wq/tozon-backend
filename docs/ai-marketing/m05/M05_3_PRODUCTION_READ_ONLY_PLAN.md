# M05.4 — План безопасной Read-Only сверки реальных финансовых данных TOZON CRM

**Дата обновления:** `17.12.2026` (M05.3.2)  
**Статус:** **`NOT_EXECUTED_AWAITING_OWNER_APPROVAL`**  
**Ограничение:** Ни один запрос из этого документа **НЕ выполнялся**. Запуск любых запросов к Production CRM (`yeslzrrcwgcqfxhgbrqk`) разрешён **исключительно** после отдельного письменного утверждения владельца на этапе M05.4.

---

## 1. Режим доступа, безопасность и лимиты выполнения

1. **Строго Read-Only транзакция:** каждый запрос выполняется внутри:
   ```sql
   BEGIN TRANSACTION READ ONLY;
   SET LOCAL statement_timeout = '5000ms';
   SET LOCAL lock_timeout = '1000ms';
   -- <агрегированный SELECT>
   COMMIT;
   ```
2. **Zero-PII политика:** запрещено выбирать `full_name`, `phone`, `email`, `passport_*`, `address`, `comment` клиентов. В выборках допускаются только агрегаты (`COUNT`, `SUM`, `MIN`, `MAX`), `project_id`, `building_id`, коды статусов, типы оплат, валюты и даты.
3. **Лимиты объёма:** не более `1000` строк на любой диагностический запрос (`LIMIT 1000`), отсутствие `SELECT *`, отсутствие DDL/DML/триггеров/функций.
4. **Изоляция контуров:** исключать `POPUTKI.ONLINE` и архивные проекты (`archived_at IS NOT NULL`), строго разделять контуры `TOZON PLAZA` (корпуса `А/Б` vs `В/Г`).

---

## 2. Конкретные Read-Only запросы по 11 финансовым направлениям

### 2.1. Структура ЖК, корпусов и независимость финансовых контуров А/Б и В/Г
```sql
SELECT p.id AS project_id, p.code AS project_code, p.name AS project_name, p.currency,
       b.id AS building_id, b.code AS building_code, b.name AS building_name,
       COUNT(u.id)::int AS units_cnt
FROM public.projects p
LEFT JOIN public.buildings b ON b.project_id = p.id AND b.archived_at IS NULL
LEFT JOIN public.sections s ON s.building_id = b.id
LEFT JOIN public.floors f ON f.section_id = s.id
LEFT JOIN public.units u ON u.floor_id = f.id
WHERE p.archived_at IS NULL
GROUP BY p.id, p.code, p.name, p.currency, b.id, b.code, b.name
ORDER BY p.id, b.id
LIMIT 500;
```

### 2.2. Обнаружение таблиц бартера, переселения, касс и валютных курсов (schema discovery)
```sql
SELECT table_name,
       (SELECT COUNT(*)::int FROM information_schema.columns c
        WHERE c.table_schema = 'public' AND c.table_name = t.table_name) AS col_cnt
FROM information_schema.tables t
WHERE t.table_schema = 'public'
  AND (
    table_name ILIKE '%barter%'
    OR table_name ILIKE '%resettle%'
    OR table_name ILIKE '%compens%'
    OR table_name ILIKE '%cash%'
    OR table_name ILIKE '%fx%'
    OR table_name ILIKE '%rate%'
    OR table_name ILIKE '%cost%'
  )
ORDER BY table_name
LIMIT 200;
```

### 2.3. Коммерческие договоры, бартер и статусы (в разрезе ЖК и корпусов А/Б vs В/Г)
```sql
SELECT b.project_id, b.code AS building_code, d.status, d.payment_type, d.currency,
       COUNT(*)::int AS deals_cnt,
       SUM(COALESCE(d.list_price_minor, 0))::bigint AS sum_list_minor,
       SUM(COALESCE(d.discount_minor, 0))::bigint AS sum_discount_minor,
       SUM(COALESCE(d.final_price_minor, 0))::bigint AS sum_final_minor,
       SUM(COALESCE(d.barter_amount_minor, 0))::bigint AS sum_barter_minor,
       SUM(COALESCE(d.refund_amount_minor, 0))::bigint AS sum_refund_minor,
       SUM(COALESCE(d.retained_amount_minor, 0))::bigint AS sum_retained_minor
FROM public.deals d
JOIN public.units u ON u.id = d.unit_id
JOIN public.floors f ON f.id = u.floor_id
JOIN public.sections s ON s.id = f.section_id
JOIN public.buildings b ON b.id = s.building_id
GROUP BY b.project_id, b.code, d.status, d.payment_type, d.currency
ORDER BY b.project_id, b.code, d.status
LIMIT 500;
```

### 2.4. Фактические денежные поступления (ПКО) vs внутренние перемещения касс
```sql
-- 1) Фактические платежи по статусам, методам и валютам (без ПДн)
SELECT b.project_id, b.code AS building_code, p.status, p.payment_method, p.currency,
       COUNT(*)::int AS payments_cnt,
       SUM(p.amount_minor)::bigint AS sum_amount_minor
FROM public.payments p
JOIN public.deals d ON d.id = p.deal_id
JOIN public.units u ON u.id = d.unit_id
JOIN public.floors f ON f.id = u.floor_id
JOIN public.sections s ON s.id = f.section_id
JOIN public.buildings b ON b.id = s.building_id
GROUP BY b.project_id, b.code, p.status, p.payment_method, p.currency
ORDER BY b.project_id, b.code, p.status
LIMIT 500;

-- 2) Внутренние перемещения касс (ОБЯЗАТЕЛЬНО исключаются из Cash Collected)
SELECT status, currency, COUNT(*)::int AS transfers_cnt, SUM(amount_minor)::bigint AS sum_minor
FROM public.cash_transfers
GROUP BY status, currency
ORDER BY status
LIMIT 100;
```

### 2.5. Графики платежей, дебиторская и просроченная задолженность
```sql
SELECT b.project_id, b.code AS building_code, s_item.status,
       COUNT(*)::int AS items_cnt,
       SUM(s_item.amount_minor)::bigint AS sum_planned_minor,
       SUM(COALESCE(s_item.paid_amount_minor, 0))::bigint AS sum_paid_minor,
       SUM(GREATEST(s_item.amount_minor - COALESCE(s_item.paid_amount_minor, 0), 0))::bigint AS sum_unpaid_minor,
       SUM(CASE WHEN s_item.due_date < CURRENT_DATE
                THEN GREATEST(s_item.amount_minor - COALESCE(s_item.paid_amount_minor, 0), 0)
                ELSE 0 END)::bigint AS sum_overdue_minor
FROM public.deal_payment_schedules s_item
JOIN public.deals d ON d.id = s_item.deal_id
JOIN public.units u ON u.id = d.unit_id
JOIN public.floors f ON f.id = u.floor_id
JOIN public.sections s ON s.id = f.section_id
JOIN public.buildings b ON b.id = s.building_id
WHERE d.status IN ('RESERVED', 'CONTRACTED', 'ACTIVE')
GROUP BY b.project_id, b.code, s_item.status
ORDER BY b.project_id, b.code, s_item.status
LIMIT 500;
```

### 2.6. Переселение, компенсационные квартиры и разделение платной/компенсационной площади
```sql
-- Проверка распределения площадей и типов квартир/сделок (уточняется после запроса 2.2)
SELECT b.project_id, b.code AS building_code, u.status AS unit_status,
       COUNT(u.id)::int AS units_cnt,
       ROUND(SUM(COALESCE(u.area_sqm, 0))::numeric, 2) AS total_area_sqm
FROM public.units u
JOIN public.floors f ON f.id = u.floor_id
JOIN public.sections s ON s.id = f.section_id
JOIN public.buildings b ON b.id = s.building_id
GROUP BY b.project_id, b.code, u.status
ORDER BY b.project_id, b.code, u.status
LIMIT 500;
```
*(После подтверждения имени таблицы переселений из запроса `2.2` добавляется агрегатный `SELECT` по полям `compensated_area_sqm` vs `paid_extra_area_sqm` без ПДн.)*

### 2.7. Бартерные операции и финансовый результат реализации
- Из `deals` (`2.3`) фиксируется контрактный бартерный зачёт (`sum_barter_minor`).
- После запроса `2.2` проверяется наличие таблицы реализации бартерного имущества; при её отсутствии (статус `MISSING`) **запрещается** учитывать бартер в `Cash Collected` — он отображается строго в отдельной строке `Barter Offset`, а финансовый результат реализации (`realized_cash - contract_barter_value`) фиксируется как `UNVERIFIED_MISSING_REALIZATION_LEDGER` до появления учёта в CRM.

### 2.8. Исторические валютные курсы (USD ↔ TJS)
- Проверяются поля валюты и курса на уровне `payments` (1-й приоритет: `PAYMENT_TRANSACTION_FX`) и наличие внутренней таблицы курсов CRM из `2.2` (2-й приоритет: `CRM_INTERNAL_RATE`).
- При отсутствии курса на дату операции подстановка текущего курса **запрещена** — операция помечается `MISSING_FX_RATE` и выносится в блок Data Quality.

### 2.9. Атрибуция маркетинговых продаж, CAC, ROAS и ROI
```sql
SELECT b.project_id, COALESCE(d.sales_source, 'UNKNOWN') AS sales_source,
       COUNT(*)::int AS deals_cnt,
       SUM(COALESCE(d.final_price_minor, 0))::bigint AS sum_final_minor
FROM public.deals d
JOIN public.units u ON u.id = d.unit_id
JOIN public.floors f ON f.id = u.floor_id
JOIN public.sections s ON s.id = f.section_id
JOIN public.buildings b ON b.id = s.building_id
WHERE d.status NOT IN ('CANCELLED', 'TERMINATED')
GROUP BY b.project_id, COALESCE(d.sales_source, 'UNKNOWN')
ORDER BY b.project_id, deals_cnt DESC
LIMIT 300;
```
- **CAC:** `Ad Spend / уникальные покупатели с активными/завершёнными коммерческими договорами` (исключая расторжения и 100%-компенсационные квартиры).
- **ROAS:** строго три раздельных показателя (`Contract Value / Ad Spend`, `Cash Collected / Ad Spend`, `Recognized Revenue / Ad Spend`); бартер и внутренние перемещения исключены из Cash ROAS.
- **ROI:** остаётся строго **`N/A`** (`MISSING_VERIFIED_COST_AND_PROFIT_DATA`), пока в CRM не подтверждена верифицированная себестоимость строительства по ЖК/корпусу.

---

## 3. Методика сверки M05.4 (Reconciliation Gate)

1. **Допуск расхождений:** `0` minor units (`0.00 USD / 0.00 TJS`) между агрегатами CRM и расчётом `financialAnalytics.service.js` для всех верифицированных источников.
2. **Порядок сверки:**
   - Этап 1: Схема и контуры (`2.1`, `2.2`) → подтверждение `AB` vs `VG`, бартера, переселения и FX.
   - Этап 2: Сверка портфеля договоров и графиков (`2.3`, `2.5`) по ЖК и корпусам.
   - Этап 3: Сверка кассы (ПКО − возвраты − `cash_transfers` − бартер) (`2.4`).
   - Этап 4: Сверка атрибуции, `CPL`, `CAC`, `ROAS` и контроль `ROI = N/A` (`2.9` + Meta `ads_read`).
3. **Критерий закрытия M05.4:** 0 неразрешённых расхождений по верифицированным показателям, явный реестр `MISSING/UNVERIFIED` источников и письменное одобрение владельца.
