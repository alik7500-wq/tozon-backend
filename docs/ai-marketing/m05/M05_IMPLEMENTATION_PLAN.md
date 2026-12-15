# M05 — Marketing Analytics, Sales Attribution & Unit Economics (Technical Implementation Plan)

**Дата:** `16.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Статус:** **`READY_FOR_OWNER_APPROVAL`** *(Реализация M05 НЕ начата; старт только после отдельного разрешения владельца.)*

---

## 1. Бизнес-цель M05

Построить сквозную управленческую аналитику и юнит-экономику маркетинга по жилым комплексам TOZON (пилот — **TOZON PLAZA**), объединяющую:
- фактические рекламные расходы из **Meta Marketing API** (`M01–M02`);
- сквозную цепочку **Заявка → Лид CRM → Встреча → Бронирование → Договор → Фактические денежные поступления → Задолженность** (`M04` + ядро TOZON CRM).

---

## 2. Ключевой финансовый принцип — строгое разделение трёх денежных метрик

В строительном бизнесе с рассрочкой на 36–40 месяцев смешивать стоимость договора и реальные деньги в кассе категорически запрещено. В M05 **всегда рассчитываются и отображаются раздельно** три независимых показателя (в целочисленных minor units на backend, без JS float-ошибок):

| Показатель | Англ. код | Источник истины (CRM) | Что показывает руководителю |
|---|---|---|---|
| **1. Плановая стоимость заключённых договоров** | `CONTRACT_VALUE` (`booked_contract_value_minor`) | `deals.final_price` по сделкам со статусом `CONTRACTED` / `COMPLETED` | Объём подписанных продаж (портфель договоров), привлечённых рекламой |
| **2. Признанная выручка** | `RECOGNIZED_REVENUE` (`recognized_revenue_minor`) | Сумма по завершённым сделкам (`COMPLETED`) и/или признанным этапам согласно учётной политике застройщика | Учётный финансовый результат (не смешивать с преддоговорными бронями и неоплаченной рассрочкой) |
| **3. Фактически полученные денежные средства** | `CASH_COLLECTED` (`cash_collected_minor`) | `SUM(payments.amount)` по подтверждённым платежам (`status = 'POSTED'`, за вычетом `REVERSED`) | Реальный денежный поток (Cash-in), поступивший в кассу/банк от клиентов |

Дополнительно по тем же сделкам рассчитывается:
- **Задолженность покупателей (`OVERDUE_DEBT` + `REMAINING_RECEIVABLES`):**
  - `remaining_receivables_minor = contract_value_minor - cash_collected_minor`;
  - `overdue_debt_minor` — сумма просроченных плановых платежей графика (`payment_schedule` со статусом `OVERDUE` / `PARTIALLY_PAID` с прошедшей датой платежа).

---

## 3. Матрица расчёта маркетинговых и коммерческих KPI (строго на Backend)

Все коэффициенты рассчитываются **из агрегированных сумм за выбранный период** (никогда не усреднять готовые коэффициенты). При знаменателе `= 0` возвращать `null` (в UI отображать `«—»`, не `0` и не `Infinity`):

1. **Рекламные расходы (`ad_spend`):** из `MetaMarketingPlatformAdapter` за период (с сохранением валюты рекламного аккаунта USD и явным курсом пересчёта только при наличии подтверждённого серверного курса, без молчаливой конвертации).
2. **CPL (стоимость лида):** `ad_spend / qualified_crm_leads` (с раздельным показом `Meta Reported Leads` и `Verified CRM Leads`, без автоматического засчитывания сообщений в Instagram как лидов).
3. **CAC (стоимость привлечения покупателя):** `ad_spend / contracted_buyers_count` (количество уникальных покупателей с заключённым договором `CONTRACTED` / `COMPLETED`).
4. **Конверсия по этапам воронки продаж:**
   - `Lead → Contacted → Qualified → Meeting/Showing → Reserved → Contracted → Paid (First Payment)`
   - Шаговая конверсия (`stage_n / stage_{n-1}`) и сквозная конверсия (`Contracted / Total Leads`).
5. **ROAS (окупаемость рекламных расходов) — два раздельных показателя:**
   - **Contract ROAS (по договорам):** `contract_value / ad_spend`;
   - **Cash ROAS (по реальным деньгам в кассе):** `cash_collected / ad_spend`.
6. **ROI (рентабельность маркетинговых инвестиций):**
   - `Cash ROI = (cash_collected - ad_spend) / ad_spend * 100%` (базовый консервативный показатель) и `Contract ROI` (с явной маркировкой, что не учитывает себестоимость строительства — без маржинальной себестоимости не называть «чистой прибылью»).
7. **Эффективность рекламных кампаний по ЖК:** разрез `Project (ЖК) → Campaign → Ad Set → Ad → Form` с атрибуцией **First-Touch** и **Last-Touch** (из `mkt_lead_touchpoints` / `mkt_deal_attributions`, без двойного учёта одной сделки в двух кампаниях).

---

## 4. Жёсткое исключение тестовых и синтетических лидов из коммерческой аналитики

Обязательное правило на уровне SQL и Service Layer:
- В таблице лидов/атрибуции (и в `mkt_sandbox_leads` / будущей Production-интеграции) ввести явный флаг/фильтр **`is_test_lead = FALSE`** (и исключать:
  - все заявки из тестовых форм (`TOZON PLAZA — CRM Integration Test`, `form_id = '1097543083291122'`);
  - все заявки с Meta dummy placeholders (`<test lead: dummy data...>`), синтетическими номерами (`+992920000...`, `test@fb.com`);
  - все записи из изолированного Sandbox `sxhbruwgjaeoritzpmkh`).
- В API-ответах M05 возвращать метаданные `excludedTestLeadsCount` для полной прозрачности аудита.

---

## 5. Архитектура реализации M05 (Sandbox-first, слоистая модель)

- **Слой БД (только Sandbox / локальный PGlite до отдельного разрешения):**
  - Расширение read-only аналитических запросов поверх `mkt_lead_touchpoints`, `mkt_deal_attributions`, `deals`, `payments`, `payment_schedule` + индексированные материализуемые/кэшируемые витрины (без тяжёлых запросов в контроллерах).
  - Сохранение `RLS = true`, `FORCE RLS = true`, проектной изоляции и RBAC (`ADMIN`, `DIRECTOR`, `FINANCE_MANAGER` — полный просмотр; `SALES_MANAGER` — только свой проект без фин. правок).
- **Backend (`server/src/modules/marketing/analytics/`):**
  - `marketingAnalytics.repository.js` — параметризованные SQL-агрегации по проекту, периоду (`Asia/Dushanbe`), кампаниям и формам с фильтром `is_test_lead = FALSE`.
  - `marketingAnalytics.service.js` — объединение Meta Ad Spend + CRM Funnel + 3 денежных метрик (Contract / Recognized / Cash) + Debt + First/Last-Touch атрибуция.
  - `marketingAnalytics.controller.js` + маршруты `/api/marketing/analytics/overview`, `/api/marketing/analytics/funnel`, `/api/marketing/analytics/campaigns`, `/api/marketing/analytics/export` (Excel/CSV).
- **Frontend (`client/src/features/marketing/`):**
  - Подключение реального подраздела «Аналитика» и «Воронка и окупаемость» в существующем Marketing Dashboard с визуальным разделением `Договоры / Признанная выручка / Фактические поступления / Задолженность`, фильтром по ЖК и периоду, и явным индикатором валюты.

---

## 6. Этапность и критерии приёмки M05

1. **M05.1 — Backend Unit Economics Engine & Synthetic Dataset Tests:** формулы CPL, CAC, Funnel, Contract/Cash ROAS, ROI, Debt, First/Last-Touch, исключение тестовых лидов (`0` попаданий `1155146997509754` / `4290489851190603`), `null` при делении на 0, точность minor units, RBAC и проектный скоуп.
2. **M05.2 — Dashboard Analytics UI & Excel Export:** адаптивные карточки, графики воронки, таблица кампаний по ЖК, пустые состояния и экспорт.
3. **M05.3 — Acceptance & Regression:** полная регрессия M01–M05, Sandbox DB Guard, 0 изменений Production.

**Ожидание:** реализация M05 начнётся только после отдельного утверждения данного плана владельцем.
