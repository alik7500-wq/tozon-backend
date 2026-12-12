# M04.2B — Пошаговая инструкция владельца по настройке Meta Lead Ads

> [!IMPORTANT]
> **Секреты (токены, App Secret, Verify Token) никогда не передавайте в чат и не коммитьте в Git.**
> Действующий токен `ads_read` Marketing Dashboard **не изменять**. Разрешение `ads_management` **не запрашивать**. Production endpoint Instagram Direct **не использовать**.

---

## 1. Определение Facebook Page ID TOZON PLAZA и проверка Business Portfolio

1. Откройте **Business Settings → Accounts → Pages** портфеля `Tozon_Plaza` (`1837125720756139`):
   - `https://business.facebook.com/settings/pages?business_id=1837125720756139`
2. Выберите страницу **TOZON PLAZA** и убедитесь, что она принадлежит Business Portfolio `Tozon_Plaza`.
3. Скопируйте числовой **Facebook Page ID** (он привязывается к `project_id = 3`). Убедитесь, что `POPUTKI.ONLINE` **не** выбрана.

## 2. Назначение страницы системному пользователю и настройка Leads Access Manager

1. Откройте **Users → System users**: `https://business.facebook.com/settings/system-users?business_id=1837125720756139`
2. Выберите **`TozonMarketing`** (`61597344994611`) → **Assign assets** → **Pages** → выберите **TOZON PLAZA** → выдайте права управления лидами/страницей → **Save changes**.
3. Откройте **Integrations → Leads access**: `https://business.facebook.com/settings/leads-access?business_id=1837125720756139`
4. Выберите страницу **TOZON PLAZA** → вкладка **CRMs** → **Assign CRMs** → добавьте приложение **`TOZON AI Marketing`** (`1693612795557994`).

## 3. Отдельная авторизация Lead Ads и тип токена

1. В `TozonMarketing` нажмите **Generate new token** для приложения `TOZON AI Marketing` (`1693612795557994`), срок **Never** (или 60 дней для пилота).
2. Выберите минимальные разрешения:
   - Для чтения лидов: `leads_retrieval`
   - Для чтения форм/страницы: `pages_show_list`, `pages_read_engagement`, `pages_manage_ads`
   - Для подписки Webhook: `pages_manage_metadata`
   - **НЕ отмечать `ads_management`!**
3. Полученный **System User Page Access Token** сохраните локально в защищённом `.env.marketing.local` (не изменяя действующий `META_ACCESS_TOKEN` с `ads_read`).

## 4. App Secret, Webhook Verify Token и изолированный HTTPS endpoint

1. **App Secret:** `https://developers.facebook.com/apps/1693612795557994/settings/basic/` → сохранить локально как `META_LEAD_ADS_APP_SECRET` (используется только для проверки `X-Hub-Signature-256`).
2. **Verify Token:** сгенерировать случайную строку (`32+` байт) и сохранить локально как `META_LEAD_ADS_VERIFY_TOKEN`.
3. **Публичный HTTPS endpoint для Webhook (обязательно изолированный от Production):**
   - Meta требует публичный HTTPS Callback URL для доставки webhook (`.../api/marketing/webhooks/meta-leadgen`).
   - Для M04.2B использовать **отдельный изолированный staging/tunnel HTTPS endpoint** (например, временный Cloudflare Tunnel / изолированный Render staging для Marketing Sandbox) — **никогда** не использовать Production URL Instagram Direct!

## 5. Проверка без реальных ПДн, синтетическая заявка и безопасное отключение

1. **Проверка разрешений без ПДн:** сначала выполняется `validateConnection({ pageId })` (`GET /{page_id}?fields=id,name`) и `getFormMetadata({ formId })` — реальные персональные данные не запрашиваются.
2. **Синтетическая тестовая заявка:** откройте официальный **Meta Lead Ads Testing Tool** (`https://developers.facebook.com/tools/lead-ads-testing`), выберите страницу **TOZON PLAZA** и тестовую форму, нажмите **Create lead** (Meta создаст синтетическую заявку `test lead: dummy data` без запуска платной рекламы).
3. **Безопасное отключение после проверки M04.2B:** вернуть в `.env.marketing.local` все флаги в `false` (`MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`, `MARKETING_AI_LIVE_ENABLED=false`) и при использовании временного HTTPS-туннеля остановить его.
