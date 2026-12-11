# M04.0 — Целевой технический аудит CRM и архитектура M04

- **Этап:** M04.0 (только аудит и проектирование; реализация M04.1 не начата)
- **Среда:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, `feat/ai-marketing`, база `9608a7d811b0faf02c496e0278d9559deb063906`; Frontend `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`)
- **Цель:** Сквозная связь `Meta Ads → рекламная заявка → лид CRM → менеджер → встреча → бронирование → договор → фактические денежные поступления` с максимальным повторным использованием существующих модулей TOZON CRM.

---

## 1. Аудит существующих модулей CRM (повторное использование vs пробелы)

| Модуль CRM | Фактические таблицы / сущности | Ключевые сервисы / репозитории / RPC | Повторное использование в M04 | Недостающие компоненты (M04) |
|---|---|---|---|---|
| **Лиды (`leads`)** | `leads`, `lead_status_history`, `lead_interested_units`, `lead_distribution_settings` | `leads.repository.js`, `leadDomain.js`, `roundRobin.service.js`, `leadSla.service.js`, `leadPoolWorker.service.js` | **ДА:** 9-этапная каноническая воронка (`CANONICAL_STAGES`: `NEW` → `SIGNED` / `LOST`), `fn_select_and_assign_lead_atomic`, SLA `09:00–18:00 Asia/Dushanbe` (15 мин) | Нет неизменяемой таблицы рекламных касаний (`leadgen_id`, `campaign_id`, `adset_id`, `ad_id`, `form_id`, `utm_*`) |
| **Приём лидов (`lead-intake`)** | `leads`, `contacts` | `intake.service.js`, RPC `crm_intake_lead`, `crm_intake_matches` | **ДА:** идемпотентный паттерн приёма и нормализации телефонов | Нет адаптера для Meta Webhook `leadgen` и очереди повторной синхронизации |
| **Клиенты (`contacts`)** | `contacts` (`organization_id`, `full_name`, `phone`) | `ContactsService.resolveOrCreateActiveContactResult()` | **ДА:** разрешение контакта по телефону с защитой `AMBIGUOUS` (не сливает разных людей по имени) | Нет поля `first_touch_attribution_id` / связи с историей рекламных касаний |
| **Сделки и брони (`deals`, `contracts`)** | `deals`, `units` → `floors` → `sections` → `buildings` → `projects` | `deals.repository.js`, `projectCustomerAccess.js` | **ДА:** статусы `DRAFT`, `RESERVED`, `SIGNED`, `CANCELLED`/`TERMINATED`, `lead_id`, `responsible_user_id`, `final_price_minor` | Нет таблицы детерминированной рекламной атрибуции сделки (`mkt_deal_attributions`) с моделью First/Last Touch |
| **Источники продаж (`reports`)** | `deals.sales_source`, `dictionaries` (`MARKETING_PARTNER`) | `reports/marketingAttribution.service.js` | **ДА (сохранить без изменений):** `SALES_SOURCES` (`DIRECT`, `MARKETER`, `UNSPECIFIED`) и комиссии партнёров | Отделить партнёрские комиссии (`SALES_SOURCES`) от цифровой рекламной атрибуции (`Meta Ads`, `UTM`) |
| **Платёжные графики и ПКО (`finance`)** | `deal_payment_schedules`, `payments`, `cash_desks` | `customerPko.js` (`isCustomerPko`, `isVoidedPko`), `accountingScope.js` (`AB`/`VG`), `barterRealization.js` | **ДА (read-only):** единственная финансовая истина; строгая фильтрация наличных/безналичных ПКО, исключение бартера, аннулированных ПКО и переводов | Нет read-only агрегатора финансовой атрибуции по `campaign_id` / `ad_id` / `project_id` |
| **Менеджеры и RBAC (`users`, `auth`)** | `users` (`is_sales_rep`, `is_active`, `all_projects_access`), `user_project_access` | `middleware/sectionAccess.js`, `marketing/rbac/marketingAccess.js` | **ДА:** `access.v2` матрица + fail-closed проектный доступ (`066`) | Добавить гранулярные права M04 (`marketing.leads.*`, `marketing.attribution.*`, `marketing.finance.view`) без авто-расширения прав |
| **Outbox (`outbox`)** | `outbox_events` | `outboxWorker.service.js` | **ДА:** шаблон транзакционной очереди и ретраев | Выделенная таблица очереди входящих рекламных событий (`mkt_lead_ingest_queue`) + DLQ |
| **Instagram Direct (`integrations`)** | `instagram_*` | `instagram-webhook.processor.js`, `social-token-crypto.js` (`AES-256-GCM`) | **ДА (только `social-token-crypto.js`):** шифрование Page Access Token. **Instagram Direct НЕ трогать!** | Отдельный endpoint и процессор для Meta Lead Ads (`TOZON AI Marketing` App), полностью изолированный от Direct |
| **Marketing & AI (`marketing`)** | Черновики `083`, `084` (PGlite) | `MetaMarketingPlatformAdapter` (M01), Dashboard (M02), AI Targeting (M03) | **ДА:** расходы/клики/лиды Meta (`ads_read`), `Asia/Dushanbe`, Excel-экспорт | Подключение реальных CRM-лидов и сделок в подраздел `Воронка продаж` (M04) |

---

## 2. Целевая архитектура M04 (изолированный модуль + reuse ядра)

```mermaid
flowchart LR
  META["Meta Lead Ads\n(FB / IG Instant Forms)"] -->|"POST /api/marketing/webhooks/meta-leadgen\n(X-Hub-Signature-256)"| WH["MetaLeadWebhookController\n(Fast 200 ACK + Enqueue)"]
  POLL["Missed Lead Recovery Job\n(GET /{form_id}/leads)"] --> Q
  WH --> Q["mkt_lead_ingest_queue\n(Idempotent by leadgen_id + DLQ)"]
  Q --> WORKER["LeadIngestWorker\n(GET /{leadgen_id} via Page Token)"]
  WORKER --> DEDUP["2-Level Deduplication\n(Tech: leadgen_id | Bus: phone + project)"]
  DEDUP --> TOUCH["mkt_lead_touchpoints\n(Immutable History)"]
  DEDUP --> CRM_LEAD["Existing CRM Leads & Contacts\n(crm_intake_lead + ContactsService)"]
  CRM_LEAD --> DIST["Existing RoundRobinService\n& LeadSlaService (read/reuse)"]
  CRM_LEAD --> DEALS["Existing CRM Deals & Contracts\n(Read-Only Link)"]
  DEALS --> FIN["Existing CRM Finance / PKO\n(isCustomerPko, !isVoidedPko, No Barter)"]
  TOUCH --> ATTR["AttributionEngine\n(First Touch & Last Paid Touch)"]
  DEALS --> ATTR
  FIN --> ATTR
  ATTR --> UI["Marketing Dashboard\n→ Рекламные заявки (M04 UI)"]
```

---

## 3. Проектирование интерфейса (`Marketing → Рекламные заявки`, §15)

- **Не создаём дублирующую воронку продаж:** работа менеджера со стадиями, задачами и сделками остаётся в существующем разделе CRM «Лиды / Воронка».
- В разделе `/marketing` активируется вкладка **«Рекламные заявки»** (ранее запланированный M04) со следующими элементами:
  1. **Фильтры:** ЖК (в пределах `allowed_project_ids`), период (`Asia/Dushanbe`), источник (`FB_LEAD_ADS`, `IG_LEAD_ADS`, `WEBSITE`, `DIRECT`, и др.), кампания, менеджер, статус обработки, наличие ошибок синхронизации.
  2. **Таблица рекламных заявок:** Дата поступления, Источник, ЖК, Кампания / Группа / Объявление / Форма, Контакт (маскируется при отсутствии прав), Менеджер, Время реакции (SLA), Статус обработки (`NEW`..`SIGNED`/`LOST`), Связанный договор (`contract_number`), Финансовый результат (Сумма договора / Факт ПКО — только при праве `marketing.finance.view`), Статус синхронизации (`SYNCED` / `DUPLICATE` / `DLQ`).
  3. **Панель диагностики синхронизации (Admin/Marketer):** счётчик очереди, DLQ с кнопкой безопасного ручного replay, дата последней сверки пропущенных заявок.
