# M04.4C-P4 — Финальный отчёт по юридической выверке и готовности к размещению на Cloudflare Pages

**Дата:** `15.12.2026`  
**Ветка:** `feat/ai-marketing` (Marketing Sandbox, изолирована от `main` и Production)  
**Контрольные SHA до P4:**
- Backend: `2074ef680d81b1d32d257f9f97e2ab831ab92c0e`
- Frontend: `800fb70de778c3a746f0ef347a926092298e2101`

---

## 1. Выполненные юридические и языковые доработки (P4)

Единый источник истины `D:\tozon-crm-marketing\client\src\features\legal\privacyPolicyContent.js` обновлён и 100% синхронизирован со статическим пакетом `tozon-legal` и документами `TOZON_PRIVACY_POLICY_FINAL_RU.md` / `TOZON_PRIVACY_POLICY_FINAL_TG.md`:

1. **Полная смысловая эквивалентность всех 16 разделов RU и TG** — структура, перечень категорий ПДн, сроки, права субъекта и ограничения совпадают по каждому разделу.
2. **Точная таджикская формулировка об отдельном согласии на маркетинговые рассылки (раздел 6 TG):**
   > «Ирсоли дархост маънои розигӣ ба гирифтани паёмҳои таблиғотии номаҳдудро надорад. Ирсоли минбаъдаи паёмҳои таблиғотӣ танҳо бо розигии алоҳидаи шахс иҷозат дода мешавад ва бо аввалин талаби ӯ қатъ мегардад.»
3. **Сохранён обязательный термин:** `пардохти қисм ба қисм` (запрещённые варианты `пардохти қисмӣ` / `пардохти қисм-қисм` отсутствуют, подтверждено автотестами).
4. **Заменены русизмы в таджикских текстах (`privacyPolicyContent.js`, `tozon-legal/index.html`, `tozon-legal/data-deletion/index.html`):**
   - `офиси фурӯш` / `суроғаи воқеии офис` → `дафтари фурӯш` / `дафтари корӣ`;
   - `идентификаторҳои техникӣ` → `нишонаҳои техникии муайянкунанда`;
   - `журналҳои техникӣ` → `сабтҳои техникӣ`;
   - `маскировкаи маълумоти шахсӣ` → `пинҳонсозии маълумоти шахсӣ`;
   - `менеҷери ваколатдор` → `мутахассиси ваколатдори шуъбаи фурӯш`;
   - `факти коркард` → `воқеияти коркард`.
5. **Фактическая точность провайдеров и регионов хранения (разделы 10 и 11):**
   - **Vercel исключён** из перечня провайдеров, обрабатывающих персональные данные; указаны исключительно фактические поставщики инфраструктуры обработки: **Meta Platforms, Inc.** (приём рекламных форм Meta Lead Ads), **Supabase** (облачная БД PostgreSQL в регионе **`eu-central-1` / Франкфурт, ЕС**), **Render** (облачный хостинг серверных компонентов).
   - В разделе 11 указано правовое основание трансграничной передачи (добровольное согласие субъекта при отправке формы и необходимость исполнения его запроса на консультацию).
6. **Точная формулировка статуса канала Meta Lead Ads:**
   - В разделах 1, 3, 5 и 8 канал Meta Lead Ads описан как внедряемый / планируемый официальный канал приёма заявок (без утверждения о том, что живой Production-приём уже запущен).
7. **Внутренний регламент хранения и удаления данных:**
   - Подготовлен `TOZON_PERSONAL_DATA_RETENTION_SOP.md` — ручной административный порядок исполнения запросов субъектов в срок до 30 календарных дней и ежемесячного контроля 12-месячного срока хранения неконвертированных лидов до реализации автоматизации (`MKT-TD-05`).
8. **Реквизиты оператора:** сохранены подтверждённые реквизиты ООО «ТОЗОН» / ҶДММ «ТОЗОН» (ИНН/РМА `630019325`, РЯМ `6310011648`, РМИ `U0160320195428`, дата регистрации `23.01.2019`, телефон `+992 92 770 16 13`, юр. адрес и адрес офиса продаж). Вымышленный email отсутствует; дата вступления в силу — «Устанавливается с даты официальной публикации» / «Аз санаи нашри расмӣ муайян карда мешавад».

---

## 2. Готовность изолированного пакета `tozon-legal` для Cloudflare Pages

- Каталог: `D:\tozon-crm-marketing\client\tozon-legal`
- Маршруты: `/`, `/privacy-policy`, `/data-deletion` (RU + TG).
- Удалён устаревший `vercel.json` (Vercel Hobby запрещает коммерческое использование).
- Добавлен нативный файл `tozon-legal/_headers` для Cloudflare Pages с политикой безопасности:
  - `Content-Security-Policy: default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: SAMEORIGIN`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: camera=(), microphone=(), geolocation=(), interest-cohort=()`
- Подготовлено пошаговое руководство по Direct Upload без предоставления доступа к GitHub-репозиториям CRM: `M04_4C_P4_CLOUDFLARE_DEPLOYMENT_GUIDE.md`.
- **Публичный деплой НЕ выполнялся** — ожидает утверждения текстов и явного разрешения владельца.

---

## 3. Результаты проверок и регрессии

| Проверка | Результат |
|---|---|
| Frontend Marketing & Legal tests (`vitest --environment jsdom`) | **5/5 файлов, 13/13 тестов PASS** |
| Frontend Production Build (`npm.cmd run build`) | **PASS** (2.58s) |
| Backend Marketing + Sandbox DB Guard (`vitest --fileParallelism=false`) | **24/24 файлов, 147/147 тестов PASS** |
| `m03_4_sandboxDbGuard.test.js` | **4/4 PASS** |
| Изоляция (Production CRM, `main`, БД `yeslzrrcwgcqfxhgbrqk`, Instagram Direct, `POPUTKI.ONLINE`, Meta `leadgen` подписка) | **НЕ ЗАТРОНУТЫ** |

---

## 4. Итоговые статусы M04.4C-P4

- `LEGAL_TEXTS_FINALIZED`
- `RU_TG_EQUIVALENCE_VERIFIED`
- `DATA_RETENTION_SOP_READY`
- `CLOUDFLARE_DEPLOYMENT_READY`
- `SECURITY_VERIFIED`
- `MARKETING_REGRESSION_VERIFIED`
- `M04_4C_P4_READY`
- `LEGAL_OWNER_APPROVAL_PENDING`
- `PUBLIC_DEPLOYMENT_APPROVAL_PENDING`
- `LIVE_META_BLOCKED`
- `PRODUCTION_BLOCKED`
