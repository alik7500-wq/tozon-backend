# M04.4C-C4.5 — План финальной проверки живой доставки Meta Webhook (Final Live Webhook Verification)

**Дата подготовки:** `16.12.2026` (Asia/Dushanbe)  
**Статус:** **`PREPARED_AWAITING_OWNER_APPROVAL`** *(НЕ запускать без отдельного разрешения владельца!)*  
**Предпосылка:** Успешное завершение M04.4C-C4.4 (Controlled Lead Recovery для `1155146997509754`).

---

## 1. Цель M04.4C-C4.5

Отдельно от Recovery подтвердить **автоматическую доставку живого `leadgen` Webhook от Meta** на `https://tozon-marketing-webhook-sandbox.onrender.com/api/marketing/webhooks/meta-leadgen` теперь, когда:
- условия `leadgen_tos_accepted` приняты (`true`);
- системному пользователю `TozonMarketing` включено разрешение «Лиды» для страницы `TOZON PLAZA`;
- на Render развёрнут абсолютный UTC-автостоп `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT` (`8d51176`).

---

## 2. Безопасная конфигурация окна тестирования (ровно 15 минут UTC)

Выполняется **ТОЛЬКО после отдельного разрешения владельца**:

1. В Render Sandbox (`tozon-marketing-webhook-sandbox` → Environment) временно установить:
   - `MARKETING_LEAD_ADS_ENABLED=true`
   - `MARKETING_LEAD_ADS_PROVIDER=live`
   - `MARKETING_LEAD_ADS_WEBHOOK_ENABLED=true`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=true`
   - `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT=<ISO_UTC_PLUS_15M>` *(абсолютный UTC, не продлевается при рестарте!)*
   - `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413`
   - `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122`
   - `META_LEAD_ADS_PAGE_TOKEN=<SYSTEM_USER или Page Token>`
2. Подтвердить по `GET /health`: `liveWindowStatus: "ACTIVE"`, `workerActive: true`, `isMock: false`, `dbReachable: true`.
3. В Meta Lead Ads Testing Tool (`https://developers.facebook.com/tools/lead-ads-testing/`):
   - предварительно убедиться в Business Settings → Integrations → Leads Access, что приложению `TOZON AI Marketing` (`1693612795557994`) выдан доступ к лидам страницы `TOZON PLAZA`;
   - создать **1 новую синтетическую заявку** (без реальных ПДн) по форме `1097543083291122` и нажать **Track Status**.
4. Зафиксировать доказательства:
   - `WEBHOOK_RECEIVED` → `WEBHOOK_SIGNATURE_VERIFIED` → `LEAD_EVENT_ENQUEUED` → `WORKER_JOB_PROCESSED` в Render Logs;
   - новую запись в `mkt_lead_ingest_queue` (`status='COMPLETED'`) и `mkt_sandbox_leads` (`NEEDS_REVIEW` или `ASSIGNED`, +1 к числу записей);
   - повторную проверку дедупликации без создания новой заявки в Meta.
5. **Обязательный откат сразу после теста (не дожидаясь истечения 15 минут):**
   - вернуть `MARKETING_LEAD_ADS_ENABLED=false`, `MARKETING_LEAD_ADS_PROVIDER=mock`, `MARKETING_LEAD_ADS_WORKER_ENABLED=false`, удалить `META_LEAD_ADS_PAGE_TOKEN` и `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`;
   - подтвердить `GET /health` → `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`.

---

## 3. Ограничения

- Не затрагивать Production CRM, Production БД (`yeslzrrcwgcqfxhgbrqk`), `main`, Instagram Direct и `POPUTKI.ONLINE`.
- Не запускать рекламу и не расходовать бюджет.
- К M05 не переходить до закрытия M04.4C-C4.5.
