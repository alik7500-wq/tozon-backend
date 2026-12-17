# M05.4.1A — Safe Non-Destructive Rollback Plan

**Скрипт отката:** `server/src/db/migrations/092_marketing_readonly_analytics_layer.down.sql`

---

## 1. Гарантии безопасности отката
- Удаляет **исключительно** схему `marketing_readonly` (включая 6 представлений и таблицу `allowed_projects`) и роль `tozon_marketing_readonly`.
- **Никак не затрагивает** таблицы, индексы, RLS, данные и роли основного ядра TOZON CRM (`public.*`).
- Проверено в изолированном PGlite (`m05_4_1a_readonlyAccessSecurity.test.js`): после отката схема `marketing_readonly` удалена полностью, все записи `public.deals` сохранены на 100%.

## 2. Порядок выполнения отката (при необходимости)
1. Установить `MARKETING_PROD_FINANCE_ADAPTER_ENABLED=false` (мгновенное отключение на уровне приложения).
2. Выполнить `server/src/db/migrations/092_marketing_readonly_analytics_layer.down.sql` в Supabase SQL Editor (`yeslzrrcwgcqfxhgbrqk`).
3. Подтвердить:
   ```sql
   SELECT EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'marketing_readonly') AS schema_exists,
          EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'tozon_marketing_readonly') AS role_exists;
   ```
   Ожидается: `schema_exists = false`, `role_exists = false`.
