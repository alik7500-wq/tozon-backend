# M04.4C-C4 — План контролируемого Live Meta Lead Ads Sandbox E2E

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Контур:** исключительно Marketing Sandbox (`tozon-marketing-webhook-sandbox.onrender.com` + Supabase Sandbox `sxhbruwgjaeoritzpmkh`)  
**Ограничение окна тестирования:** не более **30 минут** с момента временного включения Live-конфигурации, с обязательным немедленным откатом в Mock / `workerEnabled=false` после завершения 12 проверок.

---

## 1. Целевые параметры изоляции (Whitelist)

- `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`
- `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122`
- `META_LEAD_ADS_PAGE_ID=1353508414520413`
- `META_LEAD_ADS_FORM_ID=1097543083291122`
- `META_LEAD_ADS_PILOT_PROJECT_ID=101` (или согласованный ID проекта TOZON PLAZA в Sandbox БД `sxhbruwgjaeoritzpmkh`)
- `META_API_VERSION=v27.0`
- `MARKETING_SANDBOX_CRM_INTAKE_ENABLED=true`
- **Внешние уведомления (SMS / WhatsApp / Telegram):** отключены архитектурно — `SandboxCrmIntakeService` не вызывает никаких внешних каналов уведомлений.
- **Коммерческая аналитика Production CRM:** тестовые заявки записываются исключительно в таблицы `mkt_sandbox_*` изолированной БД `sxhbruwgjaeoritzpmkh` и физически не попадают в Production CRM (`yeslzrrcwgcqfxhgbrqk`).

---

## 2. Пошаговый план временного переключения Mock → Live (ТОЛЬКО после разрешения владельца)

1. **Предпусковая проверка Sandbox БД (`sxhbruwgjaeoritzpmkh`):**
   - Проверить отсутствие посторонних необработанных задач в `mkt_lead_ingest_queue` (кроме ранее зафиксированной карантинной тестовой записи из M04.3).
   - Убедиться, что в `mkt_lead_channel_bindings` активна точная привязка `meta_page_id='1353508414520413'`, `meta_form_id='1097543083291122'` → `TOZON PLAZA`.
2. **Обновление Render Sandbox (`tozon-marketing-webhook-sandbox`) до последнего коммита `feat/ai-marketing`:**
   - В Render Environment установить:
     - `MARKETING_LEAD_ADS_ENABLED=true`
     - `MARKETING_LEAD_ADS_PROVIDER=live`
     - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`
     - `MARKETING_LEAD_ADS_WORKER_ENABLED=true`
     - `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`
     - `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122`
     - `META_LEAD_ADS_PAGE_ID=1353508414520413`
     - `META_LEAD_ADS_FORM_ID=1097543083291122`
     - `META_LEAD_ADS_PAGE_TOKEN=<SYSTEM_USER или Page Access Token>` *(LiveMetaLeadAdsProvider автоматически выполнит обмен SYSTEM_USER → Page Access Token в памяти при необходимости)*
3. **Проверка `/health` после редеплоя:**
   - Подтвердить `ok: true`, `dbReachable: true`, `isMock: false`, `webhookEnabled: true`, `workerEnabled: true`, `hasPageToken: true`, `allowedPageIds: ["1353508414520413"]`, `allowedFormIds: ["1097543083291122"]`, `sandboxCrmIntakeEnabled: true`.
4. **Создание 1 синтетической заявки в Meta Lead Ads Testing Tool (`https://developers.facebook.com/tools/lead-ads-testing/`):**
   - Выбрать Page `TOZON PLAZA` (`1353508414520413`) и Form `TOZON PLAZA — CRM Integration Test` (`1097543083291122`).
   - Создать ровно 1 синтетический лид (без реальных ПДн).
   - *(Примечание: если Meta Testing Tool сгенерирует заглушку `<test lead: dummy data for phone_number>`, лид безопасно попадёт в `NEEDS_REVIEW`; для проверки полной нормализации телефона `+992...` при желании можно указать синтетический номер вида `+992920000001` в Preview Form / Test Lead).*
5. **Фиксация всех 12 этапов цепочки с временными метками:**
   1. Создание тестового лида в Meta (`leadgen_id`, `t0`).
   2. Получение POST Webhook в Render Logs (`WEBHOOK_RECEIVED`, `t1`).
   3. Проверка подписи (`WEBHOOK_SIGNATURE_VERIFIED`, `t2`).
   4. Проверка `Page ID=1353508414520413` и `Form ID=1097543083291122` (`LEAD_EVENT_ENQUEUED`, `t3`).
   5. Получение данных лида через `GET /v27.0/{leadgen_id}` (`LiveMetaLeadAdsProvider`, `t4`).
   6. Нормализация полей (`full_name`, `email`, `phone_number`, `t5`).
   7. Определение источника `META_LEAD_ADS`.
   8. Привязка к `TOZON PLAZA`.
   9. Создание 1 записи в `mkt_sandbox_leads` / `mkt_sandbox_contacts` / `mkt_sandbox_lead_touchpoints`.
   10. Проверка отображения заявки в разделе «Лиды» Sandbox.
   11. Повторная доставка / обработка того же `leadgen_id` → `LEAD_EVENT_DUPLICATE` (0 новых записей).
   12. Проверка журнала попыток (`mkt_lead_ingest_attempts`) и отсутствия ошибок.
6. **Немедленный откат (Rollback):**
   - Выполнить `M04_4C_C4_ROLLBACK_PLAN.md` сразу после завершения проверок (вернуть `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN` из Render Environment).
   - Сформировать итоговый отчёт `M04_4C_C4_LIVE_E2E_REPORT.md`.
