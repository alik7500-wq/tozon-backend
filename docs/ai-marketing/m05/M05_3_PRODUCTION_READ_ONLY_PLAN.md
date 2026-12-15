# M05.3 — План согласуемых Read-Only запросов к Production CRM (для будущего этапа M05.4)

**Дата:** `16.12.2026` · **Статус:** **`NOT_EXECUTED_AWAITING_OWNER_APPROVAL`**  
*(Ни один из перечисленных запросов в M05.3 НЕ выполнялся. Все запросы ниже строго агрегированные `SELECT`, без чтения ПДн покупателей — без ФИО, телефонов, паспортов и email.)*

---

## Список read-only запросов для согласования с владельцем перед M05.4

1. **Проверка фактического списка проектов и корпусов (включая А/Б и В/Г для TOZON PLAZA):**
   ```sql
   SELECT p.id AS project_id, p.name, p.code, p.currency, b.id AS building_id, b.code AS building_code
   FROM public.projects p
   LEFT JOIN public.buildings b ON b.project_id = p.id AND b.archived_at IS NULL
   WHERE p.archived_at IS NULL
   ORDER BY p.id, b.sort_order;
   ```
2. **Проверка структуры и наличия таблиц переселения / реализации бартера / касс:**
   ```sql
   SELECT table_name
   FROM information_schema.tables
   WHERE table_schema = 'public'
     AND (table_name ILIKE '%barter%' OR table_name ILIKE '%resettle%' OR table_name ILIKE '%cash%' OR table_name ILIKE '%fx%' OR table_name ILIKE '%rate%')
   ORDER BY table_name;
   ```
3. **Агрегированная сверка статусов и типов сделок по ЖК (ZERO PII):**
   ```sql
   SELECT b.project_id, d.status, d.payment_type, d.currency,
          COUNT(*)::int AS deals_cnt,
          SUM(d.final_price_minor)::bigint AS sum_final_minor,
          SUM(COALESCE(d.barter_amount_minor, 0))::bigint AS sum_barter_minor
   FROM public.deals d
   JOIN public.units u ON u.id = d.unit_id
   JOIN public.floors f ON f.id = u.floor_id
   JOIN public.sections s ON s.id = f.section_id
   JOIN public.buildings b ON b.id = s.building_id
   GROUP BY b.project_id, d.status, d.payment_type, d.currency
   ORDER BY b.project_id, d.status;
   ```
4. **Агрегированная сверка платежей и внутренних перемещений касс (ZERO PII):**
   ```sql
   SELECT COUNT(*)::int AS payments_cnt, SUM(amount_minor)::bigint AS sum_payments_minor
   FROM public.payments;
   SELECT status, COUNT(*)::int AS transfers_cnt, SUM(amount_minor)::bigint AS sum_transfers_minor
   FROM public.cash_transfers
   GROUP BY status;
   ```
