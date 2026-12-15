# M05.2 — Test & Regression Report

**Дата:** `16.12.2026` · **Ветка:** `feat/ai-marketing`

---

## 1. Результаты тестирования

| Набор тестов | Команда | Результат |
|---|---|---|
| **Backend M05.2 API & 7-Sheet Excel Export** | `vitest run m05_2_financialDashboardApiAndExcel.test.js` | **3/3 PASS** (`123ms`) |
| **Backend M05.1 Financial Foundation & Migration 091** | `vitest run m05_1_financialFoundation.test.js` | **4/4 PASS** |
| **Backend Full Marketing + Sandbox DB Guard Regression (M01–M05.2)** | `vitest run --fileParallelism=false --testTimeout=15000 src/modules/marketing/__tests__` | **28/28 файлов, 163/163 тестов PASS** |
| **Frontend Marketing & Financial Dashboard UI** | `vitest run --environment jsdom src/features/marketing` | **6/6 файлов, 15/15 тестов PASS** |
| **Frontend Production Build (без Production Deploy)** | `npm.cmd run build` | **PASS** (`4.15s`) |

---

## 2. Итоговая приёмка M05.2

- **M05.2:** **`COMPLETED`**
- **DASHBOARD UI:** **`PASS`**
- **FINANCIAL ACCURACY:** **`PASS`**
- **API INTEGRATION:** **`PASS`**
- **FX ACCURACY:** **`PASS`** *(исторический движок подтверждён; реальный backfill НБТ/Эсхата отложен до утверждения источника)*
- **PROJECT ISOLATION:** **`PASS`**
- **DATA QUALITY:** **`PASS`**
- **EXCEL EXPORT:** **`PASS`** *(7 листов, 1-в-1 совпадение с Dashboard API)*
- **REGRESSION:** **`PASS`** *(28/28 Backend + 6/6 Frontend + Vite Build)*
- **M05.3:** **`READY`** *(ожидает отдельного разрешения владельца)*
- **PRODUCTION:** **`BLOCKED`**
