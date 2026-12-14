# M04.4C-P4 — Руководство по безопасному размещению `tozon-legal` на Cloudflare Pages

**Дата:** `15.12.2026`  
**Проект:** `tozon-legal` (изолированный статический портал юридических документов ООО «ТОЗОН» / TOZON PLAZA)  
**Исходный каталог:** `D:\tozon-crm-marketing\client\tozon-legal`  
**Статус публичного деплоя:** `PUBLIC_DEPLOYMENT_APPROVAL_PENDING` (выполняется владельцем после утверждения текстов)

---

## 1. Почему выбрана платформа Cloudflare Pages (Free)

| Критерий | Cloudflare Pages (Free) | Vercel Hobby (Free) | Vercel Pro |
|---|---|---|---|
| **Коммерческое использование** | **Разрешено** на бесплатном тарифе (официальные условия Cloudflare) | **Запрещено** (только некоммерческие/личные проекты) | Разрешено |
| **Стоимость** | **$0 / месяц** | $0 (нарушение ToS для бизнеса) | **$20 / месяц** за участника |
| **Трафик и запросы (статика)** | Безлимитный трафик и безлимитные запросы статики | Лимитировано | Лимитировано |
| **HTTPS / SSL** | Автоматический бесплатный TLS/HTTPS | Автоматический | Автоматический |
| **Деплой без доступа к GitHub-репозиториям CRM** | **Да — Direct Upload (ZIP/папка)** | Ограничено | Требует CLI/Git |

**Вывод:** Для официальных юридических страниц ООО «ТОЗОН» (коммерческая организация, застройщик TOZON PLAZA) **Cloudflare Pages Free** является единственным юридически корректным бесплатным вариантом с нулевой привязкой к репозиториям CRM.

---

## 2. Состав изолированного статического пакета `tozon-legal`

В каталоге `D:\tozon-crm-marketing\client\tozon-legal` находятся только статические файлы:

- `index.html` → маршрут `/` (главная страница юридических документов ООО «ТОЗОН», RU + TG);
- `privacy-policy/index.html` → маршрут `/privacy-policy` (утверждаемая 16-раздельная Политика конфиденциальности, RU + TG);
- `data-deletion/index.html` → маршрут `/data-deletion` (порядок отзыва согласия и удаления данных, RU + TG);
- `styles.css` → локальные адаптивные стили;
- `legal.js` → локальный переключатель языка RU / TG (без сетевых запросов);
- `_headers` → нативные заголовки безопасности Cloudflare Pages:
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: SAMEORIGIN`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`
  - `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`

В пакет **НЕ входят**: код TOZON CRM, API-вызовы, авторизация, Supabase, Meta токены, OpenAI ключи, аналитика, пиксели, cookies или упоминания `POPUTKI.ONLINE`.

---

## 3. Рекомендуемый способ размещения — Direct Upload (без предоставления доступа к GitHub)

Данный способ гарантирует **100% изоляцию** от GitHub-репозиториев Production CRM:

1. Войти в [Cloudflare Dashboard](https://dash.cloudflare.com/) (аккаунт владельца, тариф **Free** — оплата не требуется).
2. В левом меню выбрать **Workers & Pages** → кнопка **Create** → вкладка **Pages** → **Use direct upload** («Upload assets»).
3. Указать имя проекта: **`tozon-legal`** (или согласованное имя, если занято, например `tozon-plaza-legal`).
4. Перетащить (или выбрать) папку `D:\tozon-crm-marketing\client\tozon-legal` (либо ZIP-архив её содержимого, так чтобы `index.html` и `_headers` лежали в корне).
5. Нажать **Deploy site**.

### Планируемые публичные URL после публикации
- Главная страница документов: `https://tozon-legal.pages.dev/`
- **Политика конфиденциальности (для Meta Lead Ads / Instant Forms):** `https://tozon-legal.pages.dev/privacy-policy`
- **Политика конфиденциальности (прямая ссылка на таджикском):** `https://tozon-legal.pages.dev/privacy-policy?lang=tg`
- **Удаление персональных данных (Data Deletion URL для Meta App Settings):** `https://tozon-legal.pages.dev/data-deletion`

*(При последующем подключении собственного домена ООО «ТОЗОН» достаточно добавить Custom Domain в настройках проекта Cloudflare Pages — например `legal.tozon.tj` — без изменения кода.)*

---

## 4. Обязательный чек-лист проверки после публикации

После того как владелец одобрит тексты, проставит фактическую дату вступления в силу (при необходимости) и выполнит Direct Upload:

1. **HTTP 200 и HTTPS:**
   - `GET https://tozon-legal.pages.dev/` → `HTTP 200`, валидный SSL-сертификат.
   - `GET https://tozon-legal.pages.dev/privacy-policy` → `HTTP 200`, открывается без авторизации в режиме Инкогнито.
   - `GET https://tozon-legal.pages.dev/data-deletion` → `HTTP 200`, открывается без авторизации в режиме Инкогнито.
2. **Заголовки безопасности (`_headers`):**
   - Проверить в DevTools → Network наличие `content-security-policy` с `connect-src 'none'`, `x-content-type-options: nosniff`, `x-frame-options: SAMEORIGIN`.
   - Убедиться, что во вкладке Network **0 внешних сетевых запросов** и **0 ошибок консоли**.
3. **Языки и мобильная версия:**
   - Переключение `Русский — RU` ↔ `Тоҷикӣ — TG` работает на всех 3 страницах и сохраняется при переходе по ссылкам.
   - Проверить отображение на мобильном экране (375px / iPhone / Android) — нет горизонтальной прокрутки.
4. **Проверка в Meta Instant Forms:**
   - Вставить `https://tozon-legal.pages.dev/privacy-policy` в поле **Privacy Policy URL** формы `TOZON PLAZA — CRM Integration Test`.
   - Убедиться, что Meta принимает URL без ошибок валидации.
   - При необходимости указать `https://tozon-legal.pages.dev/data-deletion` в поле **Data Deletion Instructions URL** в настройках Meta App (`TOZON AI Marketing`, App ID `1693612795557994`).
