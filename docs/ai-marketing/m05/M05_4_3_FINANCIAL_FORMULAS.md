# M05.4.3 — Financial Formulas & Non-Overlapping Decomposition (R02, R04, R05, R06)

- **Статус:** `M05.4.3 SANDBOX_READY / PRODUCTION_BLOCKED`
- **Программная реализация:** `src/modules/marketing/analytics/financialRemediationModels.service.js`

---

## 1. R02 — Устранение перекрытия декомпозиции `$232,665.15` (CONTOUR_AB и CONTOUR_VG)

В отчёте M05.4.2 сумма компонентов (`$497,384.47 + $248,637.00 + $51,235.00 = $797,256.47`) не совпадала с разницей `Contract - Schedule` (`$724,901.60`). В M05.4.3 установлены и математически доказаны **две точные причины расхождения**:

1. **Перекрытие `$43,725.00`:** в `active_down_payment_minor` (`$497,384.47`) уже входили первоначальные взносы по 6 сделкам `SIGNED / FULL` (`$43,725.00`), при этом вся стоимость этих 6 сделок (`$51,235.00`) прибавлялась повторно.
2. **Отменённые строки графика (`DQ-01`) `$28,630.00`:** в `raw_schedule_planned_minor` (`$2,677,446.05`) были включены `24` строки со статусом `CANCELLED`.

### Точная непересекающаяся формула для CONTOUR_AB (`project_id = 3`)

- **Договорные обязательства (разделённые):**
  - `Signed Commercial Obligations`: `$3,153,710.65` (`INSTALLMENT $2,988,570.65` + `PARTIAL_BARTER $113,905.00` + `SIGNED/FULL $51,235.00`)
  - `Reserved Pipeline (необязывающая бронь)`: `$248,637.00` (`6` сделок `RESERVED / FULL`)
  - `Total Active Contracts`: `$3,402,347.65`
- **Очищенный план графика (без `CANCELLED`):**
  - `Clean Schedule Planned = $2,677,446.05 - $28,630.00 = $2,648,816.05`
  - `Actual (Contracts - Clean Schedule) = $3,402,347.65 - $2,648,816.05 = $753,531.60`
- **Ожидаемое непересекающееся исключение из графика:**
  - `Scheduled Deals Down Payments (INSTALLMENT + PARTIAL_BARTER) = $407,363.47 + $46,296.00 = $453,659.47` *(перекрытие `$43,725.00` по `SIGNED/FULL` удалено)*
  - `Non-Scheduled Deals (SIGNED/FULL + RESERVED/FULL) = $51,235.00 + $248,637.00 = $299,872.00`
  - `Expected (Contracts - Clean Schedule) = $453,659.47 + $299,872.00 = $753,531.47`
- **Остаток округления графиков:** `$753,531.60 - $753,531.47 = $0.13` (`13` центов на `98` сделок).
- **Очищенная дебиторская задолженность по графику:**
  - `Clean Receivables (AB) = $251,062.837 - $28,630.00 = $248,199.837` (`248,199,837` minor units = `$2,481,998.37`).

### Принцип финансовой честности (`accountingCorrectnessProven: false`)

Нулевой или копеечный математический остаток (`$0.13` по АБ, `$0.00` по ВГ) **никогда не трактуется как доказательство бухгалтерской корректности**. Система принудительно выставляет `accountingCorrectnessProven = false` и формирует флаги финансового аудита:
- `PAID_SCHEDULE_LINE_OVERPAYMENT_REQUIRES_FINANCE_REVIEW`: по `162` строкам графика `PAID` в АБ зафиксировано `sum_paid ($381,173.84) > sum_planned ($154,436.25)` на `+$226,737.59`.
- `PKO vs schedule_paid`: фактические ПКО (`$626,641.39`) превышают `schedule_paid` (`$393,555.27`) на `+$233,086.12` (первоначальные взносы и оплаты по `FULL`-сделкам, не разнесённые в `deal_payment_schedules`).
- `DOWN_PAYMENT_WITHOUT_ACTIVE_PKO_REQUIRES_FINANCE_REVIEW` (CONTOUR_VG, `project_id = 4`): `down_payment = $5,411.26` вычтен из графика (`$100,888.00 - $95,476.74`), но активных ПКО `0` (имеется `1` `VOIDED` ПКО на `$1,623.38`).

---

## 2. R04 — 6-компонентная модель учёта бартера (`evaluateBarterLedger`)

Для исключения двойного счёта денег (запрещено суммировать стоимость принятого актива и фактическую выручку от его продажи):
1. `acceptedAssetValueMinor` — контрактная стоимость принятого бартерного актива.
2. `realizationSalePriceMinor` — цена реализации актива третьему покупателю (только для `status = REALIZED`).
3. `actualCashReceivedMinor` — фактически полученные деньги от реализации актива.
4. `buyerAssetReceivableMinor = MAX(0, realizationSalePriceMinor - actualCashReceivedMinor)` — дебиторка покупателя бартерного актива.
5. `realizationGainLossMinor = realizationSalePriceMinor - acceptedAssetValueMinor` — финансовый результат реализации.
6. `excludedInternalTransfersMinor` — внутренние перемещения (`INTERNAL_TRANSFER`), полностью исключённые из выручки и cash flow.

**Правило Cash ROAS:** `cashEligibleForCashRoasMinor === actualCashReceivedMinor`.

---

## 3. R05 — 7-польная модель переселения и компенсаций (`evaluateResettlementLedger`)

1. `oldHousingAreaM2x100` — площадь сносимого жилья.
2. `providedAreaM2x100` — общая предоставленная площадь.
3. `compensationAreaM2x100` — безвозмездная компенсационная площадь.
4. `paidExtraAreaM2x100 = MAX(0, providedAreaM2x100 - compensationAreaM2x100)` — оплачиваемая доплата за дополнительные м².
5. `repairAndRentCompensationMinor` — денежные компенсации на ремонт и аренду.
6. `actualExtraPaymentsMinor` — фактические оплаты по дополнительной площади.
7. `remainingExtraDebtMinor = MAX(0, extraAreaContractMinor - actualExtraPaymentsMinor)` — остаток задолженности за доп. площадь.

**Правило маркетинга:** `compensationExcludedFromMarketingRevenue = true`. Компенсационные метры и выплаты на ремонт/аренду **никогда** не включаются в маркетинговую выручку или ROAS.

---

## 4. R06 — Строгий расчёт себестоимости и ROI (`evaluateVerifiedCostAndRoi`)

- Любые синтетические нормативы себестоимости **запрещены**.
- Если `costVerifiedByFinance !== true`, или `verifiedConstructionCostMinor === null`, или `verifiedMarketingSpendMinor === null / <= 0`, функция возвращает:
  - `roiAvailable: false`, `roiDisplay: 'N/A'`, `roiPercent: null`, `reason: 'MISSING_VERIFIED_COST_AND_MARKETING_SPEND'`.
- При наличии подтверждённых финансами данных:
  - `totalCostMinor = verifiedConstructionCostMinor + verifiedMarketingSpendMinor + verifiedDirectOverheadMinor`
  - `netProfitMinor = recognizedRevenueMinor - totalCostMinor`
  - `roiPercent = ROUND((netProfitMinor / verifiedMarketingSpendMinor) * 100, 2)`
