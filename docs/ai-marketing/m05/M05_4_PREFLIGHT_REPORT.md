# M05.4.1 — Production Read-Only Preflight Report (`BLOCKED — FAIL-CLOSED`)

**Дата:** `17.12.2026` (Asia/Dushanbe)  
**Ветка:** `feat/ai-marketing`  
**Backend SHA:** `08ccee6fd332392db7f47ad3d7e998e28cedbe72`  
**Frontend SHA:** `2b8beb23c6cf192aa2d1ddc66019d2d1e72131e2`  
**Marketing Sandbox:** `sxhbruwgjaeoritzpmkh`  
**Production CRM (источник read-only данных):** `yeslzrrcwgcqfxhgbrqk`  
**Количество выполненных запросов к Production CRM:** **`0`** (остановлено на Preflight согласно §4)

---

## 1. Результаты проверок M05.4.1 Preflight

| Проверка | Статус | Детали |
|---|---|---|
| Идентификаторы проектов и веток | **PASS** | Backend `08ccee6` + Frontend `2b8beb2`, обе ветки `feat/ai-marketing`, working tree clean |
| Изоляция Sandbox (`sxhbruwgjaeoritzpmkh`) и Production (`yeslzrrcwgcqfxhgbrqk`) | **PASS** | `Sandbox DB Guard` активен, переменные Sandbox и Production не пересекаются |
| Наличие безопасного подключения с минимальными правами чтения к `yeslzrrcwgcqfxhgbrqk` | **BLOCKED** | В `.env.marketing.local` и `process.env` отсутствует выделенный read-only PostgreSQL URI (`MARKETING_PROD_READONLY_DATABASE_URL`). В `server/.env` присутствуют только `SUPABASE_URL` / `SUPABASE_KEY` (REST-ключ CRM без гарантии минимальных read-only прав и без поддержки SQL `BEGIN TRANSACTION READ ONLY` + `SET LOCAL statement_timeout = '5000ms'`). Использование привилегированного доступа или админ-роли запрещено правилами M05.4.1. |
| Исключение ПДн, Git и логов | **PASS** | Ни один запрос к Production не выполнен; реальные клиентские данные не считывались и не сохранялись |

---

## 2. Безопасные варианты разблокировки M05.4.2 (выбор владельца)

Согласно §4 задания M05.4, выполнение остановлено до выбора владельцем безопасного способа получения обезличенных агрегатов:

1. **Вариант A (рекомендуемый — 0 изменений ролей в Production, 0 передачи кредов агенту):**
   - Владелец самостоятельно выполняет строго агрегированные **Zero-PII** запросы из `M05_3_PRODUCTION_READ_ONLY_PLAN.md` (каждый обёрнут в `BEGIN TRANSACTION READ ONLY; SET LOCAL statement_timeout = '5000ms'; ... COMMIT;`, без ФИО, телефонов, email, паспортов и комментариев) в Supabase SQL Editor проекта `yeslzrrcwgcqfxhgbrqk`.
   - Владелец передаёт агенту **исключительно обезличенные сводные таблицы** (количества, суммы в `*_minor`, коды статусов, валюты, коды корпусов/ЖК).
   - Агент выполняет полную сверку M05.4.2 по 11 направлениям, заполняет `M05_4_FINANCIAL_RECONCILIATION_REPORT.md` и `M05_4_DISCREPANCY_REGISTER.md` без прямого подключения к Production.
2. **Вариант B (локальный read-only скрипт под выделенной read-only ролью):**
   - Требует отдельного разрешения на создание read-only роли в Production (сейчас **запрещено** §7) и локального запуска владельцем со скрытым вводом URI. Поэтому **Вариант A** полностью соответствует всем ограничениям §7 без каких-либо изменений в Production.
