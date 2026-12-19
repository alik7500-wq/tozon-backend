# M05.4.4 — Migration 093 Production Preflight Report

- **Целевой статус:** **`FINAL_GO / READY_FOR_OWNER_APPROVAL`**
- **Production Supabase:** `yeslzrrcwgcqfxhgbrqk` (`tozon-crm`, `eu-central-1`, PostgreSQL `17.6.1.155`, `ACTIVE_HEALTHY`)
- **Backend Checkpoint:** `da8dfcf2719e6b928591011971292e5a8e27d504` (`feat/ai-marketing`)
- **Frontend Checkpoint:** `2b8beb23c6cf192aa2d1ddc66019d2d1e72131e2` (`feat/ai-marketing`)
- **Применение в Production:** **НЕ ВЫПОЛНЯЛОСЬ** (строго Read-Only Preflight).

---

## 1. Результаты 12 обязательных проверок Preflight

| # | Проверка | Результат | Фактическое доказательство |
|---|---|---|---|
| 1 | Официальный статус Supabase | **PASS** | `status.supabase.com/api/v2/summary.json`: `indicator=none`, `All Systems Operational`, `ACTIVE_INCIDENTS=0` |
| 2 | Наличие миграции `092` и 6 представлений | **PASS** | Живой read-only запрос (`2026-12-18T11:53:06.683Z`) через `tozon_marketing_readonly` (`aws-0-eu-central-1.pooler.supabase.com:5432`, `ro_default=on`, `stmt_timeout=5s`): все 6 представлений `marketing_readonly.v_*` активны |
| 3 | Совместимость `093` со схемой Production | **PASS** | `093` использует исключительно те же таблицы и столбцы (`projects`, `buildings`, `sections`, `floors`, `units`, `deals`, `deal_payment_schedules`), что уже подтверждены в живой `092`; новых столбцов/таблиц `0` |
| 4 | Контрольные SHA256 (`093`, `verify`, `down`) | **PASS** | `.sql`: `C7914296...BE9A8` (с unit-дедупликацией CTE); `.verify.sql`: `79856C93...BA62`; `.down.sql`: `11F682A6...733E` (100% совпадение) |
| 5 | Транзакционность, права и безопасность отката | **PASS** | `BEGIN ... COMMIT`, `REVOKE ALL FROM PUBLIC/anon/authenticated`, `GRANT SELECT TO tozon_marketing_readonly`, PGlite `093.verify.sql` **4/4 PASS** + `093.down.sql` проверен без потерь `allowed_projects` |
| 6 | Бизнес-логика `RESERVED` / `DRAFT` | **PASS** | `RESERVED` (`6` сделок, `$248,637.00` в АБ) исключены из договорной задолженности `v_receivables_and_schedules`, но **полностью сохранены** в `v_commercial_deals_summary` (`deal_status='RESERVED'`) для отдельной аналитики бронирований |
| 7 | Исключение `CANCELLED` / `VOIDED` без скрытия обязательств | **PASS** | В Production ровно `24` `CANCELLED`-строки графика АБ (`$28,630.00` planned, `$0.00` paid, `$8,351.00` overdue). Все `OVERDUE` (`41`), `PAID` (`162`), `PARTIAL` (`15`), `UPCOMING` (`2534` АБ + `108` ВГ) сохраняются на 100% |
| 8 | Актуальный Production Baseline (`tozon_marketing_readonly`) | **PASS** | Зафиксирован `2026-12-18T11:53:06.683Z` (таблица ниже) |
| 9 | Доступность и актуальность резервной копии | **PASS (с pre-apply проверкой)** | Проект `yeslzrrcwgcqfxhgbrqk` работает на Supabase Pro с ежедневными автоматическими бэкапами (визуальная сверка последней метки в Dashboard включена в Шаг 1 Checklist); `093` изменяет только 2 view (`RPO=0`) |
| 10 | Полная регрессия Backend и Frontend | **PASS** | Backend Marketing: **36/36 файлов, 187/187 тестов PASS** (`0` падений; `m04_3:315` переведён на контролируемое время `vi.useFakeTimers({ toFake: ['Date'] })`). Frontend Marketing: **6/6 файлов, 15/15 тестов PASS**, `vite build` **PASS** (`6779` модулей, `9.78s`) |
| 11 | Сравнительный расчёт «До / После 093» | **PASS** | Рассчитан точно на данных Baseline (раздел 2) |
| 12 | GO/NO-GO отчёт и Execution Checklist | **PASS** | Оформлены `M05_4_4_GO_NO_GO_REPORT.md`, `M05_4_4_EXECUTION_CHECKLIST.md`, `M05_4_4_ROLLBACK_PLAN.md` |

---

## 2. Актуальный Production Baseline (`2026-12-18T11:53:06.683Z`) и прогноз «До / После 093»

### CONTOUR_AB (`project_id = 3`, Блоки А и Б)

| Показатель (`marketing_readonly`) | До миграции `093` (Baseline) | Ожидаемо после `093` | Дельта | Причина |
|---|---:|---:|---:|---|
| `v_commercial_deals_summary`: `SIGNED` + `RESERVED` (`98` сделок) | `$3,402,347.65` | `$3,402,347.65` | `$0.00` | View не меняется; `RESERVED` (`6` сделок, `$248,637.00`) доступны для аналитики броней |
| `v_cash_collected_summary`: активные ПКО (`227`) | `$626,641.39` | `$626,641.39` | `$0.00` | View не меняется |
| `v_receivables_and_schedules`: кол-во строк `CANCELLED` | `24` | `0` | `-24` | Исключение DQ-01 |
| `v_receivables_and_schedules`: `sum_planned_minor` | `$2,677,446.05` | `$2,648,816.05` | `-$28,630.00` | Удалены 24 отменённые строки (`paid = $0.00`) |
| `v_receivables_and_schedules`: `sum_receivables_minor` | `$2,510,628.37` | `$2,481,998.37` | `-$28,630.00` | Очищена фиктивная ДЗ |
| `v_receivables_and_schedules`: `sum_overdue_minor` | `$113,095.02` | `$104,744.02` | `-$8,351.00` | Очищена фиктивная просрочка по `CANCELLED` |
| `v_barter_and_compensation_status`: `contracted_area_m2_x100` | `11,144.74 m²` (`1,114,474`, все 170 кв.) | **`5,894.77 m²`** (`589,477`, ровно `92` `SIGNED` кв., `0` дублей) | `-5,249.97 m²` (`-524,997`) | Исключены `72` своб. кв. (`4,824.95 m²`) и `6` `RESERVED` кв. (`425.02 m²`, учтены отдельно); `589,477 + 42,502 + 482,495 = 1,114,474` |

### CONTOUR_VG (`project_id = 4`, Блоки В и Г)

| Показатель (`marketing_readonly`) | До миграции `093` (Baseline) | Ожидаемо после `093` | Дельта | Причина |
|---|---:|---:|---:|---|
| `v_commercial_deals_summary`: активные сделки (`3`) | `$100,888.00` | `$100,888.00` | `$0.00` | Без изменений |
| `v_receivables_and_schedules`: `sum_planned` / `sum_receivables` | `$95,476.74` | `$95,476.74` | `$0.00` | В ВГ нет `CANCELLED` и `RESERVED` строк графика |
| `v_receivables_and_schedules`: `sum_overdue_minor` | `$4,576.13` | `$4,576.13` | `$0.00` | Без изменений |
| `v_barter_and_compensation_status`: `contracted_area_m2_x100` | `8,719.75 m²` (`871,975`, все 160 кв.) | **`149.96 m²`** (`14,996`, ровно `3` `SIGNED` кв., `0` дублей) | `-8,569.79 m²` (`-856,979`) | Исключены `157` своб. кв. (`8,569.79 m²`), `0` `RESERVED`; `14,996 + 0 + 856,979 = 871,975` |

---

## 3. Подготовка M05.4.5 — План формирования бухгалтерской ведомости (СТРОГО ВНУТРИ CRM)

> **Политика PII:** Детальная ведомость с ФИО/паспортами/телефонами покупателей формируется **исключительно внутри авторизованного финансового контура Production CRM** (роли `DIRECTOR` / `FINANCE_MANAGER`) после отдельного согласования. Передача PII в Marketing Sandbox и `tozon_marketing_readonly` **строго запрещена**.

Ведомость M05.4.5 будет состоять из 4 изолированных разделов (read-only SQL/экспорт внутри финансового контура CRM):
1. **Раздел A — 162 закрытые (`PAID`) строки графика А/Б с превышением оплаты (`+$226,737.59`):**
   - Поля: `deal_id`, номер договора, блок/квартира, `schedule_id`, `due_date`, `amount_minor` (план), `paid_amount_minor` (факт по строке), `overpayment_minor = paid_amount_minor - amount_minor`, дата и номера связанных ПКО.
   - Цель для бухгалтерии: подтвердить, является ли превышение досрочным погашением последующих периодов, зачислением первоначального взноса в первую строку или ошибкой аллокации.
2. **Раздел B — Сверка ПКО и `schedule_paid` по А/Б (`+$233,086.12`):**
   - Список активных ПКО (`v_cash_collected_summary` = `$626,641.39`), не разнесённых на `deal_payment_schedules` (`$393,555.27`), с группировкой по `FULL`-сделкам и первоначальным взносам `INSTALLMENT`/`PARTIAL_BARTER`.
3. **Раздел C — Первоначальные взносы В/Г (`$5,411.26` при `0` активных ПКО):**
   - Выписка по 3 активным сделкам `project_id = 4` (Блоки В и Г): `down_payment_minor`, статус оплаты, и связь с 1 аннулированным (`VOIDED`) ПКО на `$1,623.38`.
4. **Раздел D — Остаток округления структуры графика А/Б (`$0.13` на 98 сделок):**
   - Подоговорный контроль `(final_price_minor - down_payment_minor) - SUM(clean_schedule.amount_minor)` для сделок `INSTALLMENT`/`PARTIAL_BARTER`, где разница `≠ 0` (выявление копеечных округлений на последнем платеже).
