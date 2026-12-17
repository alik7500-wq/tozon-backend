# M05.4.1B — Production Deployment Checklist & Backup Plan (`yeslzrrcwgcqfxhgbrqk`)

**Статус:** **`AWAITING_OWNER_APPROVAL — DO NOT EXECUTE YET`**

---

## 1. План резервного копирования именно Production CRM (`yeslzrrcwgcqfxhgbrqk`)

> [!CAUTION]
> Локальный бэкап Marketing Sandbox (`sxhbruwgjaeoritzpmkh`) **НЕ является** резервной копией Production CRM и **не может** использоваться взамен неё.

**Критерии подтверждения актуального бэкапа Production перед миграцией `092`:**
1. В **Supabase Dashboard → Production (`yeslzrrcwgcqfxhgbrqk`) → Database → Backups** подтверждено наличие свежего завершённого бэкапа (или точки PITR) возрастом не более 24 часов, статус `Completed`.
2. Если на тарифе Production автоматические бэкапы недоступны — владелец самостоятельно выполняет логический `pg_dump` схемы и критических данных Production `yeslzrrcwgcqfxhgbrqk` через Session Pooler в отдельный защищённый локальный каталог вне Git (`D:\TOZON_BACKUPS\PRODUCTION_CRM\`), проверяет размер > 0, вычисляет `SHA256` и подтверждает читаемость заголовка/схемы (без восстановления поверх Production).

---

## 2. Последовательность внедрения из 10 шагов (§6)

1. **Production Preflight:** владелец выполняет `M05_4_1B_PRODUCTION_PREFLIGHT.sql` в SQL Editor `yeslzrrcwgcqfxhgbrqk` (строго `READ ONLY`, `statement_timeout = 5000ms`, Zero-PII) и подтверждает `SOURCE_TABLES_PRESENT = PASS`, `VIEW_COLUMN_AND_TYPE_COMPATIBILITY = PASS`, `NO_SCHEMA_OR_ROLE_CONFLICT = PASS`.
2. **Подтверждение актуального бэкапа Production** (см. раздел 1 выше).
3. **Контрольные финансовые показатели до миграции:** владелец фиксирует контрольные счётчики/итоги действующей CRM в интерфейсе TOZON CRM (количество активных договоров, общая касса по ЖК).
4. **Применение миграции `092` (только после отдельного разрешения):** выполнение `092_marketing_readonly_analytics_layer.sql` в транзакции `BEGIN; ... COMMIT;` + регистрация разрешённых ЖК в `marketing_readonly.allowed_projects` (исключая `POPUTKI.ONLINE`).
5. **Проверка безопасности новой роли:** выполнение `092_marketing_readonly_analytics_layer.verify.sql` → ожидается **7/7 PASS**.
6. **Проверка работоспособности действующей CRM:** вход в действующий интерфейс TOZON CRM, проверка шахматки, сделок, ПКО и отчётов (0 ошибок).
7. **Сверка контрольных показателей до и после миграции:** 100% совпадение (миграция `092` не меняет данные).
8. **Безопасная настройка пароля новой роли:** владелец задаёт стойкий пароль напрямую в SQL Editor (`ALTER ROLE tozon_marketing_readonly WITH PASSWORD '...';`) без передачи пароля в чат и без сохранения в Git.
9. **Подключение Marketing Sandbox к аналитическому слою:** безопасная передача `MARKETING_PROD_READONLY_DATABASE_URL` в изолированную среду сверки (адаптер `ProductionFinancialReadOnlyAdapter` без переключения на `postgres`/`service_role`).
10. **Выполнение M05.4.2:** автоматизированная read-only сверка по 11 направлениям.

---

## 3. Условия немедленной остановки и отката (Stop-the-Line)

Немедленно **ОСТАНОВИТЬСЯ** (и при необходимости выполнить `092_marketing_readonly_analytics_layer.down.sql`), если:
- `M05_4_1B_PRODUCTION_PREFLIGHT.sql` вернул `FAIL` по `SOURCE_TABLES_PRESENT` или `VIEW_COLUMN_AND_TYPE_COMPATIBILITY`;
- не подтверждён актуальный бэкап Production `yeslzrrcwgcqfxhgbrqk`;
- `092_marketing_readonly_analytics_layer.verify.sql` вернул хотя бы один `FAIL`;
- на шаге 6 выявлена любая ошибка или деградация в работе действующей CRM;
- при проверке роли `tozon_marketing_readonly` обнаружен доступ к любой таблице `public.*` или неразрешённому проекту.
