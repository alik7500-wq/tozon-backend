# M05.1 — Карта источников данных (Data Source Map)

**Дата:** `16.12.2026` · **Контур:** Marketing Sandbox (`sxhbruwgjaeoritzpmkh` + локальный PGlite)  
**Принцип:** при отсутствии реального финансового источника используются явно маркированные синтетические fixtures (`SYNTHETIC_FIXTURE_ONLY: true`); реальные финансовые показатели не выдумываются.

---

## 1. Подтверждённые и неподтверждённые источники данных

| Домен данных | Целевой источник (Production / CRM) | Состояние в M05.1 Sandbox | Статус источника |
|---|---|---|---|
| **Рекламные расходы** | `MetaMarketingPlatformAdapter` (`GET /act_1487124836940471/insights`, USD) | Интегрирован в M01–M02; в юнит-тестах M05.1 — `SYNTHETIC_FIXTURE_ONLY` | **CONFIRMED (M01 Live Read-Only)** |
| **Рекламные лиды и касания** | `mkt_lead_ingest_queue`, `mkt_lead_touchpoints`, `mkt_sandbox_leads` (`sxhbruwgjaeoritzpmkh`) | Подтверждено в M04.4C (включая E2E `4290489851190603`); тестовые лиды исключаются фильтром `isTestAnalyticsRecord` | **CONFIRMED (Sandbox)** |
| **Ручные изменения источника** | `public.mkt_financial_source_overrides` (миграция `091`) | Создана и протестирована в PGlite (RLS + FORCE RLS) | **CONFIRMED (Migration 091)** |
| **Исторические курсы USD ↔ TJS** | `public.mkt_fx_rate_snapshots` (миграция `091`) / `eskhata-rate.service.js` в CRM | Схема `091` готова; исторический бэкфилл курсов НБТ/Эсхата за прошлые месяцы не подключён | **UNCONFIRMED_HISTORICAL_BACKFILL** |
| **Договоры, скидки, расторжения, бартер, переселение** | Таблицы `deals`, `contracts` основной TOZON CRM | В Sandbox не подключены (Production DB `yeslzrrcwgcqfxhgbrqk` заблокирована); используются `syntheticFinancial.fixtures.js` | **UNCONFIRMED_IN_SANDBOX (SYNTHETIC FIXTURES)** |
| **Фактические платежи, возвраты, графики, просрочка** | Таблицы `payments`, `payment_allocations`, `payment_schedule` основной TOZON CRM | В Sandbox не подключены; используются `syntheticFinancial.fixtures.js` | **UNCONFIRMED_IN_SANDBOX (SYNTHETIC FIXTURES)** |
| **Себестоимость строительства и чистая прибыль (для ROI)** | Управленческий/бухгалтерский учёт застройщика (в CRM отсутствует) | Отсутствует → движок строго возвращает `ROI = N/A` (`MISSING_VERIFIED_COST_AND_PROFIT_DATA`) | **MISSING (ROI BLOCKED BY DESIGN)** |

---

## 2. Правила исключения тестовых данных (`mkt_analytics_test_exclusions`)

Ни одна тестовая запись не удаляется; фильтрация выполняется детерминированно по:
- `form_id = '1097543083291122'` (`TOZON PLAZA — CRM Integration Test`);
- `external_lead_id IN ('1155146997509754', '1027405279861596', '4290489851190603')` и префиксы `leadgen_synth*`, `lead_test*`, `mock_*`;
- `email IN ('test@fb.com', 'test.sandbox@example.com')`, телефоны `+992920000*`, placeholder `<test lead: dummy data...>`;
- флаги `isTest = true`, `isSyntheticE2e = true`, теги `TEST`, `SYNTHETIC`, `MOCK`, `E2E`, `SANDBOX_E2E`.
