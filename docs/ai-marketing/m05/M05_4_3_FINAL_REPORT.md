# M05.4.3 — Financial Data Quality Remediation Final Report

- **Итоговый статус этапа:** `M05.4.3 SANDBOX_READY / PRODUCTION_BLOCKED`
- **Production App Deploy:** `BLOCKED`
- **Среда:** Marketing Sandbox (`D:\tozon-crm-marketing\server`, ветка `feat/ai-marketing`)
- **Production CRM (`yeslzrrcwgcqfxhgbrqk`):** НЕ ИЗМЕНЯЛСЯ.

---

## 1. Выполненные задачи (R01 — R07)

- **R01 — Миграция 093 (Sandbox Verified):** подготовлены и проверены в PGlite `093_marketing_readonly_dq_remediation.sql`, `.verify.sql` (4/4 `PASS`) и `.down.sql` (безопасный откат к `092`). Устранены `DQ-01` (исключение `CANCELLED`/`VOIDED` строк графиков и `RESERVED`-сделок из `v_receivables_and_schedules`) и `DQ-07` (точный расчёт `contracted_area_m2_x100` только по законтрактованным квартирам). Привилегии `tozon_marketing_readonly` не расширены.
- **R02 — Непересекающаяся декомпозиция обязательств, графиков и ПКО:** устранено перекрытие `$43,725.00` по `SIGNED/FULL` и исключены `$28,630.00` `CANCELLED`-строк графика АБ; расхождение структуры графика сведено к `$0.13` округления на 98 контрактах (`$753,531.60` vs `$753,531.47`). `accountingCorrectnessProven` жёстко зафиксирован в `false`; выделены флаги финансовой проверки для 162 `PAID`-строк графика АБ (`+$226,737.59`) и `down_payment` ВГ (`$5,411.26` при 0 активных ПКО).
- **R03 — Архитектура 10 подисточников атрибуции:** реализован `ATTRIBUTION_SUBSOURCES` и `resolveMarketingAttributionSubsource` с полным сохранением legacy `deals.sales_source` и комиссий внешних маркетологов; исторические сделки `MARKETER` направляются в `EXTERNAL_MARKETER` и никогда не приписываются к `PAID_META` без подтверждённой связки `(campaign_id, ad_id, lead_id)`.
- **R04 — 6-компонентный регистр бартера:** реализован `evaluateBarterLedger` без двойного счёта денег и с исключением `INTERNAL_TRANSFER`.
- **R05 — 7-польная модель переселения и компенсаций:** реализован `evaluateResettlementLedger` с полным исключением компенсаций из маркетинговой выручки.
- **R06 — Строгая модель себестоимости и ROI:** реализован `evaluateVerifiedCostAndRoi`, гарантирующий `ROI = N/A` без подтверждённых финансами себестоимости и рекламного расхода.
- **R07 — Автотесты и документация:** создан `m05_4_3_dqRemediationAndMigration093.test.js` (`7/7 PASS`), подготовлены 5 отчётов M05.4.3 и обновлён Roadmap.

---

## 2. Перечень изменений, требующих отдельного разрешения владельца перед Production

1. **Применение миграции `093_marketing_readonly_dq_remediation.sql` в Production (`yeslzrrcwgcqfxhgbrqk`):** требуется отдельное разрешение владельца, предварительный Backup-check и выполнение `093.verify.sql` (`4/4 PASS`).
2. **Финансовая сверка бухгалтерией (без изменения БД со стороны AI):**
   - `162` строки графика `PAID` в `CONTOUR_AB` с `sum_paid > sum_planned` (`+$226,737.59`);
   - `down_payment = $5,411.26` по `CONTOUR_VG` при отсутствии активных ПКО (`1` `VOIDED` ПКО `$1,623.38`).
3. **Будущие CRM-таблицы (отдельные этапы после утверждения):**
   - `deals.acquisition_subsource` + сквозная связка `lead_id ↔ deal_id` (R03);
   - регистр реализации бартерных активов (R04);
   - регистр переселения и компенсаций (R05);
   - подтверждённая себестоимость строительства по контурам АБ и ВГ (R06).
