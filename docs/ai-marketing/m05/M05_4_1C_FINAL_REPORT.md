# M05.4.1C — Live Production Preflight & Backup Verification Report

**Дата:** `17.12.2026` (Asia/Dushanbe) · **Ветка:** `feat/ai-marketing`  
**Целевой проект (только read-only preflight):** Production CRM `yeslzrrcwgcqfxhgbrqk`  
**Миграция `092`:** **НЕ ПРИМЕНЯЛАСЬ (ЗАПРЕЩЕНО)**

---

## 1. Аудит готовности SQL-файлов (без обхода ограничений доступа)

- В среде агента отсутствует выделенное read-only подключение с минимальными правами к `yeslzrrcwgcqfxhgbrqk`; привилегированные ключи (`SUPABASE_KEY` / админ-доступ) намеренно **не использовались**.
- Проверены оба готовых read-only SQL-файла (0 операций записи, 0 DDL, 0 изменения прав, 0 ПДн, обёрнуты в `BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '5000ms';`, проверены в PGlite):
  1. `docs/ai-marketing/m05/M05_4_1B_PRODUCTION_PREFLIGHT.sql` — проверка версии PG, 6 таблиц, 41 столбца/типов, конфликтов имён, RLS/`PUBLIC` ACL, `PUBLIC` `SECURITY DEFINER` функций и индексов.
  2. `docs/ai-marketing/m05/M05_4_1C_PRODUCTION_BASELINE.sql` — фиксация обезличенных контрольных показателей по ЖК и раздельным контурам `CONTOUR_AB` / `CONTOUR_VG` с отсечками `max_deal_id`, `max_payment_id`, `max_schedule_id` для 100% сопоставимости до и после будущей миграции даже при активной работе менеджеров CRM.

---

## 2. Обязательные статусы M05.4.1C (10 статусов)

| Статус | Значение | Основание |
|---|---|---|
| **PRODUCTION PREFLIGHT** | **`UNVERIFIED`** | SQL-файл проверен и готов; ожидает запуска владельцем в SQL Editor `yeslzrrcwgcqfxhgbrqk` |
| **PRODUCTION SCHEMA COMPATIBILITY** | **`UNVERIFIED`** | Будет подтверждено выводом `SOURCE_TABLES_PRESENT` и `VIEW_COLUMN_AND_TYPE_COMPATIBILITY` из `M05_4_1B_PRODUCTION_PREFLIGHT.sql` |
| **PRODUCTION EFFECTIVE PRIVILEGES** | **`UNVERIFIED`** | Будет подтверждено выводом `SOURCE_TABLES_RLS_AND_PUBLIC_ACL` и `PUBLIC_SECURITY_DEFINER_FUNCTIONS` |
| **MIGRATION CONFLICT** | **`PASS`** *(репозиторий)* / **`UNVERIFIED`** *(облако)* | В репозитории `main`/Codex конфликта номера `092` нет; отсутствие схемы `marketing_readonly` и роли `tozon_marketing_readonly` в облаке подтвердит `NO_SCHEMA_OR_ROLE_CONFLICT` |
| **BACKUP READINESS** | **`UNVERIFIED`** | Ожидает проверки владельцем в Supabase Dashboard `yeslzrrcwgcqfxhgbrqk` → *Database → Backups* (тариф, дата/время последнего бэкапа, доступность восстановления) |
| **BASELINE READINESS** | **`PASS`** *(SQL готов)* / **`UNVERIFIED`** *(снимок)* | `M05_4_1C_PRODUCTION_BASELINE.sql` проверен в PGlite с отсечками `MAX(id)` и разделением `CONTOUR_AB` / `CONTOUR_VG` |
| **EXISTING CRM PROTECTION** | **`PASS`** | Ни один изменяющий SQL в Production не выполнялся |
| **MIGRATION 092 READY** | **`UNVERIFIED`** | Станет `PASS` после получения результатов Preflight, Backup и Baseline от владельца |
| **M05.4.1C** | **`PARTIAL`** | SQL Preflight и Baseline готовы и проверены в PGlite; ожидает вывода владельца из Production SQL Editor и Dashboard Backups |
| **PRODUCTION DEPLOY** | **`BLOCKED`** | Применение `092`, создание ролей и Production Deploy заблокированы до отдельного разрешения владельца |
