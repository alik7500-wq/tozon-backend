# M05.1 — Marketing Financial Analytics Foundation Report

**Дата:** `16.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox)  
**Контрольный Frontend SHA:** `55917f362d63f3e8cf4e4839cc945de14e5090d8` *(Frontend в M05.1 не изменялся — M05.2 Dashboard отложен до приёмки M05.1)*

---

## 1. Итоговые статусы M05.1

- **M05.1:** **`COMPLETED`**
- **FINANCIAL METHODOLOGY:** **`PASS`**
- **ATTRIBUTION:** **`PASS`**
- **DATA ISOLATION:** **`PASS`**
- **REGRESSION:** **`PASS`** *(27/27 файлов, 160/160 тестов PASS)*
- **M05.2:** **`READY`** *(ожидает утверждения M05.1 владельцем)*
- **PRODUCTION:** **`BLOCKED`**

---

## 2. Реализованные компоненты M05.1

### Код и миграции (`D:\tozon-crm-marketing\server`)
1. `src/db/migrations/091_mkt_financial_analytics_foundation.sql` + `091_mkt_financial_analytics_foundation.down.sql` — обратимая миграция Sandbox (`mkt_fx_rate_snapshots`, `mkt_financial_source_overrides`, `mkt_analytics_test_exclusions`) с `RLS = true`, `FORCE RLS = true`, `REVOKE ALL` от `PUBLIC`, `anon`, `authenticated`.
2. `src/modules/marketing/analytics/financialMetrics.constants.js` — словарь констант, integer minor units, историческая конвертация `USD ↔ TJS`, `N/A` при нулевом знаменателе и детерминированный детектор тестовых записей `isTestAnalyticsRecord()`.
3. `src/modules/marketing/analytics/financialAttribution.engine.js` — движок атрибуции `FIRST_TOUCH` и `LAST_TOUCH` с поддержкой мульти-лидов, мульти-договоров, `ORGANIC`/`DIRECT`/`UNKNOWN`, ручного override с журналом аудита и математическим запретом двойного учёта.
4. `src/modules/marketing/analytics/financialAnalytics.service.js` — расчёт всех 18 обязательных метрик, строгое разделение `Contract Value / Recognized Revenue / Cash Collected / Receivables / Overdue Debt`, правила бартера, компенсационных квартир, платной площади при переселении, скидок, возвратов, расторжений, `OPERATIONAL_PERIOD` vs `ACQUISITION_COHORT`, строгий запрет расчёта `ROI` без достоверной себестоимости/прибыли, RBAC-изоляция ЖК и Zero-PII.
5. `src/modules/marketing/analytics/syntheticFinancial.fixtures.js` — явно маркированные (`SYNTHETIC_FIXTURE_ONLY: true`) синтетические fixtures по двум ЖК (`101`, `202`).
6. `src/modules/marketing/__tests__/m05_1_financialFoundation.test.js` — 4 комплексных набора автотестов (миграция 091 + RLS + rollback, все 18 метрик и строительная специфика, First/Last Touch + override + отсутствие двойного учёта, `N/A` + RBAC + ROI guard + Zero-PII).

### Документация (`docs/ai-marketing/m05/`)
- `M05_1_METRICS_DICTIONARY.md`
- `M05_1_DATA_SOURCE_MAP.md`
- `M05_1_ATTRIBUTION_MODEL.md`
- `M05_1_API_CONTRACT.md`
- `M05_1_FINANCIAL_FOUNDATION_REPORT.md`

---

## 3. Неподтверждённые источники данных и оставшиеся риски

### Неподтверждённые источники данных (не подключены к Sandbox, заменены маркированными синтетическими fixtures)
1. **Себестоимость строительства и чистая прибыль по ЖК:** в TOZON CRM отсутствует управленческая себестоимость → `ROI` гарантированно возвращает `N/A` (`MISSING_VERIFIED_COST_AND_PROFIT_DATA`).
2. **Боевые таблицы `deals`, `contracts`, `payments`, `payment_schedule`:** находятся в Production БД (`yeslzrrcwgcqfxhgbrqk`, доступ заблокирован).
3. **Исторические курсы `USD ↔ TJS` за прошлые периоды:** схема `mkt_fx_rate_snapshots` готова, но автоматический ежедневный импорт/бэкфилл курсов НБТ/Эсхата предстоит подключить в M05.2.

### Оставшиеся риски
- Отсутствие единого поля `contract_kind` (`COMMERCIAL_SALE` / `BARTER_SETTLEMENT` / `COMPENSATION_UNIT` / `RELOCATION_WITH_PAID_AREA`) в старых договорах основной CRM потребует маппинга или явной классификации при подключении к Production.
- При расчёте `ACQUISITION_COHORT` для длинных рассрочек (36–40 мес) необходимо хранить исторические курсы на дату каждого платежа, чтобы не искажать `Cash Collected` при изменении курса USD/TJS.
