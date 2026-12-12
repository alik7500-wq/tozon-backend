# M04.2A — Контракт нормализации рекламных заявок и Form Mapping

- **Реализация:** [leadNormalizer.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/leadNormalizer.service.js), [formMapping.service.js](file:///D:/tozon-crm-marketing/server/src/modules/marketing/leadAds/formMapping.service.js)

## 1. Конфигурация форм (`FormMappingRegistry`, §8)

- Поддерживает версионируемый mapping для каждой формы (`formId`, `projectId`, `mappingVersion`, `fields: [{ metaFieldName, crmFieldName, dataType, required, normalizationRule }]`).
- Встроенные RU/TG алиасы (`full_name`, `фио`, `ному_насаб`, `first_name`/`имя`/`ном`, `last_name`/`фамилия`/`насаб`, `phone_number`/`телефон`/`рақами_телефон`, `email`/`почтаи_электронӣ`, `preferred_language`/`забон`, `interested_project`/`жк`/`маҷмааи_истиқоматӣ`, `rooms`/`количество_комнат`/`шумораи_ҳуҷра`, `down_payment`/`пешпардохт`, `payment_term`/`муҳлат`).
- Неизвестные вопросы формы сохраняются в ограниченном `extraAnswers` (до 15 полей, до 200 символов) — изменение формы никогда не приводит к потере заявки.

## 2. Правила нормализации телефонов и защита PII (§7, §15)

- Таджикистан 9 цифр (`92 700-11-22`) → `+992927001122` (`VALID_TJ_LOCAL`).
- `992XXXXXXXXX` / `+992XXXXXXXXX` → `+992XXXXXXXXX`.
- Явный международный (`+7...`, `00998...`) → `+7...`, `+998...` (`VALID_INTERNATIONAL`).
- **Неоднозначный иностранный номер без `+`** (например, `9161234567`) → **`+992` НИКОГДА не добавляется** (`phoneStatus: 'AMBIGUOUS_FOREIGN'`, `status: 'NEEDS_REVIEW'`).
- **Запрет профилирования:** пол, национальность и чувствительные характеристики по имени клиента не определяются.
- При отсутствии обязательного телефона или имени возвращается `status: 'NEEDS_REVIEW'` (клиент с некорректными контактами не создаётся).
- В технические логи и `mkt_lead_touchpoints.masked_contact_preview` попадает только маскированный вид (`Ф*** С*** · +992 *** ** 22`).
