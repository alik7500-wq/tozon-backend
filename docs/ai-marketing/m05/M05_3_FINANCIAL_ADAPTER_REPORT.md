# M05.3 — Financial Data Adapter & Construction Accounting Report

**Дата:** `16.12.2026` · **Ветка:** `feat/ai-marketing`

---

## 1. Реализованные модули

- `src/modules/marketing/analytics/financialDataAdapter.service.js`:
  - `SandboxFinancialDataAdapter` — read-only адаптер поверх Sandbox fixtures, 0 обратной записи в CRM, проектная изоляция (`allowedProjectIds` → `403`), идемпотентность (`idempotencyKey`), журнал синхронизации `getSyncLog()`, версионирование `m05.3-sandbox-fixtures-v1.0.0`, удаление PII-полей (`fullName`, `email`, `phone`, `phoneE164`).
  - `ProductionCrmFinancialAdapterStub` — **отключён по умолчанию** (`MARKETING_PROD_FINANCE_ADAPTER_ENABLED=false`, fail-closed `503 PRODUCTION_FINANCE_ADAPTER_DISABLED`), 0 обращений к Production DB.
- `src/modules/marketing/analytics/financialAccountingRules.service.js`:
  - `evaluateBarterRealization()` — 5 раздельных показателей; синтетический тест `100 000 TJS → 85 000 TJS` подтвердил `cashCollectedFromRealizationMinor = 85 000 TJS`, `realizationGainLossMinor = -15 000 TJS` и **0 двойного учёта**.
  - `evaluateRelocationCompensation()` — разделяет общую площадь, компенсационную площадь, платную площадь, коммерческую стоимость и поступления; чистые компенсации исключены из коммерческих продаж.
  - `evaluateAccountingScopesAndTransfers()` — раздельный учёт блоков `AB` и `VG` + исключение `INTERNAL_TRANSFER` при консолидации.
  - `evaluateCostAndRoiModel()` — структура себестоимости (`constructionCost`, `directExpenses`, `allocatedOverhead`, `marketingSpend`, `commissions`); при отсутствии проверенных данных строго возвращает **`ROI = N/A`**.
