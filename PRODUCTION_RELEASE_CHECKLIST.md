# Чеклист готовности к production-релизу (PRODUCTION_RELEASE_CHECKLIST)

**Назначение:** Обязательный порядок действий перед вводом платформы **Turan Law Partners** в промышленную эксплуатацию.  
**Текущий статус платформы:** **`NOT READY`** — деплой разрешается **только** после закрытия обязательных блокёров (раздел 1) и выполнения всех шагов подготовки окружения и миграций (разделы 2–6).

---

## 1. Обязательные доработки кода (Блокеры до релиза)

- [ ] **[`NEW-003` / P0]** Обновить `collectSystemHealthSnapshot()` в `src/lib/observability/health.ts` так, чтобы `ready === false` (HTTP `503`), если `missingCoreMigrations.length > 0` или `workerStatus === "unhealthy"`.
- [ ] **[`NEW-004` / P1]** Убрать побочный вызов `evaluateAlerts: true` из публичного `GET /api/health/ready` (перенести проверку алертов только на периодический tick воркера / `GET /api/admin/system/health`), либо защитить эндпоинт rate-лимитом без side-effects.
- [ ] **[`NEW-001` / P1 / `AUD-013`]** Реализовать в `src/components/invoices/api.ts` и `InvoiceDetails.tsx`:
  - отображение таблицы корректировок (`invoice.adjustments`: тип `refund`/`storno`, дата, сумма, причина, администратор);
  - форму оформления возврата/сторнирования (`POST /api/invoices/[id]/adjustments`) с передачей `Idempotency-Key`, `ifUpdatedAt` и явным предупреждением, что операция регистрирует учётное событие.
- [ ] **[`NEW-002` / P1 / `AUD-011`]** Исправить `onRetryPdf` / баннер ошибки PDF в `src/components/invoices/InvoiceDetails.tsx`: при наличии повреждённого файла (`integrityError === "requires_repair"` или `pdfPath !== null`) вызывать `POST /api/invoices/[id]/pdf/repair` с запросом причины (`reason`), а не повторно `/issue`.
- [ ] **[`NEW-005` / P1]** Усилить `validateEnvironment()` в `src/lib/observability/env.ts`: требовать минимальную длину `ADMIN_PASSWORD` (`>= 12–16` символов в `NODE_ENV=production`) и выдавать явное предупреждение, если не настроены ни `TRUST_CLOUDFLARE=1`, ни `TRUST_PROXY_HEADERS=1`. Убрать dev-пароль из `src/lib/admin-auth.ts` (или согласовать текст `env.ts`).
- [ ] **[`NEW-008` / P2]** Перевести оставшиеся 7 вызовов `console.*` в `src/lib/admin-auth.ts`, `src/lib/rate-limit.ts`, `src/lib/http.ts` на единый `logger`.

---

## 2. Конфигурация production-окружения (`.env`)

Заполнить `.env` / переменные среды целевого сервера (ориентир — `.env.example`):

- [ ] `NODE_ENV=production`
- [ ] `ADMIN_PASSWORD`: заменить текущий 9-символьный пароль на стойкий случайный пароль длиной **>= 16 символов**.
- [ ] `ADMIN_SESSION_SECRET`: криптографически стойкий секрет длиной **>= 48–64 символа**.
- [ ] `ADMIN_SESSION_TTL_HOURS=168` (или короче, например `24`–`72` ч, согласно политике безопасности).
- [ ] **Обязательная прокси-конфигурация (критично для `AUD-002`):**
  - За Nginx/Caddy: `TRUST_PROXY_HEADERS=1` и точный список доверенных прокси в `TRUSTED_PROXY_IPS` (например, `127.0.0.1,::1`).
  - За Cloudflare: `TRUST_CLOUDFLARE=1` и CIDR-список узлов прокси в `TRUSTED_PROXY_IPS`.
  - *Запрещено* запускать публичный сайт за reverse proxy без `TRUST_*`, иначе весь трафик сливается в единый бакет `"unverified"` (риск массовых 429 и блокировки админ-логина).
- [ ] `CSP_MODE=enforce` — задать **до выполнения `npm run build`**, чтобы заголовок `Content-Security-Policy` был зашит в `.next/routes-manifest.json` в режиме принудительного исполнения.
- [ ] `DATABASE_PATH` и `INVOICE_STORAGE_DIR` — явные абсолютные пути на постоянном томе с правами `0700` только для сервисного пользователя.
- [ ] Интеграции и контакты:
  - `BITRIX24_WEBHOOK_URL` (`https://.../rest/<id>/<token>/` с правами `crm.lead.add` и желательно `crm.lead.list` для сверки дублей)
  - `TELEGRAM_BOT_TOKEN` и `TELEGRAM_CHAT_ID`
  - `NEXT_PUBLIC_TELEGRAM_USERNAME` (задать **до `next build`**, т.к. `NEXT_PUBLIC_*` встраивается в клиентский бандл!)
  - `OPENAI_API_KEY`, `OPENAI_MODEL`, бюджеты `AI_HOURLY_LLM_LIMIT` / `AI_DAILY_LLM_LIMIT`
  - `ALERT_WEBHOOK_URL` (независимый от Telegram канал алертов: Slack/PagerDuty/мониторинг)

---

## 3. База данных, резервная копия и миграции

Выполнять **при остановленном приложении** на рабочей БД (предварительно подтвердив действия с владельцем):

- [ ] **Шаг 1 — Снять первичную резервную копию до любых миграций:**
  ```bash
  npm run db:backup
  npm run db:backup:verify
  ```
- [ ] **Шаг 2 — Проверить dry-run статус (strict read-only):**
  ```bash
  npm run db:status
  npm run db:security:status
  npm run db:invoices:status
  npm run db:integrations:status
  ```
- [ ] **Шаг 3 — Применить все недостающие миграции в правильном порядке** (при `NODE_ENV=production` с явными флагами подтверждения):
  ```bash
  SECURITY_MIGRATION_CONFIRM_PRODUCTION=yes npm run db:security:migrate
  INVOICE_MIGRATION_CONFIRM_PRODUCTION=yes npm run db:invoices:migrate
  INTEGRATIONS_MIGRATION_CONFIRM_PRODUCTION=yes npm run db:integrations:migrate
  ```
- [ ] **Шаг 4 — Повторно сверить миграции и целостность:**
  - Убедиться по `npm run db:status`, что применены **все 6 идентификаторов** (`legacy_json_v1`, `invoices_v1`, `auth_sessions_v1`, `invoices_v2`, `invoices_v3`, `integrations_outbox_v1`).
  - Выполнить контрольный бэкап и тест восстановления: `npm run db:backup && npm run db:backup:verify`.
- [ ] **Шаг 5 — Архивация устаревших JSON:**
  - Переместить `data/{products,clients,orders,leads}.json` в архив вне каталога приложения (чтобы исключить случайный повторный запуск импорта).
- [ ] **Шаг 6 — Заполнение бизнес-реквизитов и юридическая вычитка:**
  - Войти в `/admin` → «Счета» → «Реквизиты компании» и заполнить реальные реквизиты (БИН, ИИК, БИК, КБе, банк, адрес, НДС).
  - Получить подтверждение вычитки казахскоязычного шаблона счетов (`src/lib/invoices/words.ts` + `src/core/pdf/dictionary.ts`) носителем языка (`AUD-026`).

---

## 4. Сборка, QA и инфраструктура развёртывания

- [ ] Установить целевую инфраструктуру одного узла (single-instance Node.js за TLS reverse proxy Nginx/Caddy, т.к. SQLite + локальные PDF-файлы не рассчитаны на multi-replica без общей БД/S3).
- [ ] Настроить принудительный HTTPS и HSTS (`Strict-Transport-Security`) на уровне reverse proxy.
- [ ] Выполнить чистую production-сборку с целевыми `CSP_MODE=enforce` и `NEXT_PUBLIC_TELEGRAM_USERNAME`:
  ```bash
  CSP_MODE=enforce npm run build:isolated
  ```
- [ ] Прогнать полный локальный QA-контур после финальных правок:
  ```bash
  npm run qa
  ```
- [ ] Проверить `npm audit --omit=dev` и политику обновления `next` / `postcss` (`NEW-007`).
- [ ] Настроить расписание (`cron` / `systemd timer`):
  - ежедневный (или чаще) `npm run db:backup && npm run db:backup:verify`;
  - шифрованную выгрузку каталога `BACKUP_DIR` (включая `turan-*.db`, `invoice-docs/`, `*.json`) на **внешнее/offsite хранилище** (S3 / удалённый сервер) и периодическую проверку восстановления на отдельном стенде.
- [ ] Проверить graceful shutdown при перезапуске (`systemctl restart` / `SIGTERM`): убедиться в логах `graceful_shutdown.complete` и статусе `200` от `/api/health/ready` после старта.

---

## 5. Обязательный Post-Deploy Smoke Test (включая живые внешние API)

*Все предыдущие тесты (`npm test`, `test:e2e`) проверяли внешние сервисы через локальные моки. Перед открытием трафика пользователям обязательно выполнить вживую:*

- [ ] `GET /api/health/live` → `200 { status: "live" }`.
- [ ] `GET /api/health/ready` → `200 { status: "ready" }`.
- [ ] Авторизация в `/admin` (авторизованный доступ в `GET /api/admin/system/health` → все критические индикаторы `healthy`, `missingCoreMigrations: []`, `outboxWorker.running: true`), проверка `GET /api/admin/integrations`.
- [ ] Проверка определения реального IP клиента за прокси: 2 запроса с разными `User-Agent` с одного клиента попадают в один IP-бакет, а с разных IP — в разные бакеты (не `"unverified"`).
- [ ] Отправка тестовой заявки с `/ru/contacts` → проверка реальной карточки лида в **Bitrix24** (статус в outbox `delivered`) и реального уведомления в **Telegram**. Пометка тестового лида и удаление/закрытие в Bitrix24 и CRM.
- [ ] Отправка реального сообщения и PDF в **AI-консультанте** (`/ru`) → подтверждение живого ответа **OpenAI API** (`mode: "llm"`, `isFallback: false`).
- [ ] Просмотр/выставление тестового черновика счёта или проверка генерации PDF КП, проверка заголовков ответа (`Content-Security-Policy` без `Report-Only`, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`).
- [ ] Ручной запуск `npm run db:backup && npm run db:backup:verify` на сервере → статус `ok: true` в панели «Состояние системы».
