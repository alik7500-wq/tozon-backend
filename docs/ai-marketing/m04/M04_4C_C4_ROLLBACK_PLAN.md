# M04.4C-C4 — План аварийной остановки и возврата в исходную конфигурацию (Rollback Plan)

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Сервис:** `tozon-marketing-webhook-sandbox` (Render Free Tier)  
**База данных:** `sxhbruwgjaeoritzpmkh` (Supabase Marketing Sandbox)

---

## 1. Условия немедленной аварийной остановки (Kill Switch)

Тестирование немедленно останавливается и выполняется полный откат, если возникает любое из условий:
1. Прошло **30 минут** с момента включения Live-конфигурации (жёсткое ограничение окна тестирования).
2. Получено хотя бы одно непредвиденное событие (чужой `page_id` / `form_id`, реальный лид вместо синтетического).
3. Возникла ошибка авторизации Meta (`401`/`190`), ошибка БД (`503`) или несоответствие целевой БД.
4. Завершены все 12 проверок Live E2E (штатный обязательный откат).

---

## 2. Пошаговый откат Render Sandbox (время выполнения ≤ 2 минуты)

1. Открыть Render Dashboard → сервис **`tozon-marketing-webhook-sandbox`** → **Environment**.
2. Вернуть исходные безопасные значения:
   - `MARKETING_LEAD_ADS_ENABLED=false`
   - `MARKETING_LEAD_ADS_PROVIDER=mock`
   - `MARKETING_LEAD_ADS_WORKER_ENABLED=false`
   - `MARKETING_LEAD_ADS_RECOVERY_ENABLED=false`
   - `MARKETING_AI_LIVE_ENABLED=false`
   - **Удалить** переменную `META_LEAD_ADS_PAGE_TOKEN` (если добавлялась на время теста).
   - *(Опционально сохранить `MARKETING_LEAD_ADS_ALLOWED_PAGE_IDS=1353508414520413` и `MARKETING_LEAD_ADS_ALLOWED_FORM_IDS=1097543083291122` как постоянный защитный барьер).*
3. Нажать **Save Changes** (Render автоматически перезапустит контейнер в Mock-режиме).
4. В случае экстренной ситуации — нажать **Manual Suspend Service** в Render (мгновенная остановка за <5 секунд).

---

## 3. Проверка успешного восстановления исходной конфигурации

Выполнить `GET https://tozon-marketing-webhook-sandbox.onrender.com/health` и убедиться:
- `ok: true`
- `isMock: true`
- `provider: "MOCK_META_LEAD_ADS_PROVIDER"`
- `workerEnabled: false`
- `hasPageToken: false`
- `dbReachable: true` (`aws-1-eu-central-1.pooler.supabase.com:6543`)

---

## 4. Очистка тестовых данных (по желанию владельца)

- В Meta Lead Ads Testing Tool (`https://developers.facebook.com/tools/lead-ads-testing/`) можно нажать **Delete Lead** для удаления синтетической тестовой заявки на стороне Meta.
- Подписка Meta `leadgen` (`App 1693612795557994` → `Page 1353508414520413`) **НЕ затрагивается и НЕ удаляется**.
- Production БД (`yeslzrrcwgcqfxhgbrqk`) не требует отката, так как физически изолирована и не используется.
