# M04.4C-C3 — Действия владельца перед сквозным тестированием

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Контур:** Marketing Sandbox (`feat/ai-marketing`)

---

## Шаг 1 (Обязательный). Выполнить повторный Meta Preflight для получения фактического Form ID

По политике безопасности (Zero-Secret-on-Disk) `SYSTEM_USER Access Token` и `META_LEAD_ADS_APP_SECRET` не хранятся на диске, поэтому запуск выполняется в вашем терминале (ввод секретов скрыт, в лог не попадает):

```powershell
cd D:\tozon-crm-marketing\server
node scripts/runM044cPreflight.mjs --page-id=1353508414520413
```

1. При запросе введите `SYSTEM_USER Access Token` (ввод невидимый) и нажмите `Enter`.
2. При запросе введите `META_LEAD_ADS_APP_SECRET` (ввод невидимый) и нажмите `Enter`.
3. Скопируйте и пришлите в чат **только безопасный консольный вывод** (блоки `[1/5]`–`[5/5]` и строку `C1 PREFLIGHT RESULT`) — в нём будут фактический `formId`, `status`, `privacyPolicyUrl`, список полей `questions` формы `TOZON PLAZA — CRM Integration Test` и статус подписки `leadgen`.

> Скрипт строго GET-only: подписку `leadgen` повторно НЕ создаёт, реальные лиды НЕ запрашивает, секреты НЕ печатает.

---

## Шаг 2 (Опционально, по вашему решению). Устранить двойную нумерацию в оглавлении политики конфиденциальности

Локальное исправление уже готово и проверено автотестами в папке:
```text
D:\tozon-crm-marketing\client\tozon-legal
```
Когда решите обновить публичную страницу `https://tozon-legal.pages.dev/privacy-policy/`, достаточно в Cloudflare Pages → проект `tozon-legal` → **Create new deployment** загрузить обновлённую папку `D:\tozon-crm-marketing\client\tozon-legal`. Это не блокирует Шаг 1 и Шаг 3.

---

## Шаг 3 (После получения Form ID). Разрешение на контролируемый E2E-тест в Sandbox

После того как мы проверим фактический `Form ID` и поля `questions` из Шага 1, потребуется ваше явное разрешение на:
1. Деплой последнего коммита `feat/ai-marketing` (с allowlist `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS` / `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS`) в Render Sandbox `tozon-marketing-webhook-sandbox`.
2. Добавление привязки `Page 1353508414520413` + `Form <FACTUAL_FORM_ID>` → `TOZON PLAZA` в таблицу `mkt_lead_channel_bindings` изолированной БД Sandbox (`sxhbruwgjaeoritzpmkh`).
3. Временное включение в Render Sandbox Environment:
   - `MARKETING_LEAD_ADS_ENABLED=true`
   - `MARKETING_LEAD_ADS_PROVIDER=live`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=true`
   - `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`
   - `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=<FACTUAL_FORM_ID>`
   - `META_LEAD_ADS_PAGE_TOKEN=<Page Access Token или System User Token>`
4. Отправку **одной синтетической тестовой заявки** (без реальных ПДн) через **Meta Lead Ads Testing Tool** и прогон всех 10 сценариев проверки, с последующим возвратом `MARKETING_LEAD_ADS_WORKER_ENABLED=false`.
