# CURRENT_TASK.md

- **ID задачи:** `GAP-02B` — Интерфейс ИИ-анализа звонков в карточке лида (`CallAiTab.jsx`, `LeadDrawer.jsx`, `F-20` / `A48`): честные статусы, постановка только по реальному звонку с устойчивым `idempotency_key`, интерактивные ссылки `fragment_ref`, `uncertainties`/`limitations_json`, редактируемая форма подтверждения задачи по GAP-08 (`Asia/Dushanbe`), безопасный polling и защита от устаревших ответов/403
- **Статус:** `DONE` (`CallAiTab.test.jsx` 4/4 + `TasksPageDueTime.test.jsx` 3/3 + `CrmRulesPanel.test.jsx` 2/2 = 9/9 `PASS` в jsdom + `vite build` `PASS`; backend SHA `0643ab8f6a455396eec08ded43afa6121e73497a` не изменялся; живая приёмка `GAP-02C` с реальными звонками и RU/TJ выборкой `A49` — `NOT_RUN` / `BLOCKED`)
- **Ветки:**
  - `alik7500-wq/tozon-backend`: `feat/crm-sales-completion` (базовая точка отката `origin/main`: `261018ef557e54fbcfd0b31475fcb538c164201f`)
- **Что сделано:**
  - Инвентаризированы миграции `060`–`074`, зафиксированы совместимые сочетания версий приложения и схемы, ограничения и условия безопасного возобновления обработчиков в [R09_GAP07_ROLLBACK_RUNBOOK.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_GAP07_ROLLBACK_RUNBOOK.md).
  - Добавлен идемпотентный неразрушающий скрипт отката приложения [app_rollback_060_074_preserve_data.sql](file:///d:/tozon-crm/server/src/db/migrations/app_rollback_060_074_preserve_data.sql): отключает фоновые воркеры и правила, освобождает активные `PROCESSING` lease без удаления очереди, выравнивает `leads.status` по `SIGNED`-сделкам (legacy `WON` без `SIGNED` → `NEGOTIATION`), переподтверждает закрытые `GRANT`/`RLS`.
  - Добавлен полный PGlite-тест цикла `077_gap07_compatible_rollback.test.js` и скрипт для одноразовой PostgreSQL / PostgREST `verify-gap07-rollback-pg.mjs`.

## Следующая задача
- `R09.3` — Общий прогон и регрессия backend + frontend (все `P0`-блокеры `GAP-01`, `GAP-05`, `GAP-07`, `GAP-08` закрыты в изолированной среде).
