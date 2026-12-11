# M04.0 — Контракт атрибуции продаж, финансовой аналитики и API

---

## 1. Модели атрибуции договоров (§11)

Каждый подписанный договор (`deals.status = 'SIGNED'`) связывается с историей рекламных касаний клиента (`mkt_lead_touchpoints`) по `crm_lead_id` и `contact_id` (строго до даты создания сделки `deals.created_at`).

| Модель | Правило расчёта | Назначение в TOZON CRM | Ограничения |
|---|---|---|---|
| **First Touch (`FIRST_TOUCH`)** | Первое зафиксированное касание клиента (`is_first_touch = true`) по данному `project_id` (или по клиенту, если клиент перешёл на другой ЖК) | Расчёт **CAC привлечения нового клиента** и оценка верхнеуровневых кампаний охвата | Не отражает кампании, которые дожали клиента к сделке спустя месяцы |
| **Last Paid Touch (`LAST_PAID_TOUCH`)** | Последнее **платное** рекламное касание (`FACEBOOK_LEAD_ADS`, `INSTAGRAM_LEAD_ADS`, платный `WEBSITE` UTM) в окне атрибуции (по умолчанию **90 дней** до `deals.created_at`); если платных касаний нет — последний доступный источник | **Рекомендуемая основная модель для ROAS / ROI и оценки рекламных кампаний** | В длинном цикле недвижимости (3–6 мес.) требует достаточного окна (рекомендуется 90–180 дней, настраиваемо) |

### Рекомендация для TOZON CRM
- Хранить в `mkt_deal_attributions` **обе модели раздельно** с жёстким ограничением `UNIQUE (deal_id, attribution_model)`.
- В основном дашборде показывать **Last Paid Touch (90 дней)** по умолчанию с переключателем на **First Touch**.
- **Защита от двойного учёта:** в рамках одной модели (`FIRST_TOUCH` или `LAST_PAID_TOUCH`) один договор (`deal_id`) может быть привязан ровно к **1** касанию (`100%` веса) — сумма договоров по всем источникам всегда тождественно равна `100%` итоговой суммы договоров проекта.

### Краевые бизнес-сценарии
- **Один клиент покупает несколько квартир:** каждая сделка (`deal_id`) атрибутируется независимо по касаниям до её `created_at` (никакого объединения сделок).
- **Смена менеджера:** `mkt_lead_touchpoints` неизменяема; смена `leads.responsible_user_id` или `deals.responsible_user_id` не меняет рекламную атрибуцию.
- **Смена ЖК клиентом:** если лид пришёл с рекламы `TOZON PLAZA`, а купил в `TOZON TOWER`, в `mkt_deal_attributions` фиксируется `origin_project_id = TOZON PLAZA` и `deal_project_id = TOZON TOWER` (`is_cross_project = true`) — прозрачно для директора, без искажения бюджета каждого ЖК.
- **Отмена брони (`RESERVED → CANCELLED`) или расторжение договора (`SIGNED → TERMINATED`):** договор исключается из активной выручки/контрактной суммы и переходит в метрику `terminated_contracts_count` / `refunded_amount_minor`.

---

## 2. Строгие правила финансовой атрибуции (§12)

Источником истины являются **только** существующие финансовые документы CRM (read-only запросы; новые ПКО в M04 не создаются):

| Показатель | Источник в CRM (read-only) | Строгое правило |
|---|---|---|
| **Сумма заключённых договоров (`contracted_minor`)** | `SUM(deals.final_price_minor)` при `deals.status = 'SIGNED'` | **НЕ считается фактическим денежным поступлением!** |
| **Фактически полученные деньги (`cash_collected_minor`)** | `SUM(payments.amount_minor)` где `isCustomerPko(p) === true` (`operation_type = 'STANDARD'`, `settlement_method = 'CASH'`, `!transfer_id`, `!conversion_id`) и `!isVoidedPko(p)` | Единственная база для **Cash ROAS / Cash ROI**. Учитывается `accounting_scope` (`AB` / `VG`) |
| **Первоначальные взносы (`initial_payments_minor`)** | Подмножество `payments` (ПКО), помеченных как первоначальный взнос | Отображается отдельной строкой от последующих платежей |
| **Последующие платежи (`installment_payments_minor`)** | `cash_collected_minor - initial_payments_minor` | Отдельно от ПВ |
| **Возвраты и расторжения (`refunds_minor`)** | Аннулированные ПКО (`isVoidedPko`) + РКО возврата по расторгнутым сделкам | Вычитаются из чистых поступлений (`net_cash_collected_minor`) |
| **Дебиторская задолженность (`receivables_minor`)** | `deal_payment_schedules` (`amount_minor - paid_amount_minor`, `OVERDUE`/`PENDING`) | **НИКОГДА не суммируется с полученной выручкой!** |
| **Бартер (`barter_minor`)** | `barterRealization.js` (`settlement_method = 'BARTER'`) | **НИКОГДА не считается денежным поступлением**; выводится справочно отдельной колонкой |
| **Расходы на рекламу (`ad_spend_minor`)** | `MetaMarketingPlatformAdapter` (M01 Live Read-Only, валюта аккаунта) | При сравнении с TJS-платежами используется только подтверждённый курс CRM (`eskhata-rate.service.js` на дату операции), без «угадывания» курса |

### Ключевые формулы (детерминированный расчёт на Backend, integer minor units)
- `CPL = ad_spend / crm_attributed_leads` *(при `leads = 0` → `null` / `«—»`)*
- `CAC = ad_spend / signed_unique_buyers` *(при `buyers = 0` → `null` / `«—»`)*
- `Contracted ROAS = contracted_amount / ad_spend` *(помечается явно как «По договорам»)*
- `Cash ROAS = net_cash_collected / ad_spend` *(помечается явно как «По фактическим ПКО»)*
- `ROI (%) = ((net_cash_collected - ad_spend) / ad_spend) × 100` *(на M05 дополнится себестоимостью строительства)*

---

## 3. Предлагаемые контракты API M04 (`/api/marketing/...`)

| Метод и Endpoint | Права (RBAC) | Назначение |
|---|---|---|
| `GET /api/marketing/webhooks/meta-leadgen` | Public (Meta verify token) | Верификация Webhook (`hub.challenge`) |
| `POST /api/marketing/webhooks/meta-leadgen` | Public (`X-Hub-Signature-256` mandatory) | Приём событий `leadgen`, быстрый `200 OK`, постановка в `mkt_lead_ingest_queue` |
| `GET /api/marketing/lead-ads/leads` | `marketing.leads.view` + project scope | Список рекламных заявок с фильтрами, SLA, статусами, связанными сделками |
| `POST /api/marketing/lead-ads/sync` | `marketing.leads.manage` + project scope | Ручной запуск Recovery Sync пропущенных заявок за период |
| `GET /api/marketing/lead-ads/dlq` | `marketing.leads.manage` + project scope | Просмотр ошибок синхронизации / `AMBIGUOUS_CONTACT` / `DLQ` |
| `POST /api/marketing/lead-ads/dlq/:id/replay` | `marketing.leads.manage` + project scope | Безопасный повтор обработки одной записи из DLQ |
| `GET /api/marketing/attribution/funnel` | `marketing.attribution.view` + project scope | Сквозная воронка: `Meta Leads → CRM Leads → Meetings → Reservations → Signed Deals` |
| `GET /api/marketing/attribution/campaigns` | `marketing.attribution.view` (+ `marketing.finance.view` для денег) | Эффективность кампаний/объявлений/ЖК (CPL, CAC, Contracted & Cash ROAS, First/Last Touch) |
| `GET /api/marketing/attribution/managers` | `marketing.attribution.view` + project scope | Эффективность менеджеров по рекламным заявкам (SLA, конверсия, сделки) |
