# M05.4.2 — Financial Reconciliation Report (11 направлений)

**Дата:** `17.12.2026`  
**Статус:** **`BLOCKED_AT_PREFLIGHT`** *(0 запросов к Production CRM `yeslzrrcwgcqfxhgbrqk` выполнено из-за отсутствия выделенного read-only подключения с минимальными правами чтения — см. `M05_4_PREFLIGHT_REPORT.md`)*.

---

## Матрица сверки по 11 обязательным направлениям

| № | Направление сверки | Источник CRM (`yeslzrrcwgcqfxhgbrqk`) | Статус сверки | Примечание |
|---|---|---|---|---|
| 1 | Договоры (контрактная стоимость, статусы, аннулирования) | `public.deals` + `units/floors/sections/buildings` | **UNVERIFIED** | Ожидает обезличенных агрегатов по Варианту A |
| 2 | ПКО и фактические денежные поступления (без `cash_transfers` и бартера) | `public.payments` + `public.cash_transfers` | **UNVERIFIED** | Ожидает обезличенных агрегатов по Варианту A |
| 3 | Дебиторская и просроченная задолженность | `public.deal_payment_schedules` | **UNVERIFIED** | Ожидает обезличенных агрегатов по Варианту A |
| 4 | Графики платежей (план vs оплачено vs остаток) | `public.deal_payment_schedules` | **UNVERIFIED** | Ожидает обезличенных агрегатов по Варианту A |
| 5 | Бартерные сделки (`barter_amount_minor`, строго вне Cash) | `public.deals` | **UNVERIFIED** | Ожидает обезличенных агрегатов по Варианту A |
| 6 | Реализация бартерных ТМЦ (факт продажи и дисконт) | Schema discovery (`%barter%`) | **UNVERIFIED** | В локальных миграциях таблица отсутствует (`MISSING`) |
| 7 | Переселение, компенсации и оплачиваемые площади | Schema discovery (`%resettle%`, `%compens%`) + `public.units` | **UNVERIFIED** | Требуется подтверждение таблицы и полей площадей |
| 8 | Раздельные финансовые контуры А/Б и В/Г | `public.projects` + `public.buildings` + `deals/payments` | **UNVERIFIED** | Не смешивать средства блоков А/Б и В/Г |
| 9 | Исторические валютные курсы (USD ↔ TJS на дату операции) | `public.payments` + Schema discovery (`%fx%`, `%rate%`) | **UNVERIFIED** | Подстановка текущего курса запрещена |
| 10 | Маркетинговая атрибуция (платные vs органические/неатрибутированные) | `public.deals.sales_source` + `deal_source_history` | **UNVERIFIED** | Органика не относится к платной рекламе без доказательств |
| 11 | CAC, ROAS (Contract / Cash / Recognized) и ROI | Агрегаты CRM + Meta `ads_read` | **UNVERIFIED** | `ROI` остаётся строго `N/A` без подтверждённой себестоимости |
