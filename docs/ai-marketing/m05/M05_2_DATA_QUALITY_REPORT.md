# M05.2 — Data Quality & Historical FX Report

**Дата:** `16.12.2026` · **Контур:** Marketing Sandbox (`SYNTHETIC DATA / SANDBOX`)

---

## 1. Проверка исторических валютных курсов (`mkt_fx_rate_snapshots`)

- Для каждой платёжной операции фиксируются: `operationDate`, `originalCurrency`, `originalAmountMinor`, `reportCurrency`, `historicalRate`, `rateSource`, `convertedAmountMinor`, `rateStatus` (`EXACT_DATE_CONFIRMED` / `PRIOR_HISTORICAL_CONFIRMED` / `MISSING_FX_RATE` / `NATIVE_NO_FX_NEEDED`).
- Текущий курс **не используется** для пересчёта исторических платежей (проверено: `53 500 TJS` от `2026-11-15` конвертированы по историческому курсу `10.70` → `$5 000.00`, а `$1 500` расходов в TJS → `16 050.00 TJS`).
- Реальный исторический backfill курсов НБТ/Эсхата **не выполнялся** (ожидает утверждения источника владельцем).

---

## 2. Контроль качества данных (`dataQuality`)

- **Источник данных:** `SYNTHETIC_SANDBOX_FIXTURES` (явная маркировка `SYNTHETIC DATA / SANDBOX` на всех экранах и в Excel).
- **Исключённые тестовые записи:** `4` (`3` тестовых/MOCK/E2E лида включая `1155146997509754` и `4290489851190603` + `1` тестовый договор), без удаления записей.
- **Проверенные индикаторы:** отсутствующие курсы (`0` в синтетике), договоры без классификации (`0`), платежи без связи с договором (`0`), лиды без атрибуции (`0`), причины `N/A` (`ROI: MISSING_VERIFIED_COST_AND_PROFIT_DATA`).
- **Статус `FX ACCURACY`:** **`PASS (SYNTHETIC / HISTORICAL ENGINE VERIFIED)`**; реальный исторический backfill курсов остаётся в списке ограничений перед Production.
