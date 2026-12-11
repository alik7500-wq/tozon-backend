# M04.0 — Пошаговая инструкция действий владельца (настройка Meta для M04.1)

> [!IMPORTANT]
> **Выполнять только после утверждения архитектуры M04.0 и перед стартом M04.2 (Live Meta Lead Ads).**
> Текущий токен `ads_read` остаётся без изменений. Разрешение `ads_management` **НЕ запрашивать**. Не передавайте секреты и токены в чат — сохраняйте их только в локальном защищённом `.env.marketing.local` на сервере.

---

## Шаг 1. Проверить Facebook Page для пилота TOZON PLAZA

1. Откройте **Meta Business Settings** для портфеля `Tozon_Plaza` (`1837125720756139`):
   - URL: `https://business.facebook.com/settings/pages?business_id=1837125720756139`
2. Найдите официальную Facebook Page жилого комплекса **TOZON PLAZA** (и при наличии — связанный Instagram Business Account).
3. Зафиксируйте **Facebook Page ID** (числовой идентификатор под названием страницы) — он потребуется для привязки `project_id = 3` (`TOZON PLAZA`).

---

## Шаг 2. Назначить Facebook Page системному пользователю `TozonMarketing`

1. Перейдите в **Business Settings → Users → System users**:
   - URL: `https://business.facebook.com/settings/system-users?business_id=1837125720756139`
2. Выберите существующего системного пользователя **`TozonMarketing`** (`61597344994611`).
3. Нажмите **Assign assets** → выберите **Pages** → отметьте страницу **TOZON PLAZA**.
4. Включите права управления страницей, необходимые для чтения лидов и подписки на webhook (**Manage page / Leads**), и нажмите **Save changes**.
5. Убедитесь, что страница **POPUTKI.ONLINE** **НЕ** назначена этому системному пользователю.

---

## Шаг 3. Предоставить доступ приложению в Leads Access Manager (критический шаг!)

1. Перейдите в **Business Settings → Integrations → Leads access**:
   - URL: `https://business.facebook.com/settings/leads-access?business_id=1837125720756139`
2. Выберите страницу **TOZON PLAZA**.
3. Перейдите на вкладку **CRMs** → нажмите **Assign CRMs** → выберите приложение **`TOZON AI Marketing`** (`1693612795557994`) → **Assign**.
4. Перейдите на вкладку **System users** (если активна кастомизация) → убедитесь, что **`TozonMarketing`** также имеет доступ к лидам этой страницы.

---

## Шаг 4. Сгенерировать токен с минимальными разрешениями Lead Ads (без `ads_management`)

1. В **System users → `TozonMarketing`** нажмите **Generate new token**.
2. Выберите приложение **`TOZON AI Marketing`** (`1693612795557994`), срок действия **Never** (или 60 дней для первичного теста).
3. Отметьте **только** необходимые разрешения:
   - `ads_read` *(сохраняется)*
   - `leads_retrieval`
   - `pages_show_list`
   - `pages_read_engagement`
   - `pages_manage_metadata`
   - `pages_manage_ads`
   - **`ads_management` НЕ отмечать!**
4. Сохраните полученный токен локально (в чат не вставлять) — на этапе M04.2 он будет использован для получения Page Access Token и сохранения в зашифрованном виде.

---

## Шаг 5. Согласовать `META_APP_SECRET` и Webhook Verify Token (для M04.1/M04.2)

1. В Meta for Developers откройте приложение **`TOZON AI Marketing`**:
   - URL: `https://developers.facebook.com/apps/1693612795557994/settings/basic/`
2. **App Secret** потребуется серверу **исключительно** для криптографической проверки заголовка `X-Hub-Signature-256` входящих webhook. Его потребуется сохранить в `D:\tozon-crm-marketing\server\.env.marketing.local` как `META_LEAD_ADS_APP_SECRET=...` (в чат не передавать).
3. На этапе M04.2 в разделе **Products → Webhooks → Page** (`https://developers.facebook.com/apps/1693612795557994/webhooks/`) подключим Callback URL (`.../api/marketing/webhooks/meta-leadgen`) и подпишемся на поле **`leadgen`**.
4. Для проверки без запуска платной рекламы используем официальный **Meta Lead Ads Testing Tool**:
   - URL: `https://developers.facebook.com/tools/lead-ads-testing`
   - Он позволяет отправить бесплатный тестовый лид на наш Webhook и проверить полную цепочку в Sandbox без затрат на рекламу.
