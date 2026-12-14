# M04.4C-P5 — Итоговый отчёт о публичном размещении юридических документов на Cloudflare Pages

**Дата проверки:** `15.12.2026` (Asia/Dushanbe)  
**Платформа:** Cloudflare Pages Free (`$0 / месяц`, коммерческое использование разрешено)  
**Способ размещения:** Direct Upload (без подключения GitHub-репозиториев CRM)  
**Проект:** `tozon-legal`  
**Дата вступления Политики в силу:** `15.12.2026`

---

## 1. Фактические публичные URL

- Главная страница юридических документов: `https://tozon-legal.pages.dev/`
- **Политика конфиденциальности (RU / TG):** `https://tozon-legal.pages.dev/privacy-policy/`
- **Порядок удаления персональных данных (RU / TG):** `https://tozon-legal.pages.dev/data-deletion/`

---

## 2. Фактические результаты живых HTTP/HTTPS и Security проверок

Проверка выполнена `15.12.2026` внешним HTTPS-запросом с заголовком `User-Agent: facebookexternalhit/1.1` (имитация внешнего парсера Meta):

| URL | HTTP | Content-Type | RU + TG | 16 разделов | Дата `15.12.2026` | `tel:+992927701613` | Запрещённый контент (API/трекеры/секреты) |
|---|---|---|---|---|---|---|---|
| `https://tozon-legal.pages.dev/` | **200** | `text/html; charset=utf-8` | **ДА** | — | — | **ДА** | **0 (отсутствует)** |
| `https://tozon-legal.pages.dev/privacy-policy/` | **200** | `text/html; charset=utf-8` | **ДА** | **16 RU + 16 TG** | **ДА** | **ДА** | **0 (отсутствует)** |
| `https://tozon-legal.pages.dev/data-deletion/` | **200** | `text/html; charset=utf-8` | **ДА** | — | **ДА** | **ДА** | **0 (отсутствует)** |

### Фактические заголовки безопасности (подтверждены на всех 3 URL)
- `content-security-policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`
- `x-content-type-options: nosniff`
- `x-frame-options: SAMEORIGIN`
- `referrer-policy: strict-origin-when-cross-origin`
- `permissions-policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`

### Подтверждённые критерии приёмки
- Все три страницы открываются без авторизации по HTTPS (`HTTP 200`).
- Переключатель языков `Русский — RU` ↔ `Тоҷикӣ — TG` присутствует и работает локально без сетевых запросов.
- Реквизиты ООО «ТОЗОН» / ҶДММ «ТОЗОН» соответствуют выписке ЕГРЮЛ (`ИНН 630019325`, `РЯМ 6310011648`, `РМИ U0160320195428`, дата регистрации `23.01.2019`).
- Телефон `+992 92 770 16 13` работает как кликабельная ссылка `tel:+992927701613`.
- Отсутствуют секреты, персональные данные клиентов, внутренние маршруты CRM, обращения к CRM API, рекламные пиксели и сторонние трекеры.
- Страницы доступны внешним проверяющим системам Meta (подтверждено как `facebookexternalhit/1.1`, так и успешным созданием активной формы `TOZON PLAZA — CRM Integration Test` в Meta).
- Фактическая стоимость размещения: **$0.00 / месяц** (платные услуги не приобретались).

---

## 3. Зафиксированный визуальный недостаток и локальное исправление

- **Обнаруженный недостаток:** на опубликованной странице `https://tozon-legal.pages.dev/privacy-policy/` в оглавлении (`<ol>`) отображается двойная нумерация разделов (например, `1. 1. Общие положения`), так как список `<ol>` добавляет системный маркер номера поверх `${s.number}. ` в тексте ссылки.
- **Локальное исправление (выполнено в `feat/ai-marketing`, НЕ публиковалось повторно до согласования):**
  - В `D:\tozon-crm-marketing\client\scripts\build-tozon-legal.mjs` удалено дублирование `${s.number}. ` внутри элементов `<li>` оглавления.
  - Пересобран локальный `D:\tozon-crm-marketing\client\tozon-legal\privacy-policy\index.html`.
  - В `TozonLegalStatic.test.js` добавлена регрессионная проверка, запрещающая двойную нумерацию в `<ol>`.
- Повторная загрузка в Cloudflare Pages будет выполнена только после отдельного согласования владельцем (не блокирует C3).

---

## 4. Итоговые статусы M04.4C-P5

- `LEGAL_OWNER_APPROVED` — **VERIFIED**
- `CLOUDFLARE_PROJECT_CREATED` — **VERIFIED** (`tozon-legal.pages.dev`)
- `PRIVACY_POLICY_PUBLIC_VERIFIED` — **VERIFIED**
- `DATA_DELETION_PUBLIC_VERIFIED` — **VERIFIED**
- `HTTPS_VERIFIED` — **VERIFIED**
- `SECURITY_HEADERS_VERIFIED` — **VERIFIED**
- `ZERO_COST_HOSTING_VERIFIED` — **VERIFIED** (`$0/mo`)
- `META_FORM_PRIVACY_URL_READY` — **VERIFIED**
- `M04_4C_P5_COMPLETE` — **COMPLETE**
