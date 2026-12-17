# M05.4.1A — Production Deployment Plan (AWAITING OWNER APPROVAL)

**Статус:** **`NOT_EXECUTED — PRODUCTION BLOCKED`**  
Применение в Production (`yeslzrrcwgcqfxhgbrqk`) разрешается **только** после отдельного письменного утверждения владельца.

---

## 1. План резервного копирования перед внедрением
1. Проверить наличие свежего автоматического бэкапа Production в Supabase Dashboard (`yeslzrrcwgcqfxhgbrqk` → *Database → Backups*).
2. При необходимости выполнить логический snapshot схемы (`pg_dump --schema=public --schema-only`) вне Git-репозиториев.
3. Примечание: миграция `092` **не изменяет** ни одной таблицы `public.*` — она создаёт только изолированную схему `marketing_readonly` и роль `tozon_marketing_readonly`.

## 2. Порядок внедрения владельцем (после отдельного разрешения)
1. Открыть **Supabase SQL Editor** проекта Production CRM (`yeslzrrcwgcqfxhgbrqk`).
2. Выполнить `server/src/db/migrations/092_marketing_readonly_analytics_layer.sql` в транзакции `BEGIN; ... COMMIT;`.
3. **Задать стойкий пароль роли без передачи в чат:**
   ```sql
   ALTER ROLE tozon_marketing_readonly WITH PASSWORD '<СГЕНЕРИРОВАННЫЙ_СЛОЖНЫЙ_ПАРОЛЬ>';
   ```
4. Зарегистрировать разрешённые коммерческие ЖК в `marketing_readonly.allowed_projects` (исключая `POPUTKI.ONLINE`):
   ```sql
   INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id, is_active)
   VALUES (1, 3, TRUE)
   ON CONFLICT (project_id) DO UPDATE SET is_active = TRUE;
   ```
5. Выполнить read-only аудит `server/src/db/migrations/092_marketing_readonly_analytics_layer.verify.sql` и подтвердить **7/7 PASS**.
6. Настроить `MARKETING_PROD_READONLY_DATABASE_URL` (формат `postgresql://tozon_marketing_readonly.yeslzrrcwgcqfxhgbrqk:<URL_ENCODED_PASSWORD>@<pooler_host>:5432/postgres?sslmode=require`) локально у владельца или в защищённом окружении без коммита в Git.

## 3. Оценка нагрузки на Production
- Максимум `5` одновременных подключений (`CONNECTION LIMIT 5`), `statement_timeout = 5000ms`, `lock_timeout = 1000ms`, `rate limit = 30 запросов/мин`.
- Все 6 представлений выполняют агрегированный `SELECT` по существующим индексам (`deals`, `payments`, `deal_payment_schedules`) внутри `READ ONLY` транзакций без блокировок записи (`ACCESS SHARE` only). Влияние на операционную работу CRM минимально.
