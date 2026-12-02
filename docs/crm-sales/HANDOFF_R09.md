# HANDOFF_R09.md — R09.1 и план завершения R09

## Матрица приёмки R09.1
| Проверка | Реализация / тест | Среда | Статус |
|---|---|---|---|
| Переназначение между чтением и записью эффекта -> `RECIPIENT_STALE_REASSIGNED`, 0 эффектов на старого менеджера | `fn_apply_outbox_effect` (`070_r09_1_consistency.test.js`) | PGlite | `PASS` |
| Задержанная очередь и повтор без продления SLA; точные `meeting_at` / `callback_at` | `OutboxWorkerService` (`070_r09_1_consistency.test.js`) | PGlite | `PASS` |
| Исторический импорт -> новое живое обращение обрабатывается по обычным правилам | `070_r09_1_consistency.test.js` | PGlite | `PASS` |
| Диагностика (`isOutboxWorkerActive` / `getDiagnostics`): все 4 сочетания флагов | `OutboxWorkerService` (`070_r09_1_consistency.test.js`) | PGlite | `PASS` |
| Фактическое выполнение `runOnce`: все 4 сочетания флагов (`0` захватов/эффектов без обоих `true`, `last_success_at` не обновляется) | `OutboxWorkerService.runOnce` (`071_r09_1_1_outbox_gate.test.js`) | PGlite | `PASS` |
| Ошибка чтения `crm_outbox_settings` -> `SETTINGS_READ_ERROR`, блокировка захвата и `last_success_at = NULL` | `OutboxWorkerService.runOnce` (`071_r09_1_1_outbox_gate.test.js`) | PGlite | `PASS` |
| `POST /api/outbox/run-once`: `ignore_enabled="false"` -> `400`, `ADMIN` + `settings.manage`, журнал `actorUserId` + `workerId` | `outbox.router.js` (`071_r09_1_1_outbox_gate.test.js`) | Express + PGlite | `PASS` |
| CLI `runOutboxCli`: соблюдение выключателей без override и запрет `--force-override` вне `--once` | `run-outbox-worker.js` (`071_r09_1_1_outbox_gate.test.js`) | Node + PGlite | `PASS` |
| Сбой/невалидные ID/non-boolean при замене проектных прав -> полный откат | `fn_set_user_project_access`, `UsersRepository.setProjectAccess` (`070_r09_1_consistency.test.js`) | PGlite | `PASS` |
| Диагностика > 1000 строк в БД и сохранение `last_success_at = NULL` при `leaseLost` | `fn_outbox_diagnostics`, `fn_outbox_preview_cutoff` (`070_r09_1_consistency.test.js`) | PGlite | `PASS` |
| 2-процессный тест на реальном PostgreSQL | — | Staging PostgreSQL | `NOT_RUN` |

## План оставшейся R09
1. **`R09.2` — Сверка всех `F/N/A` с кодом (`DONE`):** полный отчёт и реестр `GAP-01`–`GAP-09` зафиксированы в `docs/crm-sales/R09_2_REQUIREMENTS_AUDIT.md`.
2. **Закрытие `P0`-пробелов (перед `R09.3`/`R09.4`):** `GAP-01`–`GAP-01.3` (`DONE` в PGlite 9/9 + `sales_launch_phase3_6_concurrency` 23/23; `verify-gap01-two-process-pg.mjs` — `NOT_RUN`), `GAP-05` + `GAP-05.1` (`DONE` в UI 6/6 + API PGlite 2/2; browser E2E — `NOT_RUN`), `GAP-08` + `GAP-08.1` (`DONE` в UI 3/3 + API PGlite 4/4; browser E2E — `NOT_RUN`), `GAP-07`–`GAP-07.2` (сохранность данных и симуляция цикла в PGlite `077_gap07_compatible_rollback.test.js` 2/2 — `PASS`; `rollbackWriteGuard.test.js` 5/5 — `PASS`; реальный запуск `261018ef`+`27371824` и `verify-gap07-rollback-pg.mjs` PG/PostgREST — `NOT_RUN`), `GAP-04`–`GAP-04.3` (`DONE` в PGlite `075`–`078` + `intake.contact-link` + UI; live/2-proc — `NOT_RUN`), `GAP-06`–`GAP-06.2` (`DONE` в Unit/Integration `gap06`–`gap06_2` + `sales_automation_v1_2` + UI + `vite build`; live/E2E — `NOT_RUN`), `GAP-03`–`GAP-03.1` (`DONE` в PGlite + Supertest `079_gap03_crm_rules_full_cycle.test.js` + `079_gap03_1_rules_consistency.test.js` + outbox `068`/`071` [18/18] + UI `CrmRulesPanel.test.jsx` [2/2] + `vite build`; live PG/browser E2E — `NOT_RUN`), `GAP-02A`–`GAP-02C.2` (`GAP-02A`–`GAP-02B.1` `PASS` в PGlite/jsdom; `GAP-02C` `PARTIAL` — Playwright Headless Chromium E2E `PASS`, PG `NOT_RUN` [`exit 2`], `A49` `BLOCKED`), `GAP-09A.2` (нагрузочный стенд `load-test-gap09-n02.mjs` согласован с `crm_event_outbox`, триггерами `068`, `{ claimed, done, retried, quarantined, leaseLost, skipped }`, preflight-проверкой контрактов и разделением `apiBenchmarkStatus`/`acceptanceStatus`; unit `5/5 PASS`, живой PG+PostgREST прогон `NOT_RUN` [`exit 2`] — см. [GAP_09_LOAD_TEST_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/GAP_09_LOAD_TEST_REPORT.md)). Все `P0`/`P1` блоки аналитики и дублей в изолированной среде закрыты.

## Инструкция администратору: назначение проектных допусков перед выпуском
1. Войдите под учётной записью `ADMIN` в раздел «Сотрудники и роли доступа».
2. Для каждого существующего менеджера и руководителя нажмите кнопку **«Проекты»** в строке сотрудника.
3. Выберите либо конкретные жилые комплексы, с которыми работает сотрудник, либо явно отметьте **«Все проекты»** (только для сотрудников с полным доступом; не выдавайте глобальный доступ всем подряд).
4. Нажмите **«Сохранить доступ»** и дождитесь подтверждения сервера (изменение допуска не переназначает уже закреплённые лиды, но сразу ограничивает видимость новых и существующих карточек).
3. **`R09.3` — Общий прогон и регрессия (`DONE`):** целевая регрессия CRM-sales `PASS` (backend `25` файлов / `107` тестов, frontend `10` файлов / `44` теста, `vite build`, Call AI Chromium E2E `PASS`; исправлен `071_r09_2_gap01_distribution.test.js`). Подробный разбор полного прогона (`server` `195/235`, `client` `91/100`, `oxlint` `17 errors`) и список блокеров зафиксированы в [R09_3_REGRESSION_REPORT.md](file:///d:/tozon-crm/server/docs/crm-sales/R09_3_REGRESSION_REPORT.md). Остановлено перед `R09.4`.
4. **`R09.4` — Staging, нагрузка и разрешённые живые каналы:** прогон миграций `060–070` на изолированной staging PostgreSQL, 2-процессный конкурентный тест outbox/RoundRobin/R06, замеры `N-02` и живая проверка Meta/Moizvonki/OpenAI при наличии доступов.
5. **`R09.5` — Итоговый предрелизный комплект:** финальный отчёт готовности, список миграций/runbook и передача SHA на merge/deploy владельцу проекта.
