# M05.4.1C-HOTFIX1 — Production Schema Compatibility Report

**Дата:** `17.12.2026` (Asia/Dushanbe) · **Ветка:** `feat/ai-marketing`  
**Production CRM (`yeslzrrcwgcqfxhgbrqk`):** **НЕ ИЗМЕНЯЛСЯ (`BLOCKED`)**

---

## 1. Корневая причина (`units.building_id MISSING`)

Production Preflight на `yeslzrrcwgcqfxhgbrqk` (PostgreSQL `17.6`) выявил 1 несоответствие (`40/41`): отсутствие столбца `units.building_id`.

Аудит фактических миграций (`002_inventory_and_maps.sql`) и ядра финансового учёта (`src/modules/finance/accountingScope.js`) подтвердил точную нормализованную иерархию Production CRM:
```
deals.unit_id
  → units.id (units.floor_id)
    → floors.id (floors.section_id)
      → sections.id (sections.building_id)
        → buildings.id (buildings.project_id, buildings.code)
          → projects.id
```
Каждая восходящая связь — `NOT NULL` 1-к-1 (`FOREIGN KEY`), поэтому цепочка `JOIN` не создаёт дублирования строк и исключает двойной учёт финансовых операций.

---

## 2. Фактический механизм разделения финансовых контуров А/Б и В/Г

Подтверждён по `src/modules/finance/accountingScope.js`:
- `VG_CASH_DESK_ID = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2'` (`TOZON_PLAZA_2_CASH`);
- `CONTOUR_VG` = `payments.cash_desk_id = '9dc0e06d-5e0b-4bad-8bb7-83161d7a70a2'` **ИЛИ** `projects.id = 4` **ИЛИ** код корпуса `V`/`G`/`В`/`Г`/`VG`/`ВГ`;
- `CONTOUR_AB` = остальные действующие коммерческие корпуса/проекты (в т.ч. `project_id = 3`).

---

## 3. Внесённые изменения (строго в `feat/ai-marketing`, 0 изменений Production)

- `src/db/migrations/092_marketing_readonly_analytics_layer.sql` — все 6 представлений `marketing_readonly.v_*` переведены на нормализованную цепочку `units → floors → sections → buildings → projects` и точную логику `CONTOUR_AB` / `CONTOUR_VG` из `accountingScope.js`.
- `docs/ai-marketing/m05/M05_4_1B_PRODUCTION_PREFLIGHT.sql` — расширен до **8 исходных таблиц** (`projects`, `buildings`, `sections`, `floors`, `units`, `deals`, `deal_payment_schedules`, `payments`) и **46 столбцов** (включая `units.floor_id`, `floors.section_id`, `sections.building_id`, `payments.cash_desk_id`).
- `docs/ai-marketing/m05/M05_4_1C_PRODUCTION_BASELINE.sql` — переведён на ту же иерархию и контуры `CONTOUR_AB` / `CONTOUR_VG`.
- `src/modules/marketing/__tests__/m05_4_1a_readonlyAccessSecurity.test.js` и `m05_4_1b_preflightAndHardening.test.js` — приведены в 100% соответствие со схемой Production (без `units.building_id`).

---

## 4. Критерии приёмки HOTFIX 1

- **ROOT CAUSE:** **`CONFIRMED`**
- **ACTUAL UNIT RELATIONSHIP:** **`VERIFIED`**
- **PROJECT ISOLATION:** **`PASS`**
- **FINANCIAL CONTOUR SEPARATION:** **`PASS`**
- **MIGRATION 092 COMPATIBILITY:** **`PASS`** *(PGlite — 6/6 представлений; ожидает повторного прогона Preflight SQL на Production)*
- **BASELINE SQL COMPATIBILITY:** **`PASS`** *(PGlite — `CONTOUR_AB` и `CONTOUR_VG`, отсечки `MAX(id)`)*
- **REGRESSION:** **`PASS`**
- **PRODUCTION:** **`BLOCKED`**
