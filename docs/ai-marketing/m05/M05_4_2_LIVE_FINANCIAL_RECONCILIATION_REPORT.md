# M05.4.2 — Live Financial Reconciliation Report (Production Read-Only)

**Дата и время сверки (UTC):** `2026-12-18 11:37:31.856Z`  
**Источник данных:** исключительно `yeslzrrcwgcqfxhgbrqk` через **Session Pooler (`aws-0-eu-central-1.pooler.supabase.com:5432`)**, роль **`tozon_marketing_readonly`**, транзакция `BEGIN TRANSACTION READ ONLY`, `statement_timeout = 5s`, **только 6 разрешённых представлений `marketing_readonly.v_*`** (0 обращений к `public.*`, 0 ПДн, 0 fallback на `postgres`/`service_role`).

---

## 1. Фактические финансовые показатели (строго раздельно по контурам А/Б и В/Г)

Все денежные значения в CRM хранятся в **integer minor units** (`100 minor = 1.00 USD`, базовая валюта обоих проектов — `USD`).

| Показатель | Контур А/Б (`project_id = 3`, ЖК TOZON PLAZA) | Контур В/Г (`project_id = 4`, ЖК ТОЗОН ПЛАЗА - 2) | Источник (`marketing_readonly`) | Статус |
|---|---|---|---|---|
| **Корпуса / Квартиры / Площадь** | БЛОК-А (72 кв., `4 991.37 м²`), БЛОК-Б (98 кв., `6 153.37 м²`) — всего `170` кв., `11 144.74 м²` | БЛОК-В (86 кв., `4 889.60 м²`), БЛОК-Г (74 кв., `3 830.15 м²`) — всего `160` кв., `8 719.75 м²` | `v_projects_and_contours` | **VERIFIED** |
| **1. Действующие договоры (шт. / USD)** | `98` дог. (`81` рассрочка, `6` полная SIGNED, `6` бронь RESERVED, `5` PARTIAL_BARTER) / **`$3 402 347.65`** (`340 234 765 minor`) | `3` дог. (`3` рассрочка SIGNED) / **`$100 888.00`** (`10 088 800 minor`) | `v_commercial_deals_summary` | **VERIFIED** |
| — Базовая цена / Скидки (активные) | `$3 420 798.45` / `$10 585.60` (расхождение `base-discount-final = $7 865.20`) | `$104 972.00` / `$4 084.00` (`base-discount = final` точно) | `v_commercial_deals_summary` | **VERIFIED** |
| — Первоначальный взнос по договорам (`down_payment`) | **`$497 384.47`** (`49 738 447 minor`) | **`$5 411.26`** (`541 126 minor`) | `v_commercial_deals_summary` | **VERIFIED** |
| — Аннулированные договоры (исключены из активных) | `13` дог. / `$554 112.00` (бартер `$119 999.00`, возвраты/удержания `$0.00`) | `2` дог. / `$79 558.50` | `v_commercial_deals_summary` | **VERIFIED** |
| **2. Фактические денежные поступления (`Cash Collected`)** | **`$626 641.39`** (`62 664 139 minor`, `227` ПКО: `CASH` `$612 587.34` + `OTHER` `$14 054.05`) | **`$0.00`** (`0 minor`; `1` ПКО на `$1 623.38` имеет статус `VOIDED`) | `v_cash_collected_summary` | **VERIFIED** |
| — Аннулированные ПКО (`VOIDED`, исключены) | `$12 216.31` (`1 221 631 minor`) | `$1 623.38` (`162 338 minor`) | `v_cash_collected_summary` | **VERIFIED** |
| — Внутренние перемещения касс (`excluded`) | `$0.00` (привязанных к сделкам) | `$0.00` | `v_cash_collected_summary` | **VERIFIED** |
| **3. График: План / Оплачено в графике / ДЗ** | План `$2 677 446.05` / Оплачено `$393 555.27` / **ДЗ `$2 510 628.37`** *(вкл. `$28 630.00` со статусом `CANCELLED`)* | План `$95 476.74` / Оплачено `$0.00` / **ДЗ `$95 476.74`** | `v_receivables_and_schedules` | **VERIFIED (with DQ note)** |
| **4. Просроченная задолженность (`Overdue`)** | **`$113 095.02`** *(вкл. `$8 351.00` со статусом `CANCELLED`; чистая без CANCELLED = `$104 744.02`)* | **`$4 576.13`** (`457 613 minor`) | `v_receivables_and_schedules` | **VERIFIED (with DQ note)** |
| **5. Бартер (договорной зачёт / реализация)** | `3` сделки с бартером (`5` `PARTIAL_BARTER`), зачёт **`$37 824.00`** (`3 782 400 minor`); реализация и фин. результат: **`DATA_GAP`** | `$0.00` (`0` сделок) | `v_barter_and_compensation_status` | **PARTIAL / DATA_GAP** |
| **6. Переселение, компенсации и оплач. площадь** | **`DATA_GAP`** (`UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED`) | **`DATA_GAP`** (`UNVERIFIED_RESETTLEMENT_SCHEMA_CHECK_REQUIRED`) | `v_barter_and_compensation_status` | **DATA_GAP** |
| **7. Раздельный учёт контуров А/Б и В/Г** | Изолирован (`project_id = 3`, БЛОК-А/Б, `0` посторонних ЖК) | Изолирован (`project_id = 4`, БЛОК-В/Г, `0` посторонних ЖК) | Все 6 представлений | **PASS** |
| **8. Исторические курсы `USD/TJS`** | Фактический диапазон в ПКО: **`9.240000 – 9.640000`** (`CASH`: `9.24–9.64`, `OTHER`: `9.25`) | Фактический курс в ПКО: **`9.240000`** | `v_cash_collected_summary` | **VERIFIED (range)** |
| **9. Атрибуция источников продаж (активные)** | `DIRECT`: `61` дог. (`$2 000 401.05`, `ORGANIC_OR_DIRECT`); `MARKETER`: `32` дог. (`$1 181 402.60`, `UNATTRIBUTED`); `UNSPECIFIED`: `5` дог. (`$220 544.00`, `UNATTRIBUTED`); **`PAID_META`: `0`** | `MARKETER`: `3` дог. (`$100 888.00`, `UNATTRIBUTED`); **`PAID_META`: `0`** | `v_fx_and_attribution_summary` | **DATA_GAP (paid sub-source)** |
| **10. CAC и ROAS (Contract / Cash / Recognized)** | **`N/A (DATA_GAP)`** — `0` сделок с подтверждённой атрибуцией `PAID_META` (органические `DIRECT` и неразделённые `MARKETER` не относятся к Meta Ads без доказательств) | **`N/A (DATA_GAP)`** — `0` сделок `PAID_META` и `$0` Cash | `v_fx_and_attribution_summary` | **N/A (DATA_GAP)** |
| **11. ROI (с учётом себестоимости)** | **`N/A`** (`N/A_MISSING_VERIFIED_COST_DATA`) | **`N/A`** (`N/A_MISSING_VERIFIED_COST_DATA`) | `v_fx_and_attribution_summary` | **N/A (STRICT)** |
