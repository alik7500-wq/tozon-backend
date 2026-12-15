# M04.4C-C4.2 — Live Safety & Auto-Stop Fix Report

**Дата:** `15.12.2026 16:20` (Asia/Dushanbe) / `2026-12-15T11:20Z`  
**Ветка:** `feat/ai-marketing`  
**Сервис:** `tozon-marketing-webhook-sandbox` (`https://tozon-marketing-webhook-sandbox.onrender.com`)

---

## 1. Приоритет P0 — Фактическое состояние Render Sandbox (`ROLLBACK: BLOCKED`)

Живая проверка `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` (`2026-12-15T11:19Z` / `16:19` Душанбе):

```json
{
  "ok": true,
  "provider": "LIVE_META_LEAD_ADS_PROVIDER",
  "isMock": false,
  "webhookEnabled": true,
  "workerEnabled": true,
  "workerActive": true,
  "liveWindowMinutes": 30,
  "liveWindowExpiresAt": "2026-12-15T11:49:08.419Z",
  "liveWindowExpired": false,
  "hasPageToken": true,
  "allowedPageIds": ["1353508414520413"],
  "allowedFormIds": ["1097543083291122"],
  "dbReachable": true
}
```

- **Фактический статус отката:** **`ROLLBACK: BLOCKED`** (`ROLLBACK_BLOCKED`).
- **Причина:** Live Worker остаётся активным на Render (и из-за старого относительного таймера при cold start окно снова продлилось до `11:49:08Z`), а у агента отсутствует API/CLI доступ к Render Dashboard (`RENDER_CLI_NOT_INSTALLED`).

### Немедленная инструкция отката для владельца (Render Dashboard → `tozon-marketing-webhook-sandbox` → Environment)
1. Установить:
   - `MARKETING_LEAD_ADS_ENABLED=false`
   - `MARKETING_LEAD_ADS_PROVIDER=mock`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=false`
   - `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`
   - `MARKETING_AI_LIVE_ENABLED=false`
2. **Удалить** временную переменную `META_LEAD_ADS_PAGE_TOKEN` (исключительно из Sandbox Render).
3. Нажать **Save Changes** и выполнить **Manual Deploy → Deploy latest commit** (`feat/ai-marketing` с новым абсолютным автостопом `MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`).
4. Подтвердить `GET https://tozon-marketing-webhook-sandbox.onrender.com/health`:
   - `isMock: true`, `workerEnabled: false`, `workerActive: false`, `hasPageToken: false`, `liveWindowStatus: "NOT_APPLICABLE"`.

---

## 2. Исправление механизма автостопа (`AUTO-STOP FIX: PASS`)

Относительный таймер (`MARKETING_LEAD_ADS_LIVE_WINDOW_MINUTES` / `Date.now() + 30 min`) полностью заменён на **абсолютный срок действия в UTC**:

**`MARKETING_LEAD_ADS_LIVE_EXPIRES_AT`** (ISO 8601 UTC, например `2026-12-15T12:30:00Z`)

### Изменённые модули
- `src/modules/marketing/leadAds/leadAds.config.js`: добавлены `evaluateLiveWindow()` и `assertLiveWindowActive()` со строгой проверкой формата ISO 8601 UTC (`Z` или `±HH:MM`).
- `src/modules/marketing/leadAds/leadQueueWorker.service.js`: `_assertExecutionAllowed()` вызывает `assertLiveWindowActive(this._config)` перед каждым шагом обработки.
- `src/modules/marketing/leadAds/liveMetaLeadAds.provider.js`: `getLeadById()` вызывает `assertLiveWindowActive(this._config)` до любого сетевого вызова Meta Graph API.
- `src/modules/marketing/leadAds/webhookSandboxServer.js`:
  - полностью убран расчёт относительного окна при старте;
  - при `MISSING`, `INVALID` или `EXPIRED` фоновый Live Worker **не запускается** (`LIVE_WORKER_BLOCKED_ON_BOOT`);
  - при наступлении дедлайна воркер немедленно останавливается (`LIVE_WORKER_AUTO_STOPPED_WINDOW_EXPIRED`);
  - перезапуск контейнера, cold start и повторные вызовы `/health` **никогда не продлевают срок**;
  - `/health` безопасно возвращает `liveWindowStatus` (`NOT_APPLICABLE | ACTIVE | EXPIRED | MISSING | INVALID`), `liveWindowExpiresAt`, `liveWindowExpired`, `workerActive` — без раскрытия токенов и секретов.

---

## 3. Сводка статусов безопасности

- `ROLLBACK`: **`BLOCKED`** (требует действия владельца в Render Dashboard)
- `AUTO-STOP FIX`: **`PASS`** (реализовано и подтверждено автотестами)
- `PRODUCTION`: **`BLOCKED`**
