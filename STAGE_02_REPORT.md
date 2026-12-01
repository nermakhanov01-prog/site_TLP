# Отчёт о выполнении ТЗ №2: Reliable Integrations & Transactional Outbox (`STAGE_02_REPORT.md`)

**Дата выполнения:** 30 ноября 2026 г.  
**Устранённые замечания аудита:** `AUD-001` (ненадёжная синхронная интеграция с Bitrix24 и фиктивный успех при отсутствии вебхука) и интеграционная часть `AUD-013` (риск потери/дублирования внешних доставок и привязка уведомлений Telegram к жизненному циклу создания заказа/заявки).

---

## 1. Архитектура очереди (`integration_outbox` и транзакционная атомарность)

1. **Таблицы SQLite (`scripts/lib/integrations-schema.mjs`, миграция `integrations_outbox_v1`)**:
   - `integration_outbox` со всеми 16 требуемыми полями:
     - `id` (`TEXT PRIMARY KEY`, CSPRNG `outbox<uuid>`);
     - `event_type` (`lead.created` | `order.created`);
     - `destination` (`bitrix24` | `telegram`);
     - `entity_id` (`TEXT NOT NULL` — ссылка на локальную запись `leads.id` или `orders.id`);
     - `status` (`pending` | `processing` | `delivered` | `retry_scheduled` | `failed` | `configuration_required` | `delivery_unknown`);
     - `idempotency_key` (`TEXT NOT NULL UNIQUE`, формат `<event_type>:<entity_id>:<destination>`);
     - `attempt_count` (`INTEGER NOT NULL DEFAULT 0`);
     - `next_attempt_at` (`TEXT`);
     - `last_attempt_at` (`TEXT`);
     - `last_error_code` (`TEXT`);
     - `last_error_message` (`TEXT` — очищенное от секретов и телефонов описание);
     - `external_id` (`TEXT` — внешний ID лида Bitrix24 или `message_id` Telegram);
     - `locked_until` (`TEXT` — lease-блокировка активного воркера);
     - `created_at` (`TEXT NOT NULL`);
     - `updated_at` (`TEXT NOT NULL`);
     - `delivered_at` (`TEXT`).
   - `integration_outbox_attempts` — журнал каждой попытки доставки (`attempt_number`, `started_at`, `finished_at`, `duration_ms`, `outcome`, `http_status`, `error_code`, `error_message`, `external_id`, `trigger_source`).
   - Таблица `leads` расширена колонкой `external_id` и поддержкой всех статусов доставки без потери существующих записей.

2. **Атомарная запись в одной транзакции**:
   - `submitLead()` (`src/lib/leads.ts`) сохраняет заявку (`delivery = 'pending'`), карточку клиента и две задачи в `integration_outbox` (`bitrix24` и `telegram`) внутри одной транзакции `withImmediateTransaction` (`BEGIN IMMEDIATE`).
   - `createOrder()` (`src/lib/orders.ts`) сохраняет заказ, позиции заказа, клиента и задачу `order.created -> telegram` внутри одной транзакции `withImmediateTransaction`. При откате транзакции не остаётся ни сущности, ни сиротских задач в очереди.

3. **Минимизация персональных данных**:
   - В `integration_outbox` и `integration_outbox_attempts` персональные данные клиентов (ФИО, телефон, текст обращения, ответы квиза) **не хранятся** — сохраняется только `entity_id`, а данные дочитываются из `leads` / `orders` непосредственно в момент отправки (`resolveEntityDeliveryData`).
   - Санитайзер `sanitizeIntegrationError()` (`src/lib/integrations/sanitize.ts`) вырезает из любых текстов ошибок секретные сегменты URL Bitrix24 (`/rest/<id>/<secret>`), токены Telegram (`bot<id>:<token>`), query-параметры и номера телефонов.

---

## 2. Статусы доставки

Реализованы и синхронизированы все 7 статусов (`src/lib/integrations/types.ts`, `src/lib/integrations/outbox.ts`, `src/components/IntegrationsTab.tsx`, `src/components/AdminPanel.tsx`):

- `pending` — ожидает первой отправки (отображается нейтральным статусом «В очереди», **никогда** не показывается как успешная доставка);
- `processing` — захвачена воркером с активным `locked_until`;
- `delivered` — подтверждена внешним сервисом (заполнены `delivered_at` и `external_id`);
- `retry_scheduled` — ожидает повторной попытки в `next_attempt_at`;
- `failed` — невосстановимая ошибка (4xx валидации или исчерпание `maxAttempts`);
- `configuration_required` — отсутствуют или невалидны учётные данные интеграции (`BITRIX24_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, HTTP 401/403 вебхука);
- `delivery_unknown` — неопределённый результат запроса после отправки, требующий сверки без слепого пересоздания сущности.

---

## 3. Устойчивый фоновый Worker (`src/lib/integrations/worker.ts`, `src/instrumentation.ts`)

- **Запуск на уровне сервера (без зависимости от in-request `setTimeout`)**: воркер поднимается в Node.js runtime через `src/instrumentation.ts` с периодическим опросом SQLite (`OUTBOX_POLL_INTERVAL_MS`, по умолчанию `2500` мс) и неблокирующим `nudgeOutboxWorker()` после коммита транзакции.
- **Атомарный захват и защита от гонок**: `claimDueOutboxTasks()` захватывает задачи в `BEGIN IMMEDIATE` с проверкой `status IN ('pending', 'retry_scheduled')` и установкой `locked_until`. Два параллельных воркера не могут захватить одну задачу.
- **Ограничение параллелизма**: семафор `maxConcurrency` (`OUTBOX_CONCURRENCY`, по умолчанию `3`).
- **Таймауты**: индивидуальный `AbortController` на каждую попытку (`attemptTimeoutMs`, по умолчанию `10000` мс), сцепленный с сигналом остановки воркера.
- **Exponential backoff + Jitter + Retry-After**: `computeRetryDelayMs()` рассчитывает экспоненциальную задержку `baseDelay * 2^(attempt - 1)` с мультипликативным джиттером `±20%` (`[0.8x, 1.2x]`) и соблюдает минимальный порог `Retry-After` (из HTTP-заголовка `Retry-After` или JSON `parameters.retry_after`).
- **Лимит автоматических попыток**: `maxAttempts` (`OUTBOX_MAX_ATTEMPTS`, по умолчанию `5`), после чего задача переводится в `failed`.
- **Восстановление зависших задач**: `recoverStaleOutboxTasks()` находит задачи в `processing` с истёкшим `locked_until <= now`, фиксирует запись `trigger_source = 'recovery'` в истории попыток и передаёт задачу на безопасное восстановление (для Bitrix24 — со сверкой перед отправкой).
- **Graceful shutdown**: обработчики `SIGTERM` / `SIGINT` и метод `worker.shutdown({ timeoutMs })` прекращают захват новых задач, дожидаются завершения и сохранения результатов активных запросов, а при превышении grace-таймаута прерывают сокеты через `AbortController`.

---

## 4. Интеграция с Bitrix24 (`src/lib/bitrix.ts`) — исследование дедупликации и остаточный риск

### Что изменилось в `sendLeadToBitrix`:
1. Удалён фиктивный успешный ответ `{ ok: true, mode: "fallback" }` и логирование ПДн в консоль при пустом `BITRIX24_WEBHOOK_URL` — возвращается честный статус `configuration_required`.
2. Сохраняется внешний идентификатор созданного лида (`result` -> `external_id` в `integration_outbox`, `integration_outbox_attempts` и `leads.external_id`).
3. В `crm.lead.add` передаются стандартные поля внешней привязки Bitrix24:
   - `ORIGINATOR_ID = "turan_law_site"`
   - `ORIGIN_ID = lead.id`

### Анализ возможностей дедупликации Bitrix24 и процедура сверки:
- Метод `crm.lead.add` в Bitrix24 REST API **не поддерживает** заголовок `Idempotency-Key` и не выполняет атомарный server-side upsert по внешнему ключу.
- Дедупликация по номеру телефона (`crm.duplicate.findbycomm`) неприменима для юридических заявок: повторное обращение существующего клиента склеилось бы со старым закрытым лидом.
- Вместо этого реализована функция `reconcileBitrixLead(leadId)` через `crm.lead.list.json` с точным фильтром `filter: { "=ORIGINATOR_ID": "turan_law_site", "=ORIGIN_ID": leadId }`:
  - При таймауте, обрыве соединения во время запроса, `502`/`504`, некорректном ответе `200`, а также после восстановления зависшего лока (`stale_lock_recovered`) или перед повторной отправкой выполняется сверка `reconcileBitrixLead`.
  - Если лид найден в Bitrix24 — задача сразу помечается `delivered` с восстановленным `external_id` **без повторного вызова `crm.lead.add`**.
  - Если Bitrix24 подтвердил `result: []` (`not_found`) — дубликата нет, безопасно планируется или выполняется `crm.lead.add`.
- **Остаточный риск и обработка `delivery_unknown`**:
  - Если входящий вебхук в Bitrix24 настроен с ограниченными правами только на запись (`crm.lead.add` без права чтения `crm.lead.list` — HTTP `401`/`403` `insufficient_scope`), либо прокси-URL нестандартный, либо Bitrix24 остаётся недоступным сразу после таймаута, автоматическая сверка не может достоверно подтвердить отсутствие созданного лида.
  - В этом случае воркер **не выполняет слепое повторное создание**, а переводит задачу в статус `delivery_unknown` (`next_attempt_at = NULL`).
  - **Процедура сверки в админ-панели**: администратор может нажать «Сверить с Bitrix24» (когда связь или права `crm.lead.list` восстановлены), «Подтвердить доставку» (указав внешний ID после проверки в Bitrix24 по `ORIGIN_ID`) или выполнить двухшаговый подтверждённый «Принудительно создать», если убедился в отсутствии лида в CRM.

---

## 5. Интеграция с Telegram (`src/lib/telegram.ts`)

- Уведомления о новых заявках (`lead.created -> telegram`) и заказах (`order.created -> telegram`) вынесены в отдельные независимые задачи `integration_outbox`.
- Синхронная отправка уведомлений удалена из `POST /api/orders`, `submitLead` и AI-инструмента `create_service_order` — сбой Telegram никогда не приводит к ошибке ответа клиенту или повторному созданию заказа.
- `truncateTelegramText()` безопасно ограничивает длину сообщений до `<= 4096` UTF-16 символов с аккуратным переносом по строке и пометкой о сокращении.
- Обрабатываются таймауты, сетевые сбои, HTTP `429` (`parameters.retry_after` и `Retry-After`), `5xx` и отсутствие токена/чата (`configuration_required`).

---

## 6. Административная панель и защищённые API

- Добавлены защищённые маршруты:
  - `GET /api/admin/integrations` — сводка очереди, статус конфигурации каналов и список задач с фильтрацией;
  - `GET /api/admin/integrations/[id]` — карточка задачи и полная история попыток (`integration_outbox_attempts`);
  - `POST /api/admin/integrations/[id]/retry` — действия `retry`, `reconcile`, `mark_delivered`, `force_retry` с защитой от дублирования (`409 OUTBOX_ALREADY_DELIVERED` / `OUTBOX_ALREADY_PROCESSING`);
  - `POST /api/admin/integrations/process` — ручной запуск проверки и отправки готовых задач.
- Все маршруты защищены серверной авторизацией `isAdminAuthenticated()`, rate-limiting `enforceRateLimit()`, CSRF-проверкой `rejectCrossOrigin()` (для `POST`) и пишут структурные аудит-логи `[admin:integrations:audit]` / `[admin:integrations:unauthorized]`.
- Добавлена вкладка **«Интеграции»** (`src/components/IntegrationsTab.tsx` в `src/components/AdminPanel.tsx`), отображающая статус настройки Bitrix24/Telegram, счётчики ожидающих, доставленных, ошибочных, зависших и неопределённых задач, время следующей попытки, безопасное описание ошибки, раскрываемую историю попыток и кнопки управления.

---

## 7. Пользовательский интерфейс и AI-ассистент

- `POST /api/lead` возвращает `{ ok: true, id, status: "accepted", deliveryStatus: "pending" }` сразу после локальной транзакции в SQLite.
- Тексты подтверждения на сайте (`LeadForm`, `QuizForm`, `i18n.ts`) и в AI-инструменте `create_consultation_lead` (`src/core/ai/tools/lead.tool.ts`) сообщают клиенту, что **заявка принята**, и явно запрещают утверждать, что лид уже доставлен во внешнюю CRM до фактического подтверждения (`crmDelivered === true`).

---

## 8. Команды миграции для рабочей базы данных

Рабочая база `./data/turan.db` в ходе разработки и тестирования **не изменялась** (контрольные суммы SHA-256 идентичны базовой точке `STAGE_00`). Для применения схемы очереди при деплое предусмотрены команды:

```bash
npm run db:integrations:status    # Read-only проверка статуса миграции
npm run db:integrations:migrate   # Backup + применение integrations_outbox_v1 + integrity_check
npm run db:integrations:rollback  # Откат миграции с предварительным backup
```

---

## 9. Результаты проверок

- `npx tsc --noEmit --incremental false` — **0 ошибок**.
- `npm run lint` — **0 предупреждений и ошибок**.
- `npm test` (с глобальной изоляцией `tests/setup-isolation.ts` и новым набором `tests/integrations/outbox.test.ts`) — **129 / 129 тестов пройдено** (`fail 0`).
- Проверка `scripts/migrate-integrations.mjs` (`--status`, `--apply`, `--rollback --apply`) на изолированной копии `data/turan.db` в `/tmp` — **успешно (`integrity_check: ok`)**.
- `DATABASE_PATH="$TMP_DIR/turan.db" npm run build` — **успешная production-сборка (30/30 страниц)**.
- Неизменность рабочей БД подтверждена:
  - `data/turan.db`: `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`
  - `data/turan.db-wal`: `70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9`
