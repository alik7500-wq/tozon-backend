# M05.1 — Словарь финансовых и маркетинговых метрик TOZON (Metrics Dictionary)

**Версия:** `1.0 (M05.1)` · **Дата:** `16.12.2026`  
**Реализация:** `src/modules/marketing/analytics/financialMetrics.constants.js`, `financialAnalytics.service.js`  
**Общие правила:**
- Все денежные величины хранятся и считаются на Backend в целочисленных **minor units** (`100 = 1.00 USD / TJS`), без JS floating point.
- При нулевом знаменателе возвращается **`null` (`display: "N/A"`)**, никогда `0` или `Infinity`.
- Тестовые, синтетические, `MOCK` и `E2E` записи всегда исключаются до расчёта (без удаления).
- Расчёт ведётся строго в изоляции одного ЖК (`projectId`) и с историческим курсом `USD ↔ TJS` на дату операции.

---

## Словарь 18 обязательных метрик

| № | Метрика | Код поля | Формула | Правила и ограничения |
|---|---|---|---|---|
| 1 | **Рекламные расходы** | `adSpendMinor` | `SUM(ad_spend_minor)` за период по `projectId` | Из Meta Marketing API; конвертация по курсу на дату расхода |
| 2 | **Уникальные лиды** | `uniqueLeadsCount` | `COUNT(DISTINCT client_id)` за период | Повторные обращения одного клиента не раздувают счётчик; тестовые исключены |
| 3 | **Целевые лиды** | `qualifiedLeadsCount` | `COUNT(DISTINCT client_id WHERE is_qualified = TRUE)` | Только подтверждённые целевые обращения |
| 4 | **CPL** | `cpl` | `adSpendMinor / uniqueLeadsCount` | При `uniqueLeadsCount = 0` → **`N/A`** |
| 5 | **Qualified CPL** | `qualifiedCpl` | `adSpendMinor / qualifiedLeadsCount` | При `qualifiedLeadsCount = 0` → **`N/A`** |
| 6 | **CAC** | `cac` | `adSpendMinor / COUNT(DISTINCT active_contracted_buyers)` | Только уникальные покупатели с действующим/завершённым коммерческим договором; расторгнутые исключены; при `0` → **`N/A`** |
| 7 | **Конверсии по этапам** | `funnelConversions` | `stage_n / stage_{n-1}` и `CONTRACTED / uniqueLeadsCount` | По максимальному достигнутому этапу уникального клиента; `0` знаменатель → **`N/A`** |
| 8 | **Заключённые договоры** | `activeContractsCount` | `COUNT(contracts WHERE status IN ('ACTIVE','COMPLETED') AND kind <> 'COMPENSATION_UNIT')` | Компенсационные квартиры считаются отдельно (`compensationUnitsCount`) |
| 9 | **Расторгнутые договоры** | `terminatedContractsCount` | `COUNT(contracts WHERE status = 'TERMINATED')` | Исключаются из стоимости действующих договоров |
| 10 | **Стоимость действующих договоров** | `activeContractValueMinor` | `SUM(list_price - discount)` для `COMMERCIAL_SALE`/`BARTER_SETTLEMENT` + `SUM(paid_extra_area - discount)` для `RELOCATION_WITH_PAID_AREA` | Расторгнутые и чистые компенсационные квартиры = `0` |
| 11 | **Признанная выручка** | `recognizedRevenueMinor` | `SUM(recognized_revenue_minor)` по `COMPLETED` / признанным этапам коммерческих договоров | **Не подменяется** стоимостью активных рассрочек, бартером или кассой |
| 12 | **Фактические денежные поступления** | `cashCollectedMinor` | `SUM(POSTED cash: DOWN_PAYMENT + INSTALLMENT + PARTIAL + EARLY_REPAYMENT) - SUM(POSTED REFUND)` | **`REVERSED` и `BARTER_OFFSET` строго исключены** до фактического получения денег |
| 13 | **Задолженность покупателей** | `receivablesMinor` | `SUM(MAX(0, active_contract_value - cumulative_posted_settled))` по `ACTIVE` договорам | Не смешивается с выручкой и остатками денежных средств |
| 14 | **Просроченная задолженность** | `overdueDebtMinor` | `SUM(MAX(0, planned - paid))` по позициям `payment_schedule` с `due_date < asOfDate` и `status <> 'PAID'` | Только по действующим коммерческим договорам |
| 15 | **ROAS (выручка)** | `roas.recognizedRevenueToAdSpend` | `recognizedRevenueMinor / adSpendMinor` | При `adSpendMinor = 0` → **`N/A`** |
| 16 | **Contract Value / Ad Spend** | `roas.contractValueToAdSpend` | `activeContractValueMinor / adSpendMinor` | Показывает портфельную отдачу по подписанным договорам; при `0` → **`N/A`** |
| 17 | **Cash Collected / Ad Spend** | `roas.cashCollectedToAdSpend` | `cashCollectedMinor / adSpendMinor` | Показывает реальную денежную окупаемость в кассе; при `0` → **`N/A`** |
| 18 | **ROI** | `roi` | `(verifiedNetProfitMinor - adSpendMinor) / adSpendMinor * 100%` | **Строгий запрет:** при отсутствии достоверных данных о себестоимости и чистой прибыли возвращается **`N/A`** (`MISSING_VERIFIED_COST_AND_PROFIT_DATA`). Никогда не подменять прибыль стоимостью договора или кассой |
