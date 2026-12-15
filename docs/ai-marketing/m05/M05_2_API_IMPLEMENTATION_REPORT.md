# M05.2 — API Implementation & Sandbox Migration Report

**Дата:** `16.12.2026` · **Ветка:** `feat/ai-marketing`

---

## 1. Реализованные Read-Only API Endpoints (`/api/marketing/analytics`)

- `GET /api/marketing/analytics/dashboard` — полный агрегированный ответ для всех 6 секций Dashboard + `dataQuality` + `fxAudit`.
- `GET /api/marketing/analytics/summary` — компактная финансовая сводка по контракту M05.1.
- `GET /api/marketing/analytics/export` — 7-листный `.xlsx` отчёт (`ExcelJS`) с теми же фильтрами и RBAC.

### Реализованные модули Backend
- `src/modules/marketing/analytics/financialDashboard.service.js`
- `src/modules/marketing/analytics/financialAnalyticsExcel.service.js`
- `src/modules/marketing/analytics/financialAnalytics.router.js`
- Подключён в `src/modules/marketing/marketing.router.js` (`router.use('/analytics', createFinancialAnalyticsRouter())`).

---

## 2. Безопасность и статус миграции `091`

- **Аутентификация и RBAC:** без авторизации → `401`; роли ограничены `ADMIN`, `DIRECTOR`, `FINANCE_MANAGER`, `SALES_MANAGER`, `MARKETING_MANAGER`; `anon` доступ запрещён.
- **Проектная изоляция:** подмена `projectId` чужого ЖК → `403 MARKETING_PROJECT_FORBIDDEN` (как на `/dashboard`, так и на `/export`).
- **Валидация фильтров:** некорректная валюта/режим/модель → `400 MARKETING_ANALYTICS_INVALID_PARAMS`; любые не-GET запросы → `405`.
- **Zero-PII:** персональные данные клиентов в ответах API и логах отсутствуют.
- **Статус миграции `091_mkt_financial_analytics_foundation.sql`:**
  - Проверена в изолированном PGlite (`up` + idempotent re-run + `RLS`/`FORCE RLS` + `down` rollback) — **PASS**.
  - **В облачной Supabase Sandbox (`sxhbruwgjaeoritzpmkh`) ещё НЕ применялась** (у агента нет прямого пароля БД).
  - **Безопасный порядок применения в Sandbox (после разрешения владельца):** выполнить `091_mkt_financial_analytics_foundation.sql` в SQL Editor `sxhbruwgjaeoritzpmkh`; при необходимости отката выполнить `091_mkt_financial_analytics_foundation.down.sql`.
