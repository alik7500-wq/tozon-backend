# M04.4C-C3 — Отчёт о повторном Meta Preflight

**Дата:** `15.12.2026` (Asia/Dushanbe)  
**Команда:** `node scripts/runM044cPreflight.mjs --page-id=1353508414520413`  
**Целевой App ID:** `1693612795557994` | **Page ID:** `1353508414520413` | **Graph API:** `v27.0`

---

## 1. Фактический результат запуска в неинтерактивной среде агента

```text
=== M04.4C Phase C1 Read-Only Meta Preflight (App=1693612795557994, Page=1353508414520413, Graph=v27.0) ===
[C1 PREFLIGHT FATAL] {
  ok: false,
  code: 'UNKNOWN_ERROR',
  message: 'Interactive TTY required for silent secret input.',
  metaDiagnostics: null
}
```

### Диагноз (ожидаемое fail-closed поведение безопасности)
1. В `D:\tozon-crm-marketing\server\.env.marketing.local` присутствуют только переменные предыдущих этапов (`META_ACCESS_TOKEN` с правом `ads_read`, `OPENAI_API_KEY`, `META_LEAD_ADS_VERIFY_TOKEN` и др.).
2. `SYSTEM_USER Token` (с `leads_retrieval` и `pages_manage_metadata`) и `META_LEAD_ADS_APP_SECRET` намеренно **не хранятся на диске**, чтобы исключить риск утечки.
3. Повторная подписка `leadgen` **не выполнялась** (запрещено правилами M04.4C-C3).

---

## 2. Статус проверок Preflight

| Шаг Preflight | Статус C3 | Комментарий |
|---|---|---|
| `[1/5] debug_token` (валидность, срок, scopes) | **PENDING_OWNER_TTY** | Ранее подтверждено в C1 (`expires 2027-02-11`), требуется повторное подтверждение владельцем в TTY |
| `[2/5] Page Info` (`1353508414520413`) | **PENDING_OWNER_TTY** | Требуется повторный запуск в TTY владельца |
| `[3/5] Page Access Token Exchange` (GET-only) | **PENDING_OWNER_TTY** | Обмен в памяти без сохранения на диск |
| `[4/5] leadgen_forms` (`Form ID` + `questions`) | **PENDING_OWNER_TTY** | Расширено в C3 для вывода `questions` и `privacyPolicyUrl` |
| `[5/5] subscribed_apps` (`leadgen`) | **PENDING_OWNER_TTY** | Строго GET-проверка существующей подписки без переподписки |

**Итоговый статус Preflight:** `META_PREFLIGHT_PASS` **НЕ ПРИСВОЕН** до фактического прохождения всех 5 шагов в терминале владельца.
