# Отчёт по ТЗ №6: Observability & System Health (AUD-012, AUD-023, AUD-030)

## Выполненные изменения

### 1. Централизованное структурированное JSON-логирование и маскирование
- `src/lib/observability/redact.ts`:
  - Реализованы `redactSensitiveString`, `sanitizeLogValue`, `sanitizeLogMeta` для глубокого маскирования секретов и персональных данных: пароли, Bearer/Basic токены, ключи OpenAI (`sk-...`), токены Telegram Bot API, webhook URL Bitrix24, cookie-сессии, номера телефонов, e-mail, БИН/ИИН, IBAN, бинарные буферы и содержимое документов.
- `src/lib/observability/logger.ts`:
  - Реализован единый структурированный JSON-логгер (`logger.info`, `logger.warn`, `logger.error`, `logger.debug`) с обязательными/применимыми полями: `timestamp`, `level`, `requestId`, `correlationId`, `module`, `operation`, `duration`, `status`, `errorCode`, `errorMessage`, `entityId`, `meta`.
  - Подключён во всех ключевых подсистемах: API wrapper (`src/lib/api/handler.ts`), авторизация (`src/app/api/admin/login/route.ts`), Outbox Worker (`src/lib/integrations/worker.ts`), OpenAI provider (`src/core/ai/providers/openai.provider.ts`), PDF Engine (`src/core/pdf/engine.ts`), генерация/проверка PDF счетов (`src/lib/invoices/issue.ts`), оповещения (`src/lib/observability/alerts.ts`), graceful shutdown (`src/lib/observability/shutdown.ts`), стартовая проверка конфигурации (`src/instrumentation.ts`).

### 2. Единый `requestId` и сквозная корреляция (`correlationId`)
- `src/lib/observability/context.ts`:
  - Реализован контекст трассировки на `AsyncLocalStorage` (`deriveRequestTrace`, `runWithRequestContext`, `getRequestContext`, `createTraceId`).
- `src/lib/api/handler.ts`:
  - Каждый API-запрос выполняется внутри `runWithRequestContext`, получает серверный `requestId` и наследует валидный `X-Correlation-Id` (или использует `requestId`).
  - Заголовки `X-Request-Id` и `X-Correlation-Id` возвращаются на всех успешных и ошибочных ответах; в теле ошибок неизменно присутствует `requestId`.
- Проброс заголовков корреляции в исходящие запросы интеграций: `src/lib/bitrix.ts`, `src/lib/telegram.ts`, `src/core/ai/providers/openai.provider.ts`.
- `src/lib/api/client.ts`:
  - Добавлен `createClientCorrelationId()` и чтение `correlationId` из заголовков ответа в `ParsedApiError`; все пользовательские и административные формы отображают `requestId` через `formatErrorWithRequestId` для передачи в техподдержку.

### 3. Health Checks (`/api/health/live`, `/api/health/ready`, `/api/admin/system/health`)
- `src/app/api/health/live/route.ts`:
  - Лёгкий публичный liveness-probe: возвращает `{ status: "ok", timestamp }` (`200`) или `{ status: "shutting_down", timestamp }` (`503`) при остановке процесса; не раскрывает конфигурацию и не обращается к БД.
- `src/app/api/health/ready/route.ts`:
  - Строго **read-only** readiness-probe (не создаёт таблицы и рабочие записи в БД): проверяет SQLite (`readonly: true`, `SELECT 1`, матрица миграций), файловое хранилище PDF (`fs.accessSync` R/W), фоновый Outbox Worker и обязательную конфигурацию окружения.
  - Публичным клиентам возвращает только `{ status: "ready" | "not_ready", timestamp, requestId }` без раскрытия конфигурации (даже при `?details=1`).
  - Детальная диагностика (`?details=1`) выдаётся исключительно авторизованным администраторам.
- `src/app/api/admin/system/health/route.ts`:
  - Административный endpoint (`requireAdmin: true`, `rateLimit`, `no-store`) для вкладки «Состояние системы».

### 4. Мониторинг интеграций и пассивная телеметрия
- `src/lib/observability/metrics.ts` и `src/lib/observability/health.ts`:
  - Для Bitrix24 и Telegram (из `integration_outbox` и `integration_outbox_attempts` в read-only режиме): отслеживаются последний успешный запрос, последняя ошибка и её код, количество неудачных попыток, последнее и среднее время ответа, количество ожидающих (`waiting`), зависших (`stuck`) и неопределённых (`delivery_unknown`) задач.
  - Для OpenAI: только пассивная телеметрия реальных запросов пользователей — обновление мониторинга **никогда не отправляет платные AI-запросы**.
  - Для PDF Engine, API и авторизации: скользящее окно ошибок API (4xx/5xx, доля 5xx, последние `requestId`), генерации/ошибки/нарушения целостности PDF, попытки входа.
  - Чёткое разделение статусов: `not_configured` (не настроено), `no_data` (настроено, но недавних запросов не было — **не** показывается как «работает»), `healthy`, `degraded`, `unhealthy`.

### 5. Административная панель — раздел «Состояние системы»
- `src/components/SystemHealthTab.tsx` и `src/components/AdminPanel.tsx`:
  - Добавлена вкладка **«Состояние системы»**, отображающая фактические показатели по всем 10 компонентам:
    1. SQLite (доступность, размер, миграции, хранилище PDF)
    2. Bitrix24
    3. Telegram
    4. OpenAI (пассивно)
    5. PDF Engine (включая ошибки целостности SHA-256 и счета в статусе `pdf_status = 'failed'`)
    6. Outbox Worker
    7. Ошибки API (со сводкой последних ошибок и `requestId`)
    8. Очередь задач
    9. Последняя резервная копия (дата, размер, PDF-документы, согласованность БД ↔ файлы)
    10. Результат последней проверки восстановления (дата, `integrity_check`, `foreign_key_check`, проверка SHA-256 PDF)
  - Плюс блок активных оповещений и матрица валидации переменных окружения (без значений секретов).
  - При отсутствии данных отображается честный статус **«Нет данных»**, а не фиктивный зелёный индикатор.

### 6. Система оповещений с дедупликацией и отказоустойчивыми каналами
- `src/lib/observability/alerts.ts`:
  - Реализованы оповещения по всем 7 категориям: `outbox_backlog`, `api_error_spike`, `db_unavailable`, `pdf_generation_failure`, `backup_failure`, `worker_stopped`, `auth_suspicious_activity`.
  - Встроена дедупликация и ограничение частоты (`ALERT_COOLDOWN_MS`, по умолчанию 15 мин) с подсчётом `occurrences` и `suppressedCount`.
  - Многоканальная доставка: структурированный JSON-лог (`module: "alerts"`) + лента активных оповещений в админ-панели + независимый `ALERT_WEBHOOK_URL` + опциональный Telegram.
  - При оповещениях, связанных с недоступностью самого Telegram (`isTelegramRelated: true` или `telegramDegraded`), канал Telegram автоматически пропускается, чтобы оповещения гарантированно доходили через JSON-логи, админ-панель и независимый webhook.

### 7. Стартовая валидация конфигурации и `.env.example`
- `src/lib/observability/env.ts` и `src/instrumentation.ts`:
  - Стартовая валидация `validateEnvironment()` различает обязательные параметры безопасности в production (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`, проверка на шаблонные значения и минимальную длину) и опциональные интеграции (`BITRIX24_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN` + `TELEGRAM_CHAT_ID`, `OPENAI_API_KEY`, `ALERT_WEBHOOK_URL`, `CSP_MODE`).
  - Неполная или некорректная конфигурация интеграции помечается как `misconfigured` / `not_configured` и никогда не объявляется готовой к работе; значения секретов не попадают в отчёт и логи.
- `.env.example`:
  - Обновлён с явным разделением на обязательные и опциональные переменные, документированием `INVOICE_STORAGE_DIR`, `CSP_MODE`, `SHUTDOWN_TIMEOUT_MS`, `LOG_LEVEL`, `ALERT_WEBHOOK_URL`, `ALERT_COOLDOWN_MS`, `OUTBOX_WORKER_DISABLED` без реальных секретов.

### 8. Инфраструктура: Graceful Shutdown, Резервное копирование БД + PDF, Проверка восстановления, Безопасный CSP
- `src/lib/observability/shutdown.ts`, `src/instrumentation.ts`, `src/lib/integrations/worker.ts`:
  - Единый обработчик `SIGTERM` / `SIGINT` (`executeGracefulShutdown`):
    1. Переводит `/api/health/live` и `/api/health/ready` в `503 shutting_down`.
    2. Останавливает захват новых задач в `OutboxWorker` и дожидается завершения активных доставок (в пределах `SHUTDOWN_TIMEOUT_MS`), возвращая нестартовавшие задачи в очередь.
    3. Дожидается завершения отслеживаемых активных операций (`trackActiveOperation`, включая генерацию PDF).
    4. Безопасно закрывает соединения SQLite (`closeDb()`).
- `scripts/backup-sqlite.mjs` и `scripts/verify-backup-restore.mjs` (npm-скрипт `db:backup:verify` в `package.json`):
  - `backup-sqlite.mjs`: онлайн-бэкап SQLite + `integrity_check` + `foreign_key_check` + зеркалирование PDF-хранилища с пофайловой проверкой SHA-256 + проверка согласованности БД ↔ файлы по всем счетам с `pdf_status = 'ready'` + атомарная запись манифеста `backup-status.json` (включая запись ошибки при сбое).
  - `verify-backup-restore.mjs`: восстанавливает последний бэкап БД и зеркало PDF во временный изолированный каталог в `/tmp`, проверяет `integrity_check`, `foreign_key_check`, счётчики таблиц и SHA-256 всех PDF-файлов, записывает результат в `restore-verify-status.json` и очищает `/tmp`.
- `src/lib/observability/csp.ts` и `next.config.ts`:
  - Подготовлена Content-Security-Policy, совместимая с Next.js 15 (`default-src 'self'`, `script-src`, `style-src`, `img-src`, `font-src`, `connect-src`, `frame-src`, `worker-src`, `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`, `frame-ancestors 'self'`).
  - По умолчанию работает в безопасном режиме `CSP_MODE=report-only` (`Content-Security-Policy-Report-Only` + сохранённый `Content-Security-Policy: frame-ancestors 'self'`), с возможностью перевода в `CSP_MODE=enforce` после проверки.

---

## Проверка и верификация

| Проверка | Результат |
|---|---|
| `npx tsc --noEmit --incremental false` | **0 ошибок** |
| `npm run lint` | **✔ No ESLint warnings or errors** |
| `npm test` (включая новый набор `tests/observability/system-health.test.ts` — логирование/редакция, `/live`, `/ready`, `/admin/system/health`, честные статусы, алерты/дедупликация, валидация env, graceful shutdown, end-to-end backup + DB↔PDF consistency + restore verification + tamper detection, CSP) | **178 / 178 тестов пройдено (62 suites, 0 failed)** |
| Изолированный `npm run build` (с временной БД и каталогами в `/tmp`) | **Успешно (exit code 0)** |
| Целостность рабочей БД `data/turan.db` | **Не изменена** (`SHA-256: e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`) |
| Целостность `data/turan.db-wal` | **Не изменена** (`SHA-256: 70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9`) |
