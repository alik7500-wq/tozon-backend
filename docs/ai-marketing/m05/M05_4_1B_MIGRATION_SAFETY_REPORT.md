# M05.4.1B — Migration 092 Safety & Protected Access Audit Report

**Дата:** `17.12.2026` · **Ветка:** `feat/ai-marketing` · **Аудируемые файлы:**
- `server/src/db/migrations/092_marketing_readonly_analytics_layer.sql`
- `server/src/db/migrations/092_marketing_readonly_analytics_layer.verify.sql`
- `server/src/db/migrations/092_marketing_readonly_analytics_layer.down.sql`

---

## 1. Аудит безопасности миграции `092` для действующей CRM (§2)

| Проверка | Статус | Подтверждение |
|---|---|---|
| Изменение существующих финансовых таблиц (`public.*`) | **ОТСУТСТВУЕТ (PASS)** | Миграция `092` не содержит `ALTER TABLE`, `DROP`, `INSERT`, `UPDATE`, `DELETE` на `public.*` |
| Изменение существующих RLS и прав сотрудников CRM | **ОТСУТСТВУЕТ (PASS)** | Ни одна политика RLS или привилегия ролей `authenticated`, `anon`, `service_role`, `postgres` на `public.*` не изменяется |
| Глобальные `REVOKE`, способные нарушить CRM | **ОТСУТСТВУЮТ (PASS)** | `REVOKE ... ON ALL TABLES/SEQUENCES/FUNCTIONS IN SCHEMA public` применяется **исключительно** к новой роли `tozon_marketing_readonly`; `REVOKE ... FROM PUBLIC/anon/authenticated` — **только** на новую схему `marketing_readonly` |
| Изменение существующих функций и триггеров | **ОТСУТСТВУЕТ (PASS)** | 0 изменений существующих функций и триггеров |
| Транзакционность применения | **PASS** | Обёрнуто в `BEGIN; ... COMMIT;` (любая ошибка полностью откатывает транзакцию) |
| Повторный запуск (идемпотентность) | **PASS** | Проверено двойным запуском подряд в PGlite (`m05_4_1b_preflightAndHardening.test.js`) |
| Конфликт номеров миграций с Codex / `main` | **ОТСУТСТВУЕТ (PASS)** | В `main` и Codex используются временные метки (`2026...`) и номера `<= 082`; диапазон `083–092` занят исключительно веткой `feat/ai-marketing` |
| Безопасный откат исключительно объектов `092` | **PASS** | `092_marketing_readonly_analytics_layer.down.sql` удаляет только схему `marketing_readonly` и роль `tozon_marketing_readonly`; проверено в PGlite (100% сохранность `public.deals`) |

---

## 2. Аудит защищённого доступа всех 6 представлений (§3)

- **Владельцы представлений и RLS:** все 6 представлений создаются владельцем схемы (definer-mode без `security_invoker`), поэтому роль `tozon_marketing_readonly` не требует и не получает никаких прав на исходные таблицы `public.*`.
- **Эффективные права через `PUBLIC` и `SECURITY DEFINER` функции:** `M05_4_1B_PRODUCTION_PREFLIGHT.sql` до внедрения проверяет наличие любых `PUBLIC`-прав на 6 исходных таблицах и `EXECUTE` на `SECURITY DEFINER` функциях в `public` (без разрушительных глобальных `REVOKE`).
- **Блокировка `search_path`:** для `tozon_marketing_readonly` установлено `search_path = marketing_readonly, pg_catalog`; все 6 представлений используют полностью квалифицированные имена (`marketing_readonly.*`, `public.*`).
- **Невозможность записи при `SET default_transaction_read_only = off`:** доказано в PGlite (`m05_4_1b_preflightAndHardening.test.js`) — даже после `SET default_transaction_read_only = off; SET search_path = public;` любые `INSERT`/`UPDATE`/`DELETE`/`CREATE TABLE` и запись в `allowed_projects` завершаются ошибкой `42501 permission denied`.
- **Невозможность обхода `allowed_projects`:** `INNER JOIN marketing_readonly.allowed_projects ap ON ap.project_id = p.id AND ap.is_active = TRUE` встроен в SQL каждого из 6 представлений; у `tozon_marketing_readonly` нет прав на `allowed_projects`.
- **Невозможность извлечения ПДн через детализацию агрегатов:** все 6 представлений возвращают только агрегаты по `(organization_id, project_id, contour_code, status/method/source/currency)` без `deal_id`, `buyer_id`, `lead_id`, ФИО, телефонов, email, паспортов и комментариев.
