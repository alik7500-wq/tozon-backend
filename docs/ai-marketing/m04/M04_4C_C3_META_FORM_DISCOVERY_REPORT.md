# M04.4C-C3 — Отчёт об обнаружении тестовой формы Meta Instant Form

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Страница Facebook:** `TOZON PLAZA` (Page ID: `1353508414520413`)  
**Meta App:** `TOZON AI Marketing` (App ID: `1693612795557994`)  
**Business Portfolio:** `1837125720756139` | **Ad Account:** `1487124836940471`  
**Целевая форма:** `TOZON PLAZA — CRM Integration Test` (`Active`, создана `15.12.2026`, лидов: `0`)

---

## 1. Текущий статус обнаружения формы через Graph API

- **Фактический `Form ID`:** **ОЖИДАЕТ ИНТЕРАКТИВНОГО ЗАПУСКА PREFLIGHT ВЛАДЕЛЬЦЕМ** (`PENDING_OWNER_TTY_PREFLIGHT`).
- **Причина:** По утверждённой политике безопасности (Zero-Secret-on-Disk), `SYSTEM_USER Access Token` с разрешением `leads_retrieval` и `META_LEAD_ADS_APP_SECRET` **не сохранены** в файлах репозитория и `.env.marketing.local`. Скрипт `scripts/runM044cPreflight.mjs` запрашивает их исключительно в интерактивном терминале (zero-echo TTY) и завершился fail-closed с `Interactive TTY required for silent secret input`.
- **Выдумывать или подставлять `Form ID` запрещено.** Статусы `META_FORM_DISCOVERED` и `META_FORM_ID_VERIFIED` остаются **НЕ ПРИСВОЕННЫМИ (PENDING)** до фактического получения ответа Graph API `GET /v27.0/1353508414520413/leadgen_forms`.

---

## 2. Подготовленное расширение обнаружения (M04.4C-C3)

Для того чтобы владелец получил все необходимые метаданные формы за **один read-only запуск** `runM044cPreflight.mjs`, расширен метод `LiveMetaLeadAdsProvider.listPageLeadForms`:

- Запрашиваемые поля (строго GET-only, ZERO PII): `id,name,status,locale,created_time,privacy_policy_url,questions`.
- Возвращаемая структура по каждой форме:
  - `formId` (фактический числовой ID формы в Meta);
  - `name` (название формы);
  - `status` (`ACTIVE` / `ARCHIVED`);
  - `locale`;
  - `createdTime`;
  - `privacyPolicyUrl` (подтверждение привязки `https://tozon-legal.pages.dev/privacy-policy/`);
  - `questions[]` (`{ key, type, label }` — перечень полей формы для точной проверки маппинга в `leadNormalizer.service.js`).

---

## 3. Команда получения фактического Form ID (выполняется владельцем)

```powershell
cd D:\tozon-crm-marketing\server
node scripts/runM044cPreflight.mjs --page-id=1353508414520413
```

Скрипт:
- НЕ создаёт и НЕ изменяет подписку `leadgen` (строго GET-only);
- НЕ запрашивает реальные персональные данные лидов;
- НЕ выводит токены и секреты.
