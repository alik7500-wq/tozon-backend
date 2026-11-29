# R09 / GAP-06 + GAP-06.1 — Канонические формулы и правила аналитики отдела продаж (`F-16`–`F-18`, `A39`–`A43`)

## 1. Общие правила среза, периода и доступа
- **Часовой пояс и полуоткрытый интервал:** `Asia/Dushanbe` (`UTC+5`), полуоткрытый интервал `[startDate, endExclusive)` — `[YYYY-MM-DDT00:00:00.000+05:00, (YYYY-MM-DD + 1d)T00:00:00.000+05:00)`, корректно включающий микросекундные записи до полуночи.
- **Пагинация и защитный лимит:** выборки `leads`, `deals`, `tasks`, `lead_communications`, `lead_stage_history` читаются стабильной keyset-пагинацией (`id > lastId`, `ORDER BY id ASC`) с применением проектных фильтров в запросе БД; при превышении защитного лимита (`50 000` строк) возвращается явная ошибка `413 ANALYTICS_LIMIT_EXCEEDED` без тихой обрезки.
- **Срез и повторный расчёт:** внутри одного запроса сводки или экспорта Excel используется единый набор данных; между запросами передаётся `dataVersionHash` (`snapshotHash` по фильтрам, лидам, сделкам, задачам, коммуникациям, истории и планам в стабильном порядке по `id`) и `calculatedAt`, и при изменении данных возвращается `snapshotChanged: true`.
- **Выбранный менеджер (`managerId`):** при выборе конкретного менеджера `summary`, `funnel`, `systemWide`, `drilldown` и `export.xlsx` согласованно отражают только этого менеджера; командные показатели возвращаются отдельно в `teamWide`.
- **Доступ (RBAC & Scope):**
  - `FINANCE_MANAGER` запрещён (`403`).
  - `SALES_MANAGER` получает только персональную аналитику (`summary`, `systemWide`, `funnel`, `managers`, `drilldown`, `export.xlsx`); попытка подменить `managerId` или `projectId` возвращает `403`.
  - Неизвестный `managerId` возвращает `404 MANAGER_NOT_FOUND` без fallback на командную детализацию.
  - Ограниченный пользователь (`all_projects_access !== true`) видит только разрешённые проекты (`user_project_access`); пустой scope или ошибка чтения прав приводят к `403`/`500` (fail-closed).

---

## 2. Режимы аналитики (`F-16`) и 9 канонических этапов
1. **Текущее состояние воронки (`state`):** все **9 канонических этапов** (`NEW`, `IN_PROGRESS`, `NEGOTIATION`, `MEETING_SCHEDULED`, `SHOWING_DONE`, `RESERVED`, `CONTRACT_PREP`, `SIGNED`, `LOST`) — подсчёт **уникальных лидов**; количество действующих `SIGNED`-договоров и расторжений выводится отдельными показателями.
2. **События за период (`events`):** `newLeadsPeriod`, `signedDealsCount` / `salesVolume` (`SIGNED`, `contract_number IS NOT NULL`, `cancelled_at IS NULL`), `cancelledDealsCount`, `lostLeadsCount`.
3. **Когортная конверсия (`cohort`):** уникальные лиды, созданные в периоде; достижение каждого из 9 этапов определяется только по подтверждённой истории переходов `lead_stage_history` и авторитетным бизнес-фактам (`lead_communications` встречи/показы, `deals` бронь/подписание), без синтетического достраивания пропущенных этапов. При отсутствии истории выставляется `hasIncompleteHistory = true`. Несколько `SIGNED`-договоров одного лида считаются как 1 конвертированный лид (`≤ 100%`). События `LOST` определяются по времени перехода `to_stage = 'LOST'` в `lead_stage_history` и исполнителю перехода, а не по `leads.updated_at`.
4. **План-факт (`plan_fact`):** используется реальная схема `sales_plans` (`target_volume_minor`, `scope_type` `DEPARTMENT`/`PROJECT`/`MANAGER`, `period`, `status IN ('APPROVED','ACTIVE_LOCKED')`). При отсутствии плана — `"Не задан"`, при ошибке чтения `sales_plans` — `"Ошибка чтения планов"` (`planReadError`).

---

## 3. Время первого человеческого ответа (`F-17`, `A39`) и дисциплина задач (`GAP-08`)
- **Первый человеческий ответ:** только `first_response_at`, `first_contact_confirmed_at`, `first_contact_at` или подтверждённые человеческие коммуникации в `lead_communications` (`CONNECTED_CALL`, `OUTBOUND_MESSAGE`, `MEETING_DONE`, `SHOWING_DONE` с `actor_user_id IS NOT NULL`). Создание заметки, задачи, сделки и `AUTO_NOTIFICATION` **не** считаются ответом.
- **Атрибуция ответа:** при неизвестном исполнителе (`actor_user_id IS NULL`) ответ **не** приписывается текущему `lead.responsible_user_id`.
- **Процентили (`P50`, `P90`, `P95`):** линейная интерполяция `R-7` (`working_minutes` в окне `08:00–20:00 Asia/Dushanbe`). Лиды без ответа учитываются в `noResponseCount` (без фиктивных нулей); при `< 5` ответов или недоступной таблице коммуникаций выставляется `hasLimitedHistoricalBase = true`.
- **Дисциплина задач (`GAP-08`):** точный срок (`due_date_only = false` + `due_at`) сравнивается с `due_at`; `date-only` (`due_date`) — с `18:00:00 Asia/Dushanbe` (`+05:00`); задачи **без срока** учитываются в `tasksCompletedWithoutDue` и не засчитываются автоматически выполненными вовремя.
