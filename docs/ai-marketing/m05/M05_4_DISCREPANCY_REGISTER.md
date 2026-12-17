# M05.4.3 — Discrepancy Register (Реестр расхождений Production CRM vs Marketing Analytics)

**Дата:** `17.12.2026`  
**Статус:** **`AWAITING_READONLY_AGGREGATES`** *(заполнение фактическими числами выполняется после разблокировки M05.4.1; изменения в Production запрещены)*.

| № | Направление | Источник данных | Показатель CRM | Показатель Marketing Analytics | Абсолютное расхождение | % расхождения | Причина | Рекомендуемое решение | Статус |
|---|---|---|---|---|---|---|---|---|---|
| 1 | Договоры | `deals` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Выполнить read-only агрегаты (Вариант A) | **UNVERIFIED** |
| 2 | ПКО / Cash Collected | `payments`, `cash_transfers` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Выполнить read-only агрегаты (Вариант A) | **UNVERIFIED** |
| 3 | ДЗ и просрочка | `deal_payment_schedules` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Выполнить read-only агрегаты (Вариант A) | **UNVERIFIED** |
| 4 | Графики платежей | `deal_payment_schedules` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Выполнить read-only агрегаты (Вариант A) | **UNVERIFIED** |
| 5 | Бартерные сделки | `deals` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Выполнить read-only агрегаты (Вариант A) | **UNVERIFIED** |
| 6 | Реализация бартерных ТМЦ | Schema discovery | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Таблица отсутствует в локальных миграциях + Preflight block | Подтвердить наличие/отсутствие таблицы в Production | **UNVERIFIED** |
| 7 | Переселение и компенсации | Schema discovery + `units` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Подтвердить SQL-таблицу переселений и площади | **UNVERIFIED** |
| 8 | Контуры А/Б и В/Г | `projects`, `buildings` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Сверить привязку корпусов А/Б и В/Г | **UNVERIFIED** |
| 9 | Исторические курсы FX | `payments`, FX tables | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Подтвердить хранение курса на дату операции | **UNVERIFIED** |
| 10 | Маркетинговая атрибуция | `deals.sales_source` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight | Сверить распределение `sales_source` без ПДн | **UNVERIFIED** |
| 11 | CAC, ROAS, ROI | CRM + Meta `ads_read` | `UNVERIFIED` | `UNVERIFIED` | `N/A` | `N/A` | Блокировка M05.4.1 Preflight (`ROI = N/A` без себестоимости) | Рассчитать после получения агрегатов 1–10 | **UNVERIFIED** |
