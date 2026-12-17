# M05.4.2 — План финансовой сверки и матрица формул (PREPARATION)

**Дата:** `17.12.2026` · **Ветка:** `feat/ai-marketing` · **Статус:** **`PREPARATION_READY / PRODUCTION_BLOCKED`**  
*(Подготовлено исключительно в Marketing Sandbox; новые запросы к Production не выполнялись, миграция `092` не применялась.)*

---

## 1. Подтверждённое разделение проектов и финансовых контуров (НЕ объединять)

| Параметр | Контур А/Б (`CONTOUR_AB`) | Контур В/Г (`CONTOUR_VG`) |
|---|---|---|
| **Project ID** | `3` | `4` |
| **Название ЖК** | `ЖК TOZON PLAZA` | `ЖК ТОЗОН ПЛАЗА - 2` |
| **Застройщик / Организация** | `ООО «Тозон»` (`organization_id = 1`) | `ООО «Тозон»` (`organization_id = 1`) |
| **Базовая валюта** | `USD` (`100 minor = 1.00 USD`) | `USD` (`100 minor = 1.00 USD`) |
| **Статус проекта** | Активен | Активен |
| **Идентификатор кассы В/Г** | Исключена | `9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2` (`TOZON_PLAZA_2_CASH`) |

> **Инвариант изоляции:** финансовые контуры `CONTOUR_AB` (`project_id = 3`) и `CONTOUR_VG` (`project_id = 4`) рассчитываются, сверяются и отображаются строго раздельно. Перемещения между кассами (`cash_transfers`, `INTERNAL_CASH_TRANSFER`) и другие проекты (в т.ч. `POPUTKI.ONLINE`) полностью исключены.

---

## 2. Матрица финансовых формул и источников данных (все расчёты в integer minor units)

| № | Показатель | Формула расчёта | Источник данных (`marketing_readonly`) | Правила исключения и граничные случаи |
|---|---|---|---|---|
| 1 | **Договорная стоимость проданных квартир (`Active Contract Value`)** | `SUM(final_price_minor)` где `final_price_minor = base_price_minor - discount_minor` | `v_commercial_deals_summary` | Только `is_active_commercial = TRUE` (исключены `CANCELLED`, `TERMINATED`, `cancelled_at IS NOT NULL` и 100%-компенсационные квартиры). Не является `Cash Collected` и не является `Recognized Revenue` |
| 2 | **Фактические денежные поступления (`Cash Collected`)** | `SUM(active_cash_payments_minor) - SUM(refunds_minor)` | `v_cash_collected_summary` | Исключены: `status = 'VOIDED'`, `voided_at IS NOT NULL`, `transfer_id IS NOT NULL`, `conversion_id IS NOT NULL`, `INTERNAL_CASH_TRANSFER` и неденежный бартер |
| 3 | **Дебиторская задолженность (`Receivables`)** | `SUM(GREATEST(amount_minor - paid_amount_minor, 0))` по активным договорам | `v_receivables_and_schedules` | Только активные договоры (`status NOT IN ('CANCELLED','TERMINATED')`). Отрицательные переплаты не уменьшают ДЗ других договоров |
| 4 | **Просроченная задолженность (`Overdue Debt`)** | `SUM(GREATEST(amount_minor - paid_amount_minor, 0))` при `due_date < CURRENT_DATE` | `v_receivables_and_schedules` | Подмножество `Receivables` (`Overdue <= Receivables` всегда!) |
| 5 | **Бартер и его реализация (`Barter Offset & Realization`)** | Контрактный зачёт: `SUM(barter_amount_minor)`; реализация: `realized_cash_minor`, финансовый результат: `realized_cash_minor - contract_barter_minor` (напр., `100k → 85k ⇒ cash 85k, loss -15k`) | `v_barter_and_compensation_status` (`barter_realization_status = UNVERIFIED_MISSING_BARTER_REALIZATION_LEDGER`) | До фактической продажи имущества бартер **не включается** в `Cash Collected`. В M05.4.2 проверяется отсутствие двойного вычитания бартера из ДЗ |
| 6 | **Компенсации и переселение (`Relocation & Compensation`)** | Компенсационная площадь (`compensated_m2`): `0` коммерческой выручки; доплачиваемая площадь (`paid_extra_m2`): входит в коммерческий договор | `v_barter_and_compensation_status` (`resettlement_compensation_status = UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED`) | 100%-компенсационные квартиры исключаются из знаменателя `CAC` и из `Active Contract Value` |
| 7 | **Исторические платежи и курсы валют (`Historical FX`)** | Приоритет 4 уровней: `1. PAYMENT_TRANSACTION_FX (payments.exchange_rate) → 2. CRM_INTERNAL_RATE → 3. NBT_OFFICIAL → 4. MISSING_FX_RATE` | `v_cash_collected_summary` + `mkt_fx_rate_snapshots` | Подстановка текущего курса для исторических операций **категорически запрещена** |
| 8 | **CAC (стоимость привлечения покупателя)** | `Ad Spend (paid) / уникальные покупатели с активными коммерческими договорами (атрибутированные к платной рекламе)` | `v_fx_and_attribution_summary` + Meta `ads_read` | При `buyers = 0` выводится `N/A` (не `0`). Расторжения, органика и 100%-компенсации исключены |
| 9 | **ROAS (3 раздельных показателя)** | 1) `Contract Value / Ad Spend`; 2) `Cash Collected / Ad Spend`; 3) `Recognized Revenue / Ad Spend` (только по атрибутированной платной рекламе `PAID_META`) | `v_fx_and_attribution_summary` + `v_cash_collected_summary` + Meta `ads_read` | При `Ad Spend = 0` выводится `N/A`. Органические/неатрибутированные продажи (`ORGANIC_OR_DIRECT`, `UNATTRIBUTED`) **не относятся** к платной рекламе |
| 10 | **ROI (рентабельность инвестиций)** | `(Net Profit - Ad Spend) / Ad Spend` где `Net Profit = Recognized Revenue - Verified Cost` | `v_fx_and_attribution_summary` (`roi_status = N/A_MISSING_VERIFIED_COST_DATA`) | При отсутствии подтверждённой себестоимости строительства строго **`N/A`** |

---

## 3. Методика проверки предварительных расхождений Production Baseline (`233 203,36 USD`)

> [!IMPORTANT]
> Предварительная арифметическая разница **`233 203,36 USD`** (`227 792,10 USD` в А/Б + `5 411,26 USD` в В/Г) **НЕ считается доказанной ошибкой бухгалтерского учёта**. Это диагностический контрольный ориентир для пошаговой декомпозиции в M05.4.2.

### Пошаговый алгоритм декомпозиции (после активации `marketing_readonly` в M05.4.1D)

1. **Проверка контура А/Б (`project_id = 3`, разница `$227 792,10`):**
   - **Гипотеза H1 (Сделки без графика платежей):** проверить сумму `final_price_minor` по активным договорам (`FULL_PAYMENT` / `RESERVED`), у которых `0` строк в `deal_payment_schedules`.
   - **Гипотеза H2 (Исторические платежи / начальные остатки):** сравнить `SUM(deal_payment_schedules.paid_amount_minor)` с `SUM(active payments.amount_minor)` — разница покажет оплаты, занесённые как начальный остаток графика без отдельного ПКО в `payments`.
   - **Гипотеза H3 (Исключение двойного учёта бартера `$37 824,00`):** для 3 бартерных сделок проверить формулу графика (`SUM(schedule.amount_minor) == final_price_minor - barter_amount_minor` или `paid_amount_minor` включает бартер). Если бартер уже вычтен из графика, вычитание его повторно в сводном балансе создало бы искусственное смещение.
   - **Гипотеза H4 (Компенсации, переселение и удержания):** проверить наличие сделок переселения/компенсации и возвратов/удержаний (`refund_amount_minor`, `retained_amount_minor`).
2. **Проверка контура В/Г (`project_id = 4`, `$0` ПКО и разница `$5 411,26`):**
   - Проверить причину `active_pko_cnt = 0` при `active_deals_cnt = 3`, `active_contract_value = $100 888,00` и `receivables = $95 476,74`:
     - поступили ли оплаты (`$5 411,26`) в кассу `TOZON_PLAZA_2_CASH` (`9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2`) без `deal_id` или со статусом/типом операции, исключённым фильтром;
     - либо сумма `$5 411,26` отражена как `paid_amount_minor` в графике (например, стартовый взнос/перенос).
3. **Контроль изоляции других ЖК:** подтвердить, что ни один договор и ни один ПКО проектов, отличных от `3` и `4`, не попадают в контуры `CONTOUR_AB` и `CONTOUR_VG`.
