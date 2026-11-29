# R09 / GAP-06 — Канонические формулы и правила аналитики отдела продаж (`F-16`–`F-18`, `A39`–`A43`)

## 1. Общие правила среза, периода и доступа
- **Часовой пояс:** `Asia/Dushanbe` (`UTC+5`). Границы дня `YYYY-MM-DD`: `[YYYY-MM-DDT00:00:00.000+05:00, YYYY-MM-DDT23:59:59.999+05:00]`.
- **Единый расчёт:** Общая сводка команды и показатели каждого менеджера вычисляются из одного и того же набора данных (`computeAnalyticsDataset`), одних и тех же фильтров и единого времени среза `snapshotAt`.
- **Доступ (RBAC & Scope):**
  - `FINANCE_MANAGER` запрещён (`403`).
  - `SALES_MANAGER` видит только свои показатели; попытка подменить `managerId` на чужой ID возвращает `403`.
  - Ограниченный пользователь (`all_projects_access !== true`) видит только разрешённые проекты (`user_project_access`); пустой список прав или ошибка загрузки прав приводят к отказу (`403`/`500`, fail-closed), запрос чужого `projectId` возвращает `403`.

---

## 2. Режимы аналитики (`F-16`)
1. **Текущее состояние воронки (`state`):** распределение активных/закрытых лидов по стадиям (`NEW`, `IN_PROGRESS`, `NEGOTIATION`, `SIGNED`, `LOST`), неназначенная очередь, текущие просроченные задачи (`OPEN` с `due_date < today`).
2. **События за период (`events`):**
   - `newLeadsPeriod`: лиды, созданные в `[startDate, endDate]`.
   - `signedDealsCount` и `salesVolume`: договоры со статусом `SIGNED`, непустым `contract_number`, `cancelled_at IS NULL`, дата (`signed_at || deal_date || created_at`) в периоде.
   - `cancelledDealsCount`: расторгнутые договоры (`status = 'CANCELLED'` или `cancelled_at IS NOT NULL`) в периоде — учитываются отдельно и не входят в `signedDealsCount`/`salesVolume`.
   - `lostLeadsCount` + `lostReasonsBreakdown`: лиды в статусе `LOST` с `updated_at || created_at` в периоде.
3. **Когортная конверсия (`cohort`):**
   - **Знаменатель:** уникальные лиды, созданные в выбранном периоде (`cohortLeads`).
   - **Поэтапная конверсия (уникальные лиды, ≤ 100%):**
     - `IN_PROGRESS+`: доля когорты, дошедшая до `IN_PROGRESS` / `NEGOTIATION` / `WON` / `SIGNED` (или имеющая сделку).
     - `NEGOTIATION+`: доля когорты, дошедшая до `NEGOTIATION` / `WON` / `SIGNED` (или имеющая `RESERVED`/`SIGNED` сделку).
     - `SIGNED`: доля уникальных лидов когорты, имеющих хотя бы один действующий `SIGNED`-договор (`cancelled_at IS NULL`). Несколько `SIGNED`-договоров одного лида считаются как **1** конвертированный лид (конверсия никогда не превышает 100%).
   - При `cohortLeads.length === 0` возвращается `null` (`"Недостаточно данных"`), никогда не `0%`.
4. **План-факт (`plan_fact`):**
   - **План:** сумма из `sales_plans` за пересекающиеся месяцы периода по проекту/менеджеру. Если план не задан — `planVolume = null`, `planAchievementLabel = "Не задан"` (без подмены на `0%`).
   - **Факт:** `salesVolume` по действующим `SIGNED`-сделкам за период.

---

## 3. Время первого человеческого ответа (`F-17`, `A39`)
- **Единица измерения:** рабочие минуты (`working_minutes`) в рабочем окне `08:00–20:00 Asia/Dushanbe` (`calculateWorkingMinutes`).
- **Что считается человеческим ответом:**
  - Явные поля `first_response_at`, `first_contact_confirmed_at`, `first_contact_at`;
  - Ручные заметки (`lead_notes` с `author_user_id IS NOT NULL` и без служебных префиксов `[UNIT_INTEREST`, `[Повторное обращение]`, `[SYSTEM]`);
  - Ручные задачи (`tasks` с `rule_key IS NULL`, `is_auto !== true`, `created_by IS NOT NULL`);
  - Создание сделки (`deals.created_at`).
  - **Исключаются (`A39`):** автозадачи (`rule_key IS NOT NULL` или `created_by IS NULL`) и служебные заметки.
- **Отсутствие ответа:** лиды без зафиксированного человеческого ответа считаются отдельно в `noResponseCount` и **не включаются** в выборку процентилей с фиктивным `0`.
- **Метод расчёта процентилей (Медиана / `P90` / `P95`):**
  - Линейная интерполяция по отсортированному по возрастанию массиву `sorted[0..n-1]` (метод `R-7` / `Excel PERCENTILE.INC`):
    - `idx = (p / 100) * (n - 1)`
    - `lo = Math.floor(idx)`, `hi = Math.ceil(idx)`, `frac = idx - lo`
    - `value = sorted[lo] + (sorted[hi] - sorted[lo]) * frac`
- **Ограниченная историческая база:** при `firstResponseCount < 5` выставляется `hasLimitedHistoricalBase = true` и пояснение `historicalBaseNote`.

---

## 4. Атрибуция (`F-18`, `A40`, `A41`)
- **Продажи (`SIGNED` и расторжения):** относятся строго к `deals.responsible_user_id` (исторический продавец). Переназначение лида после подписания договора не переносит продажу на нового менеджера.
- **Первое человеческое действие:** относится к фактическому исполнителю (`first_contact_by_user_id` / `note.author_user_id` / `task.created_by`), при отсутствии — к текущему `lead.responsible_user_id`.
- **Текущий портфель и задачи:** относятся к текущему `leads.responsible_user_id` и `tasks.assigned_user_id`.
