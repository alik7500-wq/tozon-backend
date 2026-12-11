# M04.0 — Модель безопасности, RBAC и надёжности

---

## 1. Разграничение доступа (RBAC и проектная изоляция, §10)

Сохраняется действующая политика TOZON CRM:
- **Глобальный доступ (`all_projects_access = true`)** — только у ранее утверждённых ролей (`ADMIN`, `DIRECTOR`).
- **Все остальные сотрудники** работают строго в пределах `user_project_access` (`allowed_project_ids`, fail-closed при пустом списке, миграция `066`).
- **Запрет автоматического расширения прав:** существующим пользователям `access.v2` новые разрешения M04 **не выдаются автоматически** — требуется явная выдача администратором.

### Предварительная матрица разрешений (согласована с `marketingAccess.js`)

| Ключ разрешения | Название | Admin | Директор | РОП | Маркетолог | Менеджер продаж | Кассир |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|
| `marketing.view` *(существует)* | Marketing View | Все ЖК | Разреш. ЖК | Разреш. ЖК | Назн. ЖК | Нет | Нет |
| `marketing.leads.view` | Lead Integration View | Все ЖК | Разреш. ЖК | Разреш. ЖК | Назн. ЖК | Нет *(свои лиды в CRM «Лиды»)* | Нет |
| `marketing.leads.manage` | Lead Integration Manage (Sync, DLQ, Bindings) | Все ЖК | Нет *(или явно)* | Нет | Назн. ЖК *(явно)* | Нет | Нет |
| `marketing.attribution.view` | Attribution View (Воронка, CPL, конверсии) | Все ЖК | Разреш. ЖК | Разреш. ЖК | Назн. ЖК | Нет | Нет |
| `marketing.attribution.manage` | Attribution Manage (Окно, ручная сверка) | Все ЖК | Разреш. ЖК *(явно)* | Нет | Нет | Нет | Нет |
| `marketing.finance.view` | Marketing Financial Analytics View (Договоры, ПКО, ROAS/ROI) | Все ЖК | Разреш. ЖК | Нет *(явно)* | Нет *(явно)* | Нет | Нет |

- **Маскирование PII:** если у пользователя есть `marketing.attribution.view`, но нет прав просмотра контактов по проекту, ФИО и телефон в таблице рекламных заявок маскируются (`А*** Р***`, `+992 *** ** 45`).

---

## 2. Безопасность Webhook и интеграции (§14)

1. **Криптографическая проверка подписи Webhook (`X-Hub-Signature-256`):**
   - Обязательная проверка HMAC-SHA256 по `req.rawBody` с `META_APP_SECRET` через `crypto.timingSafeEqual`.
   - Запросы без подписи или с неверной подписью отклоняются (`401`/`403`) и логируются без тела запроса.
2. **Защита от повторных событий (Replay Protection):**
   - Уникальный индекс `UNIQUE (external_source, external_lead_id)` на `mkt_lead_ingest_queue` и `mkt_lead_touchpoints`.
   - Проверка `entry[].time` (защита от аномально старых replay-атак с сохранением Recovery Sync через отдельный аутентифицированный путь).
3. **Rate Limiting:**
   - Выделенный rate limiter на `/api/marketing/webhooks/meta-leadgen` (burst-friendly для пиков Meta, защита от DDoS).
   - Ограничение исходящих вызовов к Graph API в `LeadIngestWorker` (учёт заголовка `X-Business-Use-Case-Usage` и `Retry-After`).
4. **Очередь, ретраи и Dead Letter Queue (DLQ):**
   - Webhook никогда не выполняет тяжёлую бизнес-логику синхронно: только валидация подписи → `INSERT ... ON CONFLICT DO NOTHING` в `mkt_lead_ingest_queue` → `200 OK`.
   - Ретраи: exponential backoff (`30s → 2m → 10m → 30m → 2h`, макс. 5 попыток), после чего статус `DLQ` с уведомлением администратору и возможностью безопасного ручного replay.
5. **Защита секретов и Zero-PII инвариант:**
   - **Никогда не передавать PII рекламных лидов (ФИО, телефон, email, паспорт, текст ответов Instant Form) в OpenAI!** В AI-модуль (M03/M06) могут поступать только агрегированные обезличенные метрики (`leads_count`, `cpl`, `conversion_rate`).
   - Page Access Token шифруется в БД через существующий [social-token-crypto.js](file:///D:/tozon-crm-marketing/server/src/modules/integrations/social-token-crypto.js) (`AES-256-GCM`, `SOCIAL_TOKEN_ENCRYPTION_KEY`); `META_APP_SECRET` хранится только в переменных окружения сервера.
   - Никакие токены и секреты не попадают в логи, `mkt_lead_ingest_queue.sanitized_payload`, диагностику и Frontend.
6. **RLS и GRANT в PostgreSQL (для будущих миграций `085`–`088`):**
   - `ALTER TABLE ... ENABLE ROW LEVEL SECURITY;` на всех новых таблицах.
   - `REVOKE ALL ON ... FROM anon, authenticated;` — доступ исключительно через серверный `service_role` и проверяемый Express RBAC middleware (единообразно с `062`, `066`, `083`, `084`).
7. **Резервное копирование и восстановление после сбоев:**
   - При простое сервера до 90 дней все пропущенные заявки Meta гарантированно восстанавливаются через `Recovery Sync` (`GET /{form_id}/leads`) без дублей.
   - Все таблицы M04 включаются в штатный backup PostgreSQL; для каждой миграции `085`–`088` готовится симметричный `rollback_08X_*.sql` и проверяется в изолированном PGlite.
