# M05.4.1D — Production Execution Checklist for Migration 092

**Статус:** **`DEFERRED_AWAITING_SUPABASE_EU_INCIDENT_RESOLVED_AND_OWNER_APPROVAL`**  
**Целевой проект:** Production CRM `yeslzrrcwgcqfxhgbrqk` (PostgreSQL `17.6`)  
**Изменения исходных финансовых таблиц `public.*`:** **`0`** (миграция `092` создаёт исключительно схему `marketing_readonly` и роль `tozon_marketing_readonly`).

---

## 0. Обязательный Pre-Gate (проверить перед запуском)

1. **Статус Supabase:** проверить `https://status.supabase.com/api/v2/summary.json` → убедиться, что инцидент `Delayed project operations in EU regions` закрыт (`ACTIVE_INCIDENTS = 0`). При активном инциденте в EU-регионах миграцию **не выполнять**.
2. **Актуальность Git и SHA256 SQL-файлов (`feat/ai-marketing`):**
   - `092_marketing_readonly_analytics_layer.sql`: `98ebc2659a61a002180381b170129aaff54e1365d57d566fb82ccf712d035011`
   - `092_marketing_readonly_analytics_layer.verify.sql`: `39af00517f90dc3d5695eb33441d415de793d8647b757a9b3190e0edf711721c`
   - `092_marketing_readonly_analytics_layer.down.sql`: `855fb6828927d848aecf513bedcc5c8fba6070dfe2a3ca182e89924d4fd00b4d`
3. **Бэкап Production:** подтвердить актуальную копию Supabase Pro (`yeslzrrcwgcqfxhgbrqk`) и при необходимости сделать дополнительный логический снимок в `D:\TOZON_BACKUPS\PRODUCTION_CRM\` (вне Git).

---

## 1. Последовательность действий владельца (после отдельного разрешения)

### Шаг 1. Контрольный снимок ДО миграции (вкл. контроль записей `<= MAX(id)`)
Выполнить `READ ONLY` запрос в SQL Editor `yeslzrrcwgcqfxhgbrqk` для фиксации контрольных сумм существующих записей ниже отсечек (`127 / 852 / 3524`):
```sql
BEGIN TRANSACTION READ ONLY;
SET LOCAL statement_timeout = '5000ms';
SELECT
  (SELECT COUNT(*)::int FROM public.deals WHERE id <= 127) AS deals_le_127,
  (SELECT md5(COALESCE(string_agg(md5(to_jsonb(d)::text), ',' ORDER BY id), '')) FROM public.deals d WHERE id <= 127) AS deals_le_127_md5,
  (SELECT COUNT(*)::int FROM public.payments WHERE id <= 852) AS payments_le_852,
  (SELECT md5(COALESCE(string_agg(md5(to_jsonb(p)::text), ',' ORDER BY id), '')) FROM public.payments p WHERE id <= 852) AS payments_le_852_md5,
  (SELECT COUNT(*)::int FROM public.deal_payment_schedules WHERE id <= 3524) AS schedules_le_3524,
  (SELECT md5(COALESCE(string_agg(md5(to_jsonb(s)::text), ',' ORDER BY id), '')) FROM public.deal_payment_schedules s WHERE id <= 3524) AS schedules_le_3524_md5;
COMMIT;
```

### Шаг 2. Применение миграции `092` (в транзакции `BEGIN; ... COMMIT;`)
Выполнить `server/src/db/migrations/092_marketing_readonly_analytics_layer.sql` в SQL Editor `yeslzrrcwgcqfxhgbrqk`. Ожидаемый результат: `Success. No rows returned`.

### Шаг 3. Регистрация разрешённых ЖК (исключая `POPUTKI.ONLINE`)
```sql
INSERT INTO marketing_readonly.allowed_projects (organization_id, project_id, is_active)
VALUES (1, 3, TRUE), (1, 4, TRUE)
ON CONFLICT (project_id) DO UPDATE SET is_active = TRUE;
```

### Шаг 4. Безопасная настройка пароля роли (без передачи в чат и Git)
```sql
ALTER ROLE tozon_marketing_readonly WITH PASSWORD '<СГЕНЕРИРОВАННЫЙ_32+_СИМВОЛЬНЫЙ_ПАРОЛЬ>';
```

### Шаг 5. Аудит безопасности новой роли (`7/7 PASS`)
Выполнить `server/src/db/migrations/092_marketing_readonly_analytics_layer.verify.sql` → все 7 строк должны вернуть `PASS`.

### Шаг 6. Контрольный снимок ПОСЛЕ миграции
Повторить запрос из Шага 1 и сравнить `deals_le_127_md5`, `payments_le_852_md5`, `schedules_le_3524_md5` (при отсутствии параллельных правок старых строк сотрудниками — 100% совпадение; при изменении старой строки сотрудником зафиксировать timestamp правки без вмешательства).

### Шаг 7. Проверка работоспособности действующей TOZON CRM
Войти в боевой интерфейс TOZON CRM, проверить загрузку шахматки, сделок, ПКО и отчётов (0 ошибок).

### Шаг 8. Подключение к M05.4.2 (только после прохождения Шагов 1–7)
Настроить `MARKETING_PROD_READONLY_DATABASE_URL` в изолированной среде сверки (под ролью `tozon_marketing_readonly`, без `postgres`/`service_role`) и приступить к M05.4.2 по отдельному разрешению.

---

## 2. Условия немедленного отката (Stop-the-Line)

Немедленно выполнить `server/src/db/migrations/092_marketing_readonly_analytics_layer.down.sql` (`DROP SCHEMA marketing_readonly CASCADE` + `DROP ROLE tozon_marketing_readonly`), если:
- `092_marketing_readonly_analytics_layer.verify.sql` вернул хотя бы один `FAIL`;
- обнаружен любой доступ `tozon_marketing_readonly` к таблицам `public.*` или неразрешённому проекту;
- выявлена любая ошибка или деградация в действующей TOZON CRM.
