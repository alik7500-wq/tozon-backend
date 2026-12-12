# M04.2B — Live Acceptance Preflight Report

- **Дата проверки:** 2026-12-12 (Asia/Dushanbe)
- **Среда:** Изолированный Marketing Sandbox (`D:\tozon-crm-marketing\server`, `D:\tozon-crm-marketing\client`, ветки `feat/ai-marketing`)
- **Контрольные SHA до отчёта:**
  - **Backend:** `52d068451590b8a055e5761c0007f43928b6f2b3`
  - **Frontend:** `2bf28b4982b75ebe3ab75d2e62d814d5376bcd31`
- **Состояние Live-флагов:** `MARKETING_AI_LIVE_ENABLED=false`, все флаги `MARKETING_LEAD_ADS_*` выключены (`false` / `mock`). Живые запросы Meta, подписка Webhook, облачный деплой и платные запросы OpenAI **НЕ выполнялись**.

---

## 1. Проверка 14 предпусковых критериев (§3)

| # | Критерий | Результат | Фактическое обоснование |
|---|---|---|---|
| 1 | Актуальность и срок поддержки Graph API `v21.0` | **ВНИМАНИЕ → ОБНОВИТЬ ДО `v22.0`/`v23.0`** | По официальной документации Meta (`developers.facebook.com/docs/graph-api/changelog`): `v21.0` вышла `2024-10-02` и **истекает `2027-01-21`** (~40 дней!). `v22.0` действует до `2027-05-20`, `v23.0` — до `2027-10-08`. Так как `META_API_VERSION` уже настраивается в `leadAds.config.js`, для M04.2B рекомендуется задать `META_API_VERSION=v23.0` (или `v22.0`). |
| 2 | Минимальные разрешения по каждому endpoint | **VERIFIED** | См. матрицу в §2 ниже. `ads_management` **НЕ требуется**. |
| 3 | Необходимый тип токена Lead Ads | **VERIFIED** | **Never-Expiring System User Page Access Token** (выпускается через `TozonMarketing` / `61597344994611` для страницы TOZON PLAZA). |
| 4 | Отдельный Lead Ads Token без изменения `ads_read` | **VERIFIED** | `LiveMetaLeadAdsProvider` принимает раздельно `pageAccessToken` и `adsReadToken`. Существующий `META_ACCESS_TOKEN` Marketing Dashboard остаётся нетронутым. |
| 5 | Требования App Review и режим приложения | **VERIFIED** | Для пилота на собственной странице и Business Portfolio `Tozon_Plaza` (`1837125720756139`) через System User доступ работает в режиме внутреннего использования без публичного App Review. Для внешних компаний (M09 SaaS) потребуются App Review (`leads_retrieval`, `pages_manage_ads`) и Business Verification. |
| 6 | Необходимость Leads Access Manager | **ОБЯЗАТЕЛЬНО** | Без явного добавления приложения `TOZON AI Marketing` (`1693612795557994`) в **Business Settings → Integrations → Leads access → CRMs** Meta блокирует webhook и возвращает ошибку `CRM access has been revoked`. |
| 7 | Требования к тестовой заявке Meta | **VERIFIED** | Официальный **Meta Lead Ads Testing Tool** (`https://developers.facebook.com/tools/lead-ads-testing`) создаёт **органическую** тестовую заявку без реальных `campaign_id`/`adset_id`/`ad_id` (поля отсутствуют или `0`). Через кнопку **Preview Form** можно ввести реалистичные синтетические RU/TG данные (`+992927000000`). |
| 8 | Возможность изолированного HTTPS endpoint | **VERIFIED** | Подготовлена сравнительная таблица 3 вариантов и рекомендация в §4. Облачные сервисы не создавались. |
| 9 | Отсутствие зависимости от Production Instagram Direct Webhook | **VERIFIED** | Используется изолированный маршрут `/api/marketing/webhooks/meta-leadgen` и отдельное приложение `TOZON AI Marketing`; код `integrations/instagram-webhook.processor.js` не затрагивался. |
| 10 | Отсутствие конфликтов миграций `085`–`088` по всем веткам | **VERIFIED (`0` конфликтов)** | Проверены все **70+ локальных и удалённых веток** (`main`, `origin/main`, `codex/*`, `release/*`, `feat/*`, `fix/*`): файлы `085`–`088` присутствуют исключительно в `feat/ai-marketing`. |
| 11 | Проверка миграций на изолированном PostgreSQL без Production | **VERIFIED** | Все 4 миграции (`085`–`088`) + симметричные rollback-скрипты и RLS/GRANT проверены в изолированном in-memory **PGlite** (`m04_1_leadFoundation.test.js`, `0` обращений к Production Supabase). |
| 12 | Защита токена при `pagination.next` | **VERIFIED** | В `liveMetaLeadAds.provider.js` (строка 258) сырой URL `res.paging.next` **НЕ используется** для HTTP-запроса: извлекается только курсор `res.paging.cursors.after`, а запрос всегда строится на доверенном `this._baseUrl` с передачей токена исключительно в заголовке `Authorization: Bearer` (токен никогда не попадает в URL и логи). |
| 13 | Устойчивость Recovery Sync к параллельным процессам и перезапуску | **ОГРАНИЧЕНИЕ ЗАФИКСИРОВАНО** | В текущей реализации `recoverySync.service.js` `_checkpoints` и `_inFlightKeys` хранятся в памяти процесса (`Map`/`Set`). Это безопасно для однопроцессного прогона M04.2B в Sandbox, но **до Production** потребуется перенести checkpoints и блокировку в PostgreSQL (`mkt_recovery_checkpoints` + `pg_advisory_lock`). |
| 14 | Доказательства всех 27 проверок M04.2A | **VERIFIED** | Все 27 проверок зафиксированы и выполнены в [m04_2a_liveAdapterAndRecovery.test.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/__tests__/m04_2a_liveAdapterAndRecovery.test.js) (`3/3` сьюта PASS; полная регрессия `39/39` файлов, `293/293` тестов PASS) и задокументированы в [M04_2A_SECURITY_TEST_REPORT.md](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/M04_2A_SECURITY_TEST_REPORT.md). |

---

## 2. Матрица минимальных разрешений Meta по endpoint

| Endpoint (Graph API `v23.0`) | Метод | Токен | Минимальное разрешение |
|---|---|---|---|
| `GET /{page_id}?fields=id,name` (`validateConnection`) | `GET` | Page Token | `pages_show_list`, `pages_read_engagement` |
| `GET /{form_id}?fields=id,name,status,locale,questions` (`getFormMetadata`) | `GET` | Page Token | `pages_manage_ads`, `pages_read_engagement` |
| `GET /{leadgen_id}?fields=...` (`getLeadById`) | `GET` | Page Token | `leads_retrieval` + **Leads Access Manager** |
| `GET /{form_id}/leads?after=...` (`getFormLeads`) | `GET` | Page Token | `leads_retrieval`, `pages_manage_ads` |
| `GET /{ad_id}?fields=id,name,adset,campaign` (`getAdMetadata`) | `GET` | Существующий `ads_read` | `ads_read` *(без `ads_management`!)* |
| `POST /{page_id}/subscribed_apps?subscribed_fields=leadgen` *(разовая настройка M04.2B)* | `POST` | Page Token | `pages_manage_metadata` |

Официальные источники Meta:
- Graph API Changelog & Versions: `https://developers.facebook.com/docs/graph-api/changelog/`
- Lead Ads Guide & Webhooks: `https://developers.facebook.com/docs/marketing-api/guides/lead-ads/`
- Leads Access Manager: `https://developers.facebook.com/docs/marketing-api/guides/lead-ads/leads-access/`
- Lead Ads Testing Tool: `https://developers.facebook.com/tools/lead-ads-testing`

---

## 3. Сравнительная таблица вариантов изолированного HTTPS endpoint (§4)

| Критерий | Вариант A: Защищённый HTTPS Tunnel для локального Sandbox (Cloudflare Quick/Named Tunnel) | Вариант B: Отдельный временный Render Web Service | Вариант C: Постоянный изолированный Staging-сервис |
|---|---|---|---|
| **Стоимость** | **`\$0 / мес`** (Cloudflare Tunnel бесплатен) | `\$0` (Free tier — засыпает, риск 503 для Meta) или `\$7/мес` (Starter) | `\$7–\$25/мес` (Render Starter + отдельная staging БД) |
| **Безопасность** | Высокая: TLS 1.3 до локального Sandbox, закрывается мгновенно (`Ctrl+C`), секреты только в локальном `.env.marketing.local` | Средняя: требуется загрузка секретов в Render Env и последующее ручное удаление | Высокая при постоянной эксплуатации, но избыточна для разового теста M04.2B |
| **Стабильность** | Достаточна для контролируемой 15-минутной сессии приёмки M04.2B | Стабильна на платном тарифе `\$7/мес` | Максимальная (24/7) |
| **Конфигурация** | Минимальная: `cloudflared tunnel --url http://127.0.0.1:<sandbox_port>` → временный HTTPS URL | Создание отдельного сервиса, ветка `feat/ai-marketing`, env vars, отдельный build | Полный staging-контур + staging Supabase/Postgres |
| **Изоляция от Production** | **100%** (локальный PGlite + локальный процесс, Production URL не затрагивается) | **100%** (отдельный Render service) | **100%** |
| **Полное отключение после теста** | **Мгновенное (1 команда)** — URL перестаёт существовать | Требует suspend/delete сервиса и удаления секретов | Остаётся работать как staging |

### Рекомендация для M04.2B
- **Рекомендуемый вариант:** **Вариант A — временный защищённый Cloudflare HTTPS Tunnel к локальному Marketing Sandbox (`\$0`)** на время контролируемой приёмочной сессии M04.2B, с последующим немедленным отключением туннеля и переводом всех feature flags в `false`.
- Для постоянного приёма живых лидов на этапе M04.3+/Production потребуется переход на **Вариант C** (выделенный Render service).

---

## 4. Сценарий контролируемой живой приёмки M04.2B (§5)

1. **Ограничение области:** только `TOZON PLAZA` (`project_id = 3`), только подтверждённая Facebook Page, только 1 подтверждённая тестовая форма, только локальная PGlite БД (0 обращений к Production БД, 0 реальных CRM-лидов).
2. **Шаг 1 (без ПДн):** `validateConnection({ pageId })` + `getFormMetadata({ formId })` на `META_API_VERSION=v23.0`.
3. **Шаг 2 (Webhook Verification):** Meta `GET /api/marketing/webhooks/meta-leadgen` с `hub.verify_token` → `200` + `hub.challenge`.
4. **Шаг 3 (Синтетическая заявка):** через **Meta Lead Ads Testing Tool → Preview Form** отправляется 1 синтетическая заявка (`Тест ТОЗОН`, `+992927000000`).
5. **Шаг 4 (HMAC & Queue):** проверка `X-Hub-Signature-256` → постановка в `mkt_lead_ingest_queue` → `GET /{leadgen_id}` → `LeadNormalizer` → запись в `mkt_lead_touchpoints` (с маскированным превью, `crm_lead_id = NULL`).
   - *Честное правило (§5):* так как Meta Testing Tool создаёт органическую тестовую заявку без `campaign_id`/`ad_id`, проверка обогащения реальных `campaign_id`/`ad_id` фиксируется как **`UNVERIFIED_ON_TEST_TOOL`** (искусственные значения не подставляются!).
6. **Шаг 5 (Дедупликация и повторная доставка):** повторная отправка того же события → подтверждение `duplicates: 1`, `newEnqueued: 0`.
7. **Шаг 6 (Контролируемый Recovery Sync):** вызов `syncForm({ metaPageId, formId, windowDays: 1, maxPages: 1 })` (без массовой выгрузки истории) → подтверждение дедупликации тестовой заявки.
8. **Шаг 7 (Очистка и отключение):** удаление временной тестовой заявки в Meta Lead Ads Testing Tool, остановка туннеля, возврат всех флагов в `false` (`MARKETING_LEAD_ADS_*=false`, `MARKETING_AI_LIVE_ENABLED=false`).

---

## 5. Обязательные действия владельца перед разрешением M04.2B

1. Выполнить шаги 1–4 из [M04_2B_OWNER_SETUP_GUIDE.md](file:///D:/tozon-crm-marketing/server/docs/ai-marketing/m04/M04_2B_OWNER_SETUP_GUIDE.md): определить Facebook Page ID **TOZON PLAZA**, назначить страницу системному пользователю `TozonMarketing`, добавить приложение `TOZON AI Marketing` в **Leads Access Manager → CRMs**, выпустить отдельный Page Token (`leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`, `pages_manage_metadata` — без `ads_management`) и сохранить `META_LEAD_ADS_APP_SECRET` + `META_LEAD_ADS_VERIFY_TOKEN` локально в `.env.marketing.local`.
2. Утвердить вариант изолированного HTTPS endpoint (**Вариант A: Cloudflare Tunnel, `\$0`**) и обновление `META_API_VERSION` с `v21.0` на `v23.0`.
3. Дать отдельное письменное разрешение на проведение контролируемого прогона M04.2B.

---

## 6. Оставшиеся риски

- Истечение `v21.0` `2027-01-21` — устраняется переключением `META_API_VERSION=v23.0`.
- `RecoverySync` checkpoints/locks в памяти — приемлемо для однопроцессного Sandbox M04.2B; до Production вынести в PostgreSQL.
- Meta Testing Tool не возвращает реальные `campaign_id`/`ad_id` — полная проверка связки с реальной платной кампанией возможна только после первого тестового запуска рекламы на следующем этапе.

---

## 7. Итоговые статусы (§7)

- `META_API_VERSION_VERIFIED` *(v21.0 истекает `2027-01-21`; рекомендована `v23.0` до `2027-10-08`)*
- `META_PERMISSIONS_MATRIX_READY`
- `ISOLATED_HTTPS_PLAN_READY`
- `MIGRATION_COMPATIBILITY_VERIFIED` *(0 конфликтов по всем 70+ веткам)*
- `LIVE_TEST_PLAN_READY`
- `M04_2B_PREFLIGHT_READY`
- `OWNER_META_SETUP_PENDING`
- `LIVE_META_BLOCKED`
- `AI_LIVE_BLOCKED`
- `PRODUCTION_BLOCKED`
