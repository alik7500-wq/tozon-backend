# M05.4.4 — Migration 093 Rollback Plan (Production `yeslzrrcwgcqfxhgbrqk`)

- **Файл отката:** `src/db/migrations/093_marketing_readonly_dq_remediation.down.sql`
- **SHA256:** `11F682A6575213D9B4BBC79AC835AE688E11507CD2E68799A5A826DC0C20733E`
- **Время восстановления (RTO):** `< 5 секунд` (транзакционный `CREATE OR REPLACE VIEW` в схеме `marketing_readonly`).
- **Потеря данных (RPO):** `0` (миграция `093` не изменяет таблицы и строки в `public.*` или `marketing_readonly.allowed_projects`).

---

## 1. Триггеры немедленного отката

Откат выполняется немедленно, если после применения `093` возникло любое из условий:
1. Хотя бы одна из 4 проверок `093_marketing_readonly_dq_remediation.verify.sql` вернула `FAIL`.
2. Роль `tozon_marketing_readonly` потеряла `SELECT` на любое из 6 представлений или получила доступ к `public.*`.
3. Изменились показатели `v_cash_collected_summary`, `v_commercial_deals_summary`, `v_projects_and_contours` или `v_fx_and_attribution_summary` относительно предпускового Baseline.
4. Исчезли действительные (`OVERDUE`, `PAID`, `PARTIAL`, `UPCOMING`) строки графика по подписанным (`SIGNED`) сделкам.

## 2. Порядок выполнения отката

1. Открыть **Supabase SQL Editor** в проекте `yeslzrrcwgcqfxhgbrqk`.
2. Выполнить содержимое `src/db/migrations/093_marketing_readonly_dq_remediation.down.sql` в единой транзакции `BEGIN ... COMMIT`.
   - Скрипт восстанавливает точные определения `v_receivables_and_schedules` и `v_barter_and_compensation_status` из миграции `092`, повторно фиксирует `REVOKE ALL FROM PUBLIC, anon, authenticated` и `GRANT SELECT TO tozon_marketing_readonly`.
3. Выполнить верификацию восстановления состояния `092`:
   - Запустить `src/db/migrations/092_marketing_readonly_analytics_layer.verify.sql` → подтвердить `7/7 PASS`.
   - Запустить `scripts/runM0542LiveReconciliation.ps1` → подтвердить возврат к исходному Baseline (`24` `CANCELLED` строки видны, `6/6` views `PASS`).
   - Проверить `SELECT COUNT(*) FROM marketing_readonly.allowed_projects WHERE is_active = TRUE` → `2` (проекты `3` и `4` сохранены).

## 3. Проверка безопасности отката в PGlite

Откат проверен автоматически в `src/modules/marketing/__tests__/m05_4_3_dqRemediationAndMigration093.test.js`:
- `092` → `093` → `093.verify.sql` (`4/4 PASS`) → `093.down.sql` → полное восстановление поведения `092` без потери записей `allowed_projects` и `public.*`.
