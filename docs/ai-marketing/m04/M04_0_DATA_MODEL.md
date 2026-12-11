# M04.0 — Модель данных рекламной атрибуции, дедупликация и мультипроектность

- **Статус миграций:** проектирование (черновики `085`–`088` **НЕ создаются и НЕ применяются** на этапе M04.0).
- **Принцип:** не изменять существующие финансовые таблицы (`payments`, `deal_payment_schedules`, `cash_desks`) и не ломать существующие `leads`, `contacts`, `deals`.

---

## 1. ER-диаграмма целевой модели M04

```mermaid
erDiagram
  projects ||--o{ mkt_lead_channel_bindings : "1:N (Page/AdAccount/Form per ЖК)"
  mkt_lead_channel_bindings ||--o{ mkt_lead_ingest_queue : "ingests"
  mkt_lead_ingest_queue ||--o| mkt_lead_touchpoints : "produces"
  contacts ||--o{ mkt_lead_touchpoints : "1:N immutable touches"
  leads ||--o{ mkt_lead_touchpoints : "1:N touches per lead"
  contacts ||--o{ leads : "1:N leads per client"
  leads ||--o{ deals : "1:N deals"
  deals ||--o{ mkt_deal_attributions : "First & Last Touch"
  mkt_lead_touchpoints ||--o{ mkt_deal_attributions : "attributed source"
  deals ||--o{ payments : "1:N existing PKO (read-only)"

  mkt_lead_channel_bindings {
    uuid id PK
    bigint project_id FK
    text channel_type
    text meta_page_id
    text meta_ad_account_id
    text meta_form_id
    text encrypted_page_token
    boolean is_active
  }

  mkt_lead_ingest_queue {
    uuid id PK
    bigint project_id FK
    text external_source
    text external_lead_id UK
    text meta_page_id
    text form_id
    text status
    int attempts
    text last_error
    jsonb sanitized_payload
    timestamptz received_at
  }

  mkt_lead_touchpoints {
    uuid id PK
    bigint project_id FK
    bigint crm_lead_id FK
    bigint contact_id FK
    text source_code
    text medium
    text external_lead_id UK
    text meta_page_id
    text meta_ad_account_id
    text campaign_id
    text adset_id
    text ad_id
    text form_id
    text leadgen_id
    text utm_source
    text utm_medium
    text utm_campaign
    text utm_content
    text utm_term
    boolean is_first_touch
    timestamptz external_created_at
    timestamptz crm_received_at
  }

  mkt_deal_attributions {
    uuid id PK
    bigint project_id FK
    bigint deal_id FK
    bigint contact_id FK
    bigint crm_lead_id FK
    text attribution_model
    uuid touchpoint_id FK
    text source_code
    text campaign_id
    text adset_id
    text ad_id
    timestamptz attributed_at
  }
```

---

## 2. Канонический справочник источников заявок (12 источников, §6)

| `source_code` | Название | `medium` по умолчанию | Приоритет M04 |
|---|---|---|---|
| `FACEBOOK_LEAD_ADS` | Facebook Lead Ads | `paid_social` | **M04.1 (Приоритет 1)** |
| `INSTAGRAM_LEAD_ADS` | Instagram Lead Ads | `paid_social` | **M04.1 (Приоритет 1)** |
| `WEBSITE` | Сайт | `web_form` / `cpc` | M04.3 (UTM webhook) |
| `INSTAGRAM_DIRECT` | Instagram Direct | `social_dm` | Read-only связь (модуль Direct не менять!) |
| `WHATSAPP` | WhatsApp | `messenger` | Расширение |
| `TELEGRAM` | Telegram | `messenger` | Расширение |
| `PHONE_CALL` | Телефонный звонок | `offline_call` | Существующий модуль `calls` |
| `MANUAL_MANAGER` | Ручной ввод менеджером | `manual` | Существующие `leads` |
| `MARKETER` | Маркетолог / партнёр | `partner` | Существующий `SALES_SOURCES.MARKETER` |
| `REFERRAL` | Рекомендация | `referral` | Существующие `leads` |
| `ORGANIC` | Органический трафик | `organic` | Расширение |
| `UNSPECIFIED` | Неопределённый источник | `unknown` | Fallback |

---

## 3. Предлагаемые миграции (черновики для M04.1, НЕ применять на M04.0)

- **`085_mkt_lead_channel_bindings.sql`** — привязка ЖК (`project_id`) к `meta_page_id`, `meta_ad_account_id`, опциональному `meta_form_id`, зашифрованный `encrypted_page_token` (`AES-256-GCM`), настройки SLA по проекту (`sla_first_contact_minutes`, по умолчанию `15`), `is_active`. Исключение `POPUTKI.ONLINE` на уровне конфигурации (только проекты `projects` строительной компании TOZON).
- **`086_mkt_lead_ingest_queue.sql`** — идемпотентная очередь входящих заявок (`UNIQUE (external_source, external_lead_id)`), статусы `PENDING`, `PROCESSING`, `SYNCED`, `DUPLICATE_TOUCH`, `AMBIGUOUS_CONTACT`, `FAILED`, `DLQ`, поля `attempts`, `next_retry_at`, `last_error`, `received_at`.
- **`087_mkt_lead_touchpoints.sql`** — **неизменяемая (append-only)** история всех рекламных касаний: все 24 требуемых поля (§7: `project_id`, `crm_lead_id`, `contact_id`, `external_lead_id`, `meta_page_id`, `meta_ad_account_id`, `campaign_id`, `adset_id`, `ad_id`, `form_id`, `leadgen_id`, `source_code`, `medium`, `utm_source`, `utm_medium`, `utm_campaign`, `utm_content`, `utm_term`, `external_created_at`, `crm_received_at`, `assigned_user_id_at_ingest`, `is_first_touch`). Триггер/политика запрещают `UPDATE`/`DELETE` первичного источника!
- **`088_mkt_deal_attributions.sql`** — детерминированная атрибуция сделок и договоров с уникальным ключом **`UNIQUE (deal_id, attribution_model)`** (`FIRST_TOUCH`, `LAST_PAID_TOUCH`), гарантирующим **0 двойного учёта одного договора** в рамках одной модели!

---

## 4. Двухуровневая дедупликация (§8)

### Уровень 1 — Технический (строго идемпотентный)
- Ключ: `UNIQUE (external_source, external_lead_id)` (для Meta: `('META_LEAD_ADS', leadgen_id)`).
- Повторный Webhook, повторная доставка Meta, повторный прогон Recovery Sync (`/{form_id}/leads`) обрабатываются атомарно (`ON CONFLICT DO NOTHING`) → статус `DUPLICATE_TECH`, новая запись в `leads` и `mkt_lead_touchpoints` **НЕ создаётся**.

### Уровень 2 — Бизнес-уровень (сохранение истории касаний)
- Нормализация телефона в единый формат `E.164` (`+992XXXXXXXXX`) через существующий валидатор `lead-intake/intake.validation.js`.
- **Запрет слияния по имени:** разные люди с одинаковым ФИО и разными телефонами НИКОГДА не объединяются автоматически.
- Поиск через существующий `ContactsService.resolveOrCreateActiveContactResult()`:
  1. **`AMBIGUOUS` (>1 активного контакта с тем же телефоном):** создаётся запись в `mkt_lead_ingest_queue` со статусом `AMBIGUOUS_CONTACT`, уведомление РОП/админу для ручного объединения; автоматическое слияние запрещено.
  2. **Повторное обращение существующего клиента по тому же ЖК и активному лиду:** новый дублирующий лид не создаётся, но в `mkt_lead_touchpoints` добавляется **новое касание** (`is_first_touch = false`), а на лиде обновляется `last_touch_at` и создаётся событие в `activity_log` / задача ответственному менеджеру. Первичный источник (`is_first_touch = true`) **никогда не перезаписывается**.
  3. **Обращение существующего клиента по другому ЖК (например, был TOZON PLAZA, оставил заявку на TOZON TOWER):** привязывается к тому же `contact_id`, но создаётся **отдельный проектный лид** с `project_id = TOZON TOWER` и собственным `mkt_lead_touchpoints` (изоляция проектов сохраняется).
  4. **Защита от гонок (parallel webhooks):** `SELECT ... FOR UPDATE` / advisory lock по `hashtext(normalized_phone)` внутри транзакции воркера.

---

## 5. Распределение лидов и SLA (§9)

- **Повторное использование без изменения действующих правил CRM на этапе M04.0:**
  - Существующий `RoundRobinService` (`fn_select_and_assign_lead_atomic`) уже поддерживает: фильтрацию по `project_id` (`user_project_access`), проверку `is_active` и `is_sales_rep`, лимит открытых лидов (`maxOpenLeadsPerRep`), рабочее окно и очередь неназначенных (`leadPoolWorker`).
  - При повторном обращении существующего клиента по тому же ЖК — приоритет сохранения текущего активного ответственного менеджера (если активен и имеет доступ к ЖК).
  - Существующий `leadSla.service.js` (`09:00–18:00 Asia/Dushanbe`, Пн–Сб, 15 мин, разделение Pool SLA и Manager SLA) переиспользуется для расчёта: времени поступления, времени назначения, времени первого контакта, времени квалификации и просрочки SLA (порог настраивается в `mkt_lead_channel_bindings.sla_first_contact_minutes`).

---

## 6. Мультипроектная архитектура (§13)

- Пилот: **TOZON PLAZA** (`project_id = 3`).
- Целевой масштаб: **TOZON TOWER**, **TOZON GARDEN**, **TOZON RESIDENCE**, **ЖК Кристалл** (и будущие ЖК в `projects`).
- Каждый ЖК может иметь 1..N записей в `mkt_lead_channel_bindings` (отдельные `meta_ad_account_id`, `meta_page_id`, `meta_form_id`).
- Во всех таблицах M04 колонка `project_id BIGINT NOT NULL REFERENCES projects(id)` обязательна; все отчёты, расходы и финансовые агрегаты группируются и фильтруются строго по `project_id`.
- **POPUTKI.ONLINE полностью исключён** из всех таблиц, биндингов, вебхуков и UI модуля TOZON AI Marketing.
