# R09.9.2 — Доказательство невозможности обхода rollback-шлюза

## 1. Итог и ограничения

- **Статус:** **`ISOLATION_VERIFIED`**
- **Rollback-кандидат backend:** `rollback/r09-9-1-80b1b0bc-service-role` = `53bd062274e239f7a9495da41a79a4f54458c033`
- **Резервное копирование production:** **`SKIPPED_BY_OWNER`**
- **Ограничения соблюдены:** `production`, `main` и действующая инфраструктура не изменялись; полная регрессия и браузерная приёмка не повторялись.

---

## 2. Воспроизводимая конфигурация размещения

Файлы конфигурации:
- [docker-compose.r09-9-2-rollback-isolation.yml](file:///d:/tozon-crm/server/docs/crm-sales/docker-compose.r09-9-2-rollback-isolation.yml)
- [nginx-r09-9-2-rollback-gateway.conf](file:///d:/tozon-crm/server/docs/crm-sales/nginx-r09-9-2-rollback-gateway.conf)

Топология:
1. **`rollback_backend` (`tozon-r09-9-2-rb-backend`):** `53bd062274e239f7a9495da41a79a4f54458c033` с `SUPABASE_SERVER_ACCESS=service_role`, подключён **только** к внутренней сети `rb_internal` (`internal: true`) и сети staging БД `tozon-r09-4a-staging_default`, без секции `ports:` (не публикуется наружу).
2. **`rollback_gateway` (`tozon-r09-9-2-rb-gateway`):** `nginx:1.27-alpine` с правилами `nginx-r09-9-2-rollback-gateway.conf`, подключён к клиентской сети `rb_client_net` и внутренней `rb_internal`.
3. **`client_probe` (`tozon-r09-9-2-client-probe`):** отдельный клиентский контейнер, подключённый **только** к `rb_client_net` (без доступа к `rb_internal`).

### Команды воспроизведения
```powershell
docker compose -p tozon-r09-4a-staging -f docker-compose.r09-4a.yml up -d
docker compose -p tozon-r09-9-2-isolation -f docs/crm-sales/docker-compose.r09-9-2-rollback-isolation.yml up -d
```

---

## 3. Результаты проверки из отдельного клиентского окружения (`client_probe`)

Результаты сохранены в [r09_9_2_isolation_result.json](file:///d:/tozon-crm/server/docs/crm-sales/r09_9_2_isolation_result.json):

- **Разрешённые чтения через `nginx` (`http://rollback_gateway/api`):**
  - `POST /api/auth/login` → **`200`**
  - `GET /api/projects` → **`200`**
  - `GET /api/leads` → **`200`**
  - `GET /api/deals` → **`200`**
  - `GET /api/finance/income` → **`200`**
- **Несовместимые записи через `nginx` (`503`):**
  - `POST /api/leads` → `503` (`ROLLBACK_COMPAT_LEADS_WRITE_BLOCKED`)
  - `PATCH /api/leads/1/status` → `503` (`ROLLBACK_COMPAT_STAGE_BLOCKED`)
  - `PATCH /api/leads/1/assign` → `503` (`ROLLBACK_COMPAT_ASSIGNMENT_BLOCKED`)
  - `POST /api/tasks` → `503` (`ROLLBACK_COMPAT_TASKS_BLOCKED`)
  - `POST /api/contacts` → `503` (`ROLLBACK_COMPAT_CONTACTS_BLOCKED`)
  - `POST /api/calls/ai-analyses/1` → `503` (`ROLLBACK_COMPAT_CALL_AI_BLOCKED`)
  - `POST /api/integrations/instagram/send/1/2` → `503` (`ROLLBACK_COMPAT_READ_ONLY_INSTAGRAM`)
- **Прямой обход шлюза из `client_probe` к `rollback_backend`:**
  - `http://rollback_backend:4101/api/health` → `reachable: false` (DNS недоступен из `rb_client_net`)
  - `http://rollback_backend:4101/api/leads` → `reachable: false`
  - Прямой TCP `172.18.0.5:4101` → `reachable: false` (`ETIMEDOUT`)
- **Неизменность БД до и после попыток записи:**
  - `DB_BEFORE`: `leads=1, tasks=0, contacts=0, lead_stage_history=0, ig_send_ops=0`
  - `DB_AFTER`: `leads=1, tasks=0, contacts=0, lead_stage_history=0, ig_send_ops=0` (`0` изменённых строк).

---

## 4. Ограничение доступа на Render (включая `*.onrender.com`)

Локальный bind на `127.0.0.1` **не является** доказательством изоляции для отдельного облачного сервиса Render Web Service, так как любой Render **Web Service** по умолчанию получает публичный адрес `*.onrender.com`, маршрутизируемый из интернета в `$PORT`.

Для исключения прямого обхода `nginx` на Render требуется один из двух способов:
1. **Раздельные сервисы — Render Private Service (`type: pserv`, рекомендуемый способ):**
   - Развернуть rollback-backend (`53bd0622`) как **Render Private Service** (не Web Service). У Private Service **отсутствует публичный адрес `*.onrender.com`**; он доступен только по внутренней сети Render (`<service-name>:4101`) из сервиса-шлюза `nginx` (Web Service) в том же workspace/region.
   - Прежний публичный Web Service для `53bd0622` (и его `*.onrender.com` URL) должен быть удалён или приостановлен, чтобы внешний трафик не мог обойти `nginx`.
2. **Единый контейнер (Web Service с `nginx` + `node` внутри одного сервиса):**
   - `nginx` слушает публичный `0.0.0.0:$PORT` (принимая весь трафик `*.onrender.com` и кастомного домена), а `node src/server.js` запускается внутри того же контейнера строго на `127.0.0.1:4101`. Только в одноконтейнерной схеме `127.0.0.1:4101` физически недоступен через `*.onrender.com`.
