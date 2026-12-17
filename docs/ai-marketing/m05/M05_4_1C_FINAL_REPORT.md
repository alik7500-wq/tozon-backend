# M05.4.1C — Live Production Preflight & Backup Verification Final Report (`COMPLETED`)

**Дата закрытия:** `17.12.2026` (Asia/Dushanbe) · **Ветка:** `feat/ai-marketing`  
**Целевой проект:** Production CRM `yeslzrrcwgcqfxhgbrqk` (PostgreSQL `17.6`)  
**Миграция `092`:** **НЕ ПРИМЕНЯЛАСЬ (`PRODUCTION DEPLOY: BLOCKED`)**

---

## 1. Подтверждённые результаты Production Preflight (`7/7 PASS`)

- `PG_VERSION`: **PASS** (`PostgreSQL 17.6`)
- `SOURCE_TABLES_PRESENT`: **PASS** (`8/8` — `projects`, `buildings`, `sections`, `floors`, `units`, `deals`, `deal_payment_schedules`, `payments`)
- `VIEW_COLUMN_AND_TYPE_COMPATIBILITY`: **PASS** (`46/46`)
- `NO_SCHEMA_OR_ROLE_CONFLICT`: **PASS** (`marketing_readonly` и `tozon_marketing_readonly` отсутствуют)
- `SOURCE_TABLES_RLS_AND_PUBLIC_ACL`: **PASS** (`8/8`, 0 прав `PUBLIC`)
- `PUBLIC_SECURITY_DEFINER_FUNCTIONS`: **PASS** (`count = 0`)
- `CORE_INDEXES_AUDIT`: **PASS** (`35` индексов)

---

## 2. Production Baseline Snapshot (`2026-12-17 12:42:40.405356 UTC`)

- **Контрольные отсечки:** `max_deal_id = 127`, `max_payment_id = 852`, `max_schedule_id = 3524`.
- **Единицы измерения:** `100 minor units = 1.00` базовой валюты (для `projects.currency = USD` — центы; фактическая валюта каждой сделки/ПКО дополнительно верифицируется в M05.4.2).

| Контур | `project_id` | Активные договоры | Договорная стоимость (`minor`) | Бартер (сделки / `minor`) | Действующие ПКО | Фактические поступления (`minor`) | ДЗ (`minor`) | Просрочка (`minor`) | Арифметическая разница (`minor`) |
|---|---|---|---|---|---|---|---|---|---|
| `CONTOUR_AB` | `3` | `98` | `340 234 765` | `3` / `3 782 400` | `219` | `62 556 497` | `251 116 658` | `11 214 523` | `22 779 210` |
| `CONTOUR_VG` | `4` | `3` | `10 088 800` | `0` / `0` | `0` | `0` | `9 547 674` | `457 613` | `541 126` |
| **Итого** | `3, 4` | `101` | `350 323 565` | `3` / `3 782 400` | `219` | `62 556 497` | `260 664 332` | `11 672 136` | **`23 320 336`** |

### Зафиксированные пункты для разбора в M05.4.2 *(НЕ считаются доказанными бухгалтерскими ошибками)*
1. Необъяснённая арифметическая разница `23 320 336 minor` (`22 779 210` в А/Б + `541 126` в В/Г) между договорной стоимостью, денежными поступлениями, бартером и задолженностью.
2. Отсутствие ПКО и денежных поступлений (`0`) в контуре `CONTOUR_VG` (`project_id = 4`) при наличии `3` активных договоров и ДЗ `9 547 674 minor`.
3. Проверка влияния компенсаций, переселения, начальных остатков и исторических платежей (в т.ч. `paid_amount_minor` по графику vs `payments`).
4. Исключение двойного учёта бартера (`barter_amount_minor` vs `paid_amount_minor` / `payments`).
5. Проверка исключения других ЖК из контуров А/Б и В/Г и подтверждение фактической валюты каждого договора/ПКО.

---

## 3. Production Backup & Официальный статус Supabase

- **Backup (`yeslzrrcwgcqfxhgbrqk`):** тариф **Supabase Pro**, ежедневные физические бэкапы включены, последняя успешная копия **`2026-12-17 00:42:23 UTC`**, кнопка `Restore` доступна (`BACKUP AVAILABILITY: PASS`). Фактическое восстановление не проверялось (`RESTORE: UNVERIFIED`). Поскольку миграция `092` строго аддитивна и не изменяет `public.*`, дневного физического бэкапа достаточно для отката схемы; при желании свести RPO к 0 с учётом операций после `00:42:23 UTC` перед M05.4.1D рекомендуется дополнительный логический снимок в `D:\TOZON_BACKUPS\PRODUCTION_CRM\`.
- **Официальный статус Supabase (`status.supabase.com/api/v2/summary.json`, `17.12.2026`):** обнаружен **1 активный инцидент**: `Delayed project operations in EU regions` (`status = monitoring`, `impact = major`). Согласно §4, **применение миграции `092` (M05.4.1D) рекомендуется отложить до статуса `resolved` (`ACTIVE_INCIDENTS = 0`)**.

---

## 4. Окончательные статусы M05.4.1C (11 статусов)

- **PRODUCTION PREFLIGHT:** **`PASS`** (`7/7 PASS` на `yeslzrrcwgcqfxhgbrqk`, PG `17.6`)
- **PRODUCTION SCHEMA COMPATIBILITY:** **`PASS`** (`8/8` таблиц, `46/46` столбцов, `35` индексов)
- **BASELINE CAPTURE:** **`PASS`** (`2026-12-17 12:42:40.405356 UTC`, отсечки `127 / 852 / 3524`, раздельно `CONTOUR_AB` и `CONTOUR_VG`)
- **BACKUP AVAILABILITY:** **`PASS`** (`Supabase Pro`, ежедневные физические копии, последняя `2026-12-17 00:42:23 UTC`, `Restore` доступна)
- **BACKUP READINESS:** **`PARTIAL`** *(физический бэкап подтверждён, но фактическое восстановление `UNVERIFIED`, а со времени `00:42:23 UTC` прошли операционные операции; опционально рекомендуется локальный логический дамп перед M05.4.1D)*
- **SUPABASE SERVICE STATUS:** **`DEGRADED`** *(активный инцидент `Delayed project operations in EU regions`, `status=monitoring`, `impact=major`)*
- **MIGRATION 092 READY:** **`PASS`** *(технически проверена и совместима 46/46; запуск отложен до закрытия EU-инцидента Supabase и отдельного разрешения владельца)*
- **ROLLBACK READY:** **`PASS`** (`092_marketing_readonly_analytics_layer.down.sql`, SHA256 зафиксирован)
- **M05.4.1C:** **`COMPLETED`**
- **M05.4.1D:** **`BLOCKED`** *(отложено до `resolved` по EU-инциденту Supabase и отдельного разрешения владельца)*
- **PRODUCTION DEPLOY:** **`BLOCKED`**
