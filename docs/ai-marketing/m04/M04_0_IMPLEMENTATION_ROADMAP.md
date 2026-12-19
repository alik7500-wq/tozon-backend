# M04.0 — Дорожная карта реализации M04.1–M04.7

- **Пилотный объект:** `TOZON PLAZA` (`project_id = 3`).
- **Среда разработки и тестирования:** исключительно Marketing Sandbox (`feat/ai-marketing`, PGlite для миграций, 0 изменений в Production БД, Instagram Direct и POPUTKI.ONLINE).

---

## 1. Подэтапы M04.1–M04.7, критерии приёмки и оценка сложности

| Подэтап | Содержание | Сложность | Критерии приёмки |
|---|---|---|---|
| **M04.1 — Схема БД, Webhook & Queue Foundation** | Черновики миграций `085`–`088` (PGlite + rollback), `MetaLeadWebhookController` (`GET` challenge + `POST` `X-Hub-Signature-256`), `mkt_lead_ingest_queue`, DLQ, `MockMetaLeadAdsAdapter` | **Средняя (3–4 дн.)** | PGlite миграции + rollback PASS; проверка подписи + тайминг-атака + replay protection PASS; 0 обращений к Production БД |
| **M04.2 — Meta Lead Ads Live Read-Only Adapter & Recovery Sync** | `MetaLeadAdsAdapter` (`GET /{leadgen_id}`, fallback на `ads_read` для `campaign_id`/`adset_id`, `GET /{form_id}/leads` за 90-дневное окно), шифрование Page Token (`AES-256-GCM`) | **Средняя (3 дн.)** | Тест на реальной тестовой форме TOZON PLAZA (Meta Lead Ads Testing Tool); корректное разделение `FB` vs `IG`; Recovery Sync без дублей |
| **M04.3 — 2-уровневая дедупликация, CRM Intake & SLA** | Интеграция воркера с `crm_intake_lead`, `ContactsService` (с защитой `AMBIGUOUS`), `mkt_lead_touchpoints` (append-only), переиспользование `RoundRobinService` и `leadSla.service.js`, + UTM Web Form adapter | **Высокая (4–5 дн.)** | Тесты параллельных webhook (0 дублей); 2 разных человека с одним ФИО не сливаются; повторный лид сохраняет `is_first_touch`; кросс-ЖК создаёт отдельный проектный лид |
| **M04.4 — Движок атрибуции сделок (First & Last Paid Touch)** | `AttributionEngine`, заполнение `mkt_deal_attributions` (`UNIQUE (deal_id, attribution_model)`), обработка отмен, расторжений, смены менеджера и кросс-ЖК | **Высокая (4 дн.)** | 0 двойного учёта договора в одной модели; 1 клиент → N квартир; расторгнутые договоры исключаются из активной суммы |
| **M04.5 — Read-Only финансовая атрибуция (ПКО, ROAS, CAC)** | Агрегатор поверх `deals`, `payments` (`isCustomerPko`, `!isVoidedPko`), `accountingScope` (`AB`/`VG`), `barterRealization` (строго вне Cash), `MetaMarketingPlatformAdapter` (расходы) | **Высокая (4–5 дн.)** | Договоры ≠ ПКО; бартер и ДЗ исключены из Cash ROAS; аннулированные ПКО и возвраты вычитаются; валютная точность integer minor units |
| **M04.6 — UI «Marketing → Рекламные заявки» & RBAC** | Гранулярные права M04 в `marketingAccess.js`, Frontend-раздел «Рекламные заявки» + фильтры + SLA + DLQ панель + Excel-экспорт | **Средняя (3–4 дн.)** | Маскирование PII без прав; fail-closed `allowed_project_ids`; Frontend tests + `vite build` PASS; нет дублирующей воронки |
| **M04.7 — E2E Sandbox Acceptance & Handoff to M05** | Полный прогон сквозной цепочки (синтетика + тестовая заявка Meta), регрессия Backend + Frontend, сверка финансов, отчёт приёмки | **Низкая (2 дн.)** | 100% зелёная регрессия, 0 утечек секретов/PII, готовность к M05 (Финансовая эффективность) |

---

## 2. Ключевые риски и меры снижения

| Риск | Вероятность | Митигация |
|---|---|---|
| **Leads Access Manager блокирует webhook** | Высокая | Чёткий чек-лист в `M04_0_OWNER_ACTIONS.md` + диагностика статуса `REAUTH_REQUIRED` + периодический `Recovery Sync` |
| **Устаревание Page Access Token (60 дней)** | Средняя | Использовать Never-Expiring System User Page Token (через `TozonMarketing`), мониторинг кода ошибки `190` |
| **Гонка параллельных webhook от Meta** | Средняя | `UNIQUE (external_source, external_lead_id)` на Уровне 1 + `pg_advisory_xact_lock(hashtext(phone))` на Уровне 2 |
| **Смешение валют USD (Meta) и TJS (ПКО)** | Высокая | Хранение в integer minor units + конвертация строго по подтверждённому курсу CRM (`eskhata-rate.service.js`) с фиксацией даты и источника |
| **Затрагивание Instagram Direct / POPUTKI.ONLINE** | Низкая | Изолированный роут `/api/marketing/webhooks/meta-leadgen`, отдельное Meta App `TOZON AI Marketing`, строгий белый список `projects` |

---

## 3. План тестирования (для M04.1–M04.7)

- **Unit-тесты:** HMAC-SHA256 подпись (`valid`, `invalid`, `missing`, timing-safe), 2-уровневая дедупликация, First Touch vs Last Paid Touch, финансовая математика (ПКО vs Договор vs Бартер vs Возвраты vs ДЗ).
- **PGlite DB-тесты:** миграции `085`–`088` + симметричные rollback-скрипты, `UNIQUE`-ограничения, RLS + `REVOKE ALL FROM anon, authenticated`, конкурентные вставки.
- **RBAC-тесты:** матрица всех 6 ролей, fail-closed `user_project_access`, маскирование PII, отсутствие авто-расширения прав существующих пользователей.
- **Регрессия:** сохранение всех `287+` Backend-тестов и Frontend-тестов, `Sandbox DB Safety Guard` (`0` обращений к Production БД).

---

## 4. Фактический статус выполнения Roadmap (обновлено `17.12.2026`)

| Этап | Фактический статус | Документ закрытия / План |
|---|---|---|
| **M04.1–M04.4C (Meta Lead Ads Webhook, Cloud Sandbox PostgreSQL, Legal Cloudflare Pages, Live E2E)** | **`COMPLETED` (Marketing Sandbox)** | `docs/ai-marketing/m04/M04_FINAL_ACCEPTANCE_REPORT.md` (автоматический Live E2E `4290489851190603` за 4.58 с, Rollback `PASS`, 26/26 файлов / 156/156 тестов `PASS`) |
| **M05.1 (Financial Analytics Foundation: Metrics Dictionary, Attribution, Migration 091, Synthetic Fixtures & Tests)** | **`COMPLETED` (Marketing Sandbox)** | `docs/ai-marketing/m05/M05_1_FINANCIAL_FOUNDATION_REPORT.md` (18 метрик, Contract/Recognized/Cash разделены, ROI=N/A без себестоимости, 27/27 файлов / 160/160 тестов `PASS`) |
| **M05.2 (Financial Analytics Dashboard UI, Read-Only API & 7-Sheet Excel Export)** | **`COMPLETED` (Marketing Sandbox)** | `docs/ai-marketing/m05/M05_2_DASHBOARD_REPORT.md` (6 экранов, 18 метрик, 7 листов Excel, 28/28 Backend + 6/6 Frontend + Vite Build `PASS`) |
| **M05.3 / M05.3.5 (Financial Data Adapter, Accounting Rules, Sandbox Reconciliation, Browser Acceptance, Cloud Migration `091`, Server Access & Verified Local Backup)** | **`COMPLETED` (Marketing Sandbox)** | `docs/ai-marketing/m05/M05_3_CLOUD_FINAL_ACCEPTANCE.md`, `M05_3_FINAL_REPORT.md` (миграция `091`, RLS, Schema Parity, Client Security, Server Access, Local PG 17.12 Backup + SHA256 + Full-Row Restore Validation, 31/31 Backend / 172 теста + 6/6 Frontend + Vite Build = `PASS`) |
| **M05.4.1A–C (Secure Read-Only Layer `092`, Live Production Preflight `7/7 PASS`, Baseline `AB/VG` & Pro Backup Check)** | **`COMPLETED` (Marketing Sandbox + Read-Only Preflight PASS на `yeslzrrcwgcqfxhgbrqk`)** | `docs/ai-marketing/m05/M05_4_1C_FINAL_REPORT.md`, `M05_4_1D_EXECUTION_CHECKLIST.md` (`8/8` таблиц, `46/46` столбцов, `35` индексов, Supabase Pro Daily Backup подтверждён) |
| **M05.4.1D (Apply Migration `092` in Production `yeslzrrcwgcqfxhgbrqk`)** | **`COMPLETED` (`2026-12-18`, `ACTIVE_INCIDENTS=0`, `verify.sql 7/7 PASS`, 6/6 views PASS, 100% full-row checksum match)** | `docs/ai-marketing/m05/M05_4_1D_FINAL_REPORT.md` |
| **M05.4.2 (Automated 11-Area Live Financial Reconciliation via `tozon_marketing_readonly`)** | **`COMPLETED` (`2026-12-18 11:37Z`, 6/6 views, `residual=0` на разложении разницы А/Б и В/Г, реестр `DQ-01..DQ-08`, `ROI=N/A`, `CAC/ROAS=DATA_GAP`)** | `docs/ai-marketing/m05/M05_4_2_LIVE_FINANCIAL_RECONCILIATION_REPORT.md`, `M05_4_2_DISCREPANCY_BREAKDOWN.md`, `M05_4_2_DATA_QUALITY_REPORT.md`, `M05_4_2_FINAL_REPORT.md` |
| **M05.4.3 (Financial Data Quality Remediation: Migration `093` Sandbox, R01–R07, Non-Overlapping Decomposition, 10-Subsource Attribution, Barter/Resettlement/ROI Models)** | **`M05.4.3 SANDBOX_READY / PRODUCTION_BLOCKED`** (миграция `093` проверена в PGlite `4/4 PASS` + rollback, в Production НЕ применялась) | `docs/ai-marketing/m05/M05_4_3_DATA_QUALITY_REMEDIATION_PLAN.md`, `M05_4_3_FINANCIAL_FORMULAS.md`, `M05_4_3_ATTRIBUTION_ARCHITECTURE.md`, `M05_4_3_MIGRATION_093_REPORT.md`, `M05_4_3_FINAL_REPORT.md` |
| **M05.4.4 / M05.4.4A (Migration `093` Production Preflight, Final GO Gate, Exact Areas & M05.4.5 Finance Ledger Plan)** | **`FINAL_GO / READY_FOR_OWNER_APPROVAL`** (`ACTIVE_INCIDENTS=0`, `092` 6/6 views live, `093` НЕ применялась, Backend **36/36 / 187/187 PASS**, Frontend **6/6 / 15/15 + `vite build` PASS**, AB `5,894.77 m²` / VG `149.96 m²`) | `docs/ai-marketing/m05/M05_4_4_PRODUCTION_PREFLIGHT_REPORT.md`, `M05_4_4_EXECUTION_CHECKLIST.md`, `M05_4_4_ROLLBACK_PLAN.md`, `M05_4_4_GO_NO_GO_REPORT.md` |
| **Production Deploy (M04–M05)** | **`BLOCKED`** | Требует закрытия предпродакшн-требований (`MKT-TD-03`, `MKT-TD-05`, **`MKT-TD-06` выделенная least-privilege роль БД вместо `postgres`**, реестр миграций, боевой хостинг) и отдельного разрешения владельца |

