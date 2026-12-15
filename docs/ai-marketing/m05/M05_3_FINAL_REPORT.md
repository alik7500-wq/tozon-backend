# M05.3 — Financial Data Sources Integration & Sandbox Validation Final Report

**Дата:** `16.12.2026` (Asia/Dushanbe) · **Ветка:** `feat/ai-marketing` (Marketing Sandbox)

---

## 1. Итоговые статусы приёмки M05.3 (14 статусов)

- **M05.3:** **`PARTIAL`** *(все локальные компоненты, адаптер, правила учёта, сверки, 8 реальных браузерных скриншотов и полная регрессия — `PASS`; облачное применение миграции `091` в `sxhbruwgjaeoritzpmkh` ожидает запуска SQL владельцем)*
- **MIGRATION 091 CLOUD:** **`BLOCKED`** *(PGlite `up`/`down`/RLS — `PASS`; облачное применение в `sxhbruwgjaeoritzpmkh` ожидает запуска владельцем по `M05_3_MIGRATION_091_REPORT.md`)*
- **BROWSER ACCEPTANCE:** **`PASS`** *(8 реальных браузерных скриншотов всех 6 экранов + Desktop 1440×1050, Tablet 768×1200, Mobile 390×1200; мобильный overflow исправлен и перепроверен)*
- **CRM SOURCE MAPPING:** **`PARTIAL`** *(11 основных таблиц CRM `VERIFIED` по локальным миграциям `001–091`; реализация бартера и себестоимость `MISSING`, переселение и блоки `AB`/`VG` `UNVERIFIED` до согласованных read-only запросов M05.4)*
- **FINANCIAL ADAPTER:** **`PASS`** *(`SandboxFinancialDataAdapter` read-only + idempotency + RBAC + Zero-PII; `ProductionCrmFinancialAdapterStub` отключён по умолчанию)*
- **ATTRIBUTION:** **`PASS`** *(First/Last Touch, мульти-лиды/мульти-договоры, DIRECT/ORGANIC/UNKNOWN, ручной override, 0 двойного учёта)*
- **FX INTEGRATION:** **`PARTIAL`** *(4-уровневый исторический приоритет и защита от подмены текущим курсом — `PASS`; реальный исторический backfill НБТ/Эсхата отложен до утверждения источника владельцем)*
- **SANDBOX RECONCILIATION:** **`PASS`** *(11/11 контрольных сверок, `discrepanciesCount: 0` на Sandbox fixtures)*
- **REAL DATA RECONCILIATION:** **`NOT_STARTED`** *(выделено в M05.4 после разрешения владельца)*
- **PROJECT ISOLATION:** **`PASS`**
- **DATA SECURITY:** **`PASS`** *(0 обращений к Production DB, RLS + FORCE RLS, Zero-PII, Sandbox DB Guard `4/4` PASS)*
- **REGRESSION:** **`PASS`** *(Backend `29/29` файлов / `169/169` тестов + Frontend `6/6` файлов / `15/15` тестов + Vite Production Build)*
- **M05.4:** **`READY`** *(после применения миграции `091` в облачной Sandbox и отдельного разрешения владельца на согласованные read-only запросы из `M05_3_PRODUCTION_READ_ONLY_PLAN.md`)*
- **PRODUCTION:** **`BLOCKED`**

---

## 2. Неподтверждённые источники и оставшиеся риски

- **Неподтверждённые источники:** таблица реализации бартерного имущества (`MISSING`), SQL-схема переселения и компенсационной площади (`UNVERIFIED`), точный маппинг блоков `AB`/`VG` в `buildings`/`cash_desks` (`UNVERIFIED`), себестоимость строительства для `ROI` (`MISSING` → `ROI = N/A`), реальный исторический backfill курсов НБТ/Эсхата.
- **Оставшиеся риски:** необходимость применения миграции `091` в `sxhbruwgjaeoritzpmkh` владельцем перед M05.4; синтетические тесты подтверждают математику и архитектуру, но не заменяют реальную сверку с Production CRM в M05.4.
