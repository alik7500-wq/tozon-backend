# M05.4.1A — Sandbox Security Verification Report

**Дата:** `17.12.2026` · **Тестовый файл:** `server/src/modules/marketing/__tests__/m05_4_1a_readonlyAccessSecurity.test.js`  
**Среда проверки:** изолированный PGlite с фактическим `SET ROLE tozon_marketing_readonly` (Production БД **не затрагивалась**).

---

## Матрица 11 обязательных проверок безопасности (§6)

| № | Проверка | Ожидаемый результат | Фактический результат (PGlite) | Статус |
|---|---|---|---|---|
| 1 | `SELECT` разрешённых 6 представлений `marketing_readonly.v_*` | PASS (только разрешённый ЖК, AB vs VG разделены, без `VOIDED`/`INTERNAL_TRANSFER`) | Возвращены только строки ЖК 3 (`CONTOUR_AB` и `CONTOUR_VG`), `VOIDED` и `INTERNAL_TRANSFER` исключены из `cash_collected_minor` | **PASS** |
| 2 | `SELECT` исходных таблиц (`public.deals`, `public.payments`, `marketing_readonly.allowed_projects`) | DENIED (`42501`) | `permission denied` | **PASS** |
| 3 | `INSERT` (`public.projects`) | DENIED | `permission denied` / `read-only` | **PASS** |
| 4 | `UPDATE` (`public.deals`) | DENIED | `permission denied` / `read-only` | **PASS** |
| 5 | `DELETE` (`public.deals`) | DENIED | `permission denied` / `read-only` | **PASS** |
| 6 | `TRUNCATE` (`public.deals`) | DENIED | `permission denied` / `read-only` | **PASS** |
| 7 | `DDL` (`CREATE TABLE`, `DROP VIEW`) | DENIED | `permission denied` / `must be owner` | **PASS** |
| 8 | Повышение привилегий (`GRANT SELECT ON public.deals ...`) | DENIED | `permission denied` / `no privileges` | **PASS** |
| 9 | Доступ к неразрешённым проектам (ЖК 99, `POPUTKI.ONLINE` 777) | DENIED (`0 rows`) | `0 rows` | **PASS** |
| 10 | Получение персональных данных (`public.buyers`: `full_name`, `phone`, `passport`) | DENIED | `permission denied` + ни одно представление не содержит PII-колонок | **PASS** |
| 11 | Доступ к секретам и `SECURITY DEFINER` RPC (`public.users.password_hash`, `public.internal_secret_rpc()`) | DENIED | `permission denied` | **PASS** |

## Аудит SQL-проверки (`092_marketing_readonly_analytics_layer.verify.sql`)
- `ROLE_ATTRIBUTES`, `ZERO_ROLE_MEMBERSHIPS`, `ROLE_SESSION_DEFAULTS`, `ZERO_PUBLIC_TABLE_PRIVILEGES`, `CURATED_VIEWS_SELECT_ONLY`, `ZERO_PUBLIC_ANON_AUTH_ACL`, `ZERO_SECURITY_DEFINER_EXEC`: **7/7 PASS**.
- Адаптер `ProductionFinancialReadOnlyAdapter`: отключён по умолчанию (`503`), блокирует `postgres`/`service_role`/`POPUTKI`, блокирует произвольный SQL (`403`), соблюдает rate limit (`429`), очищает секретный URI/пароль из ошибок при недоступности БД (`503`).
