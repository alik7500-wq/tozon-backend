# M05.1 — API-контракт слоя финансовой аналитики маркетинга (API Contract)

**Дата:** `16.12.2026` · **Префикс:** `/api/marketing/analytics`  
**Безопасность:** обязательна аутентификация + RBAC (`ADMIN`, `DIRECTOR`, `FINANCE_MANAGER` — полный просмотр; `SALES_MANAGER` — только разрешённые `project_id`, без доступа к финансовым корректировкам; `anon` — `401/403` запрещено). Персональные данные клиентов (ФИО, телефоны, email, паспорта) **никогда не возвращаются** в аналитических DTO.

---

## 1. `GET /api/marketing/analytics/summary`

**Query-параметры:**
- `projectId` (обязательный, integer > 0, проверяется против `allowedProjectIds`);
- `currency` (`USD` | `TJS`, default `USD`);
- `reportMode` (`OPERATIONAL_PERIOD` | `ACQUISITION_COHORT`, default `OPERATIONAL_PERIOD`);
- `attributionModel` (`FIRST_TOUCH` | `LAST_TOUCH`, default `FIRST_TOUCH`);
- `from`, `to` (ISO 8601 UTC / `Asia/Dushanbe`), `asOfDate` (`YYYY-MM-DD`).

**Успешный ответ (`200 OK`):**
```json
{
  "success": true,
  "data": {
    "meta": {
      "projectId": 101,
      "reportCurrency": "USD",
      "reportMode": "OPERATIONAL_PERIOD",
      "attributionModel": "FIRST_TOUCH",
      "isSyntheticFixture": true,
      "excludedTestRecords": { "leads": 3, "contracts": 1, "payments": 0, "total": 4 }
    },
    "metrics": {
      "adSpendMinor": 150000,
      "uniqueLeadsCount": 4,
      "qualifiedLeadsCount": 3,
      "cpl": { "minor": 37500, "display": "375.00" },
      "qualifiedCpl": { "minor": 50000, "display": "500.00" },
      "cac": { "minor": 75000, "display": "750.00" },
      "activeContractsCount": 4,
      "terminatedContractsCount": 1,
      "compensationUnitsCount": 1,
      "activeContractValueMinor": 13800000,
      "recognizedRevenueMinor": 4000000,
      "cashCollectedMinor": 5900000,
      "refundsMinor": 500000,
      "barterContractValueMinor": 3000000,
      "barterOffsetMinor": 3000000,
      "receivablesMinor": 4900000,
      "overdueDebtMinor": 150000,
      "roas": {
        "contractValueToAdSpend": { "value": 92, "display": 92 },
        "cashCollectedToAdSpend": { "value": 39.3333, "display": 39.3333 },
        "recognizedRevenueToAdSpend": { "value": 26.6667, "display": 26.6667 }
      },
      "roi": {
        "value": null,
        "display": "N/A",
        "available": false,
        "unavailableReason": "MISSING_VERIFIED_COST_AND_PROFIT_DATA"
      }
    },
    "attributionBreakdown": []
  }
}
```

---

## 2. Планируемые endpoint-ы M05.2 (после приёмки M05.1)

- `GET /api/marketing/analytics/campaigns` — детализация `Ad Account → Campaign → Ad Set → Ad` с First/Last Touch и защитой от двойного учёта.
- `GET /api/marketing/analytics/funnel` — воронка конверсий по этапам и когортам.
- `POST /api/marketing/analytics/source-overrides` — ручное изменение источника сделки/договора (только `ADMIN` / `DIRECTOR`, обязательный `reason`, append-only запись в `mkt_financial_source_overrides`).
- `GET /api/marketing/analytics/export` — экспорт в Excel/CSV без PII.

**Коды ошибок:** `400 MARKETING_ANALYTICS_INVALID_PARAMS`, `401 UNAUTHORIZED`, `403 MARKETING_PROJECT_FORBIDDEN`, `422 MARKETING_FX_RATE_MISSING`.
