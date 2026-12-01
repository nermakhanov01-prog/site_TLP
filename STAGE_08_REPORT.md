# Отчёт по ТЗ №8: Automated QA & Failure Testing

**Дата:** 2026-11-30  
**Статус:** Выполнено (все 9 уровней тестирования, все 32 API-маршрута, все 17 пользовательских сценариев и все 15 сценариев имитации отказов реализованы и пройдены; `typecheck`, `lint`, `npm run build:isolated` и `npm run qa` пройдены с `0` ошибок и `0` пропущенных тестов; рабочая БД `data/turan.db` не затронута).

---

## 1. Изоляция и защита рабочей среды

- Все тесты и `npm run build:isolated` выполняются исключительно в изолированных временных каталогах `os.tmpdir()` (`DATABASE_PATH`, `INVOICE_STORAGE_DIR`, `BACKUP_DIR`) и локальном HTTP-контуре (`127.0.0.1` / `localhost`).
- Внешние интеграции (OpenAI, Bitrix24, Telegram) в integration/failure/E2E-тестах маршрутизируются на локальный TCP loopback mock-сервер (`startMockExternalServer` в `tests/helpers/fixtures.ts`, `startE2eMockServer` в `tests/e2e/helpers/e2e-mock.ts`, перехватчик `tests/e2e/helpers/e2e-fetch-router.mjs`), а любые непредусмотренные внешние запросы блокируются.
- Контрольная проверка целостности рабочей БД до и после полного прогона `npm run qa`:
  - `data/turan.db`: `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693` (без изменений)
  - `data/turan.db-wal`: `70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9` (без изменений)
- Техническая доработка тестовой обвязки:
  - `tests/setup-isolation.ts`: добавлена инициализация `globalThis.AsyncLocalStorage` до импорта `next/cache` и поддержка `runWithNextRevalidateStore` в `tests/helpers/fixtures.ts`, позволяющая тестировать route handlers с `revalidateTag`/`revalidatePath` (`/api/products`, `/api/products/[id]`) без Next.js HTTP-рантайма;
  - `tests/invoices/helpers.ts`: строгая типизация `sampleDraft(overrides?: Partial<InvoiceDraftInput>): InvoiceDraftInput`.

---

## 2. Реализованные уровни тестирования (9/9)

| Уровень | Команда запуска | Файлы тестов | Пройдено |
|---|---|---|---|
| **Unit tests** | `npm run test:unit` | `tests/unit/domain-core.test.ts`, `tests/invoices/money.test.ts`, `tests/invoices/words-validators.test.ts`, `tests/ai/core.test.ts` | **61 / 61** (11 suites) |
| **Integration tests** | `npm run test:integration` | `tests/integration/subsystems.test.ts`, `tests/orders/orders.test.ts`, `tests/integrations/outbox.test.ts`, `tests/ai/reliability.test.ts`, `tests/errors/unified-error-handling.test.ts`, `tests/observability/system-health.test.ts`, `tests/lifecycle/tech-debt-and-migrations.test.ts` | **71 / 71** (36 suites) |
| **API contract tests** | `npm run test:api` | `tests/api/all-routes-contract.test.ts` | **10 / 10** (5 suites, все 32 API-маршрута) |
| **Security tests** | `npm run test:security` | `tests/security/security-hardening.test.ts`, `tests/security/payment-idempotency-and-hardening.test.ts`, `tests/security/admin-sessions.test.ts`, `tests/security/rate-limit-and-proxy.test.ts` | **27 / 27** (13 suites) |
| **Database integrity & concurrency tests** | `npm run test:db` | `tests/db/integrity-and-concurrency.test.ts`, `tests/financial/integrity.test.ts`, `tests/invoices/lifecycle.test.ts`, `tests/invoices/concurrency.test.ts`, `tests/isolation.test.ts` | **51 / 51** (20 suites) |
| **Failure injection tests** | `npm run test:failure` | `tests/failure/failure-injection.test.ts` | **3 / 3** (1 suite, 13 сценариев отказов) |
| **Backup & restore tests** | `npm run test:backup` | `tests/backup/backup-restore.test.ts` | **1 / 1** (1 suite) |
| **End-to-End tests (Playwright)** | `npm run test:e2e` | `tests/e2e/platform.spec.ts` (`playwright.config.ts`, `tests/e2e/helpers/*`) | **8 / 8** (19 E2E-сценариев) |

- **Итого Node test runner (`npm test`):** `224 / 224` тестов в `87` suites, `0` failed, `0` skipped, `0` cancelled.
- **Итого Playwright (`npm run test:e2e`):** `8 / 8` тестов (реальный Chromium + production `next start`), `0` failed, `0` skipped.
- **Суммарно:** **232 / 232** автоматизированных теста пройдены без единого пропуска.

---

## 3. Покрытие API (все 32 роута: 22 исходных + 10 новых)

В `tests/api/all-routes-contract.test.ts` выполняется автоматическая инвентаризация всех файлов `src/app/api/**/route.ts` с проверкой `routeFiles.length === 32`:

- **Публичные и бизнес-роуты (6):** `/api/lead`, `/api/leads`, `/api/leads/[id]`, `/api/orders`, `/api/orders/[id]`, `/api/chat`.
- **Каталог и клиенты (4):** `/api/products`, `/api/products/[id]`, `/api/clients`, `/api/clients/[id]`.
- **Админ-сессии и аутентификация (2):** `/api/admin/login`, `/api/admin/sessions/revoke-all`.
- **PDF и настройки компании (2):** `/api/documents/pdf`, `/api/settings/company`.
- **Модуль счетов (11):** `/api/invoices`, `/api/invoices/from-order`, `/api/invoices/counts`, `/api/invoices/[id]`, `/api/invoices/[id]/issue`, `/api/invoices/[id]/cancel`, `/api/invoices/[id]/duplicate`, `/api/invoices/[id]/payments`, `/api/invoices/[id]/adjustments`, `/api/invoices/[id]/pdf`, `/api/invoices/[id]/pdf/repair`.
- **Outbox-интеграции и наблюдаемость (7):** `/api/admin/integrations`, `/api/admin/integrations/[id]`, `/api/admin/integrations/[id]/retry`, `/api/admin/integrations/process`, `/api/admin/system/health`, `/api/health/live`, `/api/health/ready`.

Для каждого применимого endpoint проверены:
- успешный сценарий (`200`/`201`) с проверкой реального состояния SQLite, журналов событий (`invoice_events`, `integration_outbox_attempts`), cache revalidation tags и заголовков ответа (`X-Request-Id`, `Content-Type`, `Content-Disposition`);
- некорректные входные данные (`400`, `413`, `422`, `invalid_fields`, невалидный UTF-8 / JSON);
- отсутствие авторизации (`401`) и недостаточные права / CSRF (`403` при несовпадении `Origin`, `channel_disabled`);
- конфликты (`409` — оптимистичная блокировка `ifUpdatedAt`, `price_changed`, `has_invoices`, `OUTBOX_ALREADY_DELIVERED`, несовпадение `Idempotency-Key`);
- rate limiting (`429` + `Retry-After`);
- ошибки базы данных (`500`/`503`, `module_not_migrated`, повреждённые/удалённые таблицы);
- ошибки внешних сервисов (OpenAI, Bitrix24, Telegram);
- идемпотентные повторы запросов (`replayed: true`, отсутствие дублей в БД);
- конкурентное выполнение (`Promise.all` на заказах, оплатах, корректировках, выставлении счетов, захвате outbox-задач).

---

## 4. Пользовательские E2E-сценарии (Playwright, `tests/e2e/platform.spec.ts`)

1. **Витрина → корзина → оформление заказа** (`/ru/shop` → добавление в корзину → оформление WhatsApp → проверка заказа, позиций и клиента в SQLite).
2. **Форма заявки → локальная БД → Bitrix24** (`/ru/contacts` → сохранение в `leads` → доставка воркером в mock Bitrix24 → статус `delivered`).
3. **Квиз → заявка** (`/ru/quiz` → прохождение всех 5 шагов → проверка `source = "quiz"` и `answers_json` в БД + Bitrix24).
4. **AI-консультация** (виджет чата → запрос в OpenAI mock → отображение ответа).
5. **AI-консультация с PDF и DOCX** (загрузка валидных `loan-e2e.pdf` и `statement-e2e.docx` → проверка реального извлечённого текста обоих файлов в payload к OpenAI).
6. **Ошибка анализа вложения** (загрузка битого `.pdf` → корректная обработка и сообщение об ошибке чтения документа без падения чата).
7. **Вход в административную панель** (`/admin` → создание сессии в `admin_sessions`).
8. **Выход и отзыв сессии** (выход с одного устройства + «Выйти на всех устройствах» с подтверждением диалога → проверка `revoked_at` по всем сессиям и 401 на третьей вкладке браузера).
9. **Управление каталогом** (создание, редактирование, удаление товара в админке → мгновенное отражение на `/ru/shop`).
10. **Управление клиентами** (soft-delete в «Клиенты» → `deleted_at` в БД → автоматическая реанимация при новом обращении по тому же телефону).
11. **Создание счёта из заказа** (кнопка «Выставить счёт» в карточке заказа → черновик в БД + открытие редактора).
12. **Выставление счёта** («Выставить счёт» → подтверждение → присвоение номера `TLP-...`, фиксация в БД и генерация PDF).
13. **Регистрация платежа** (модалка `PaymentDialog` → частичная оплата `20 000 ₸` → статус «Частично оплачен», баланс «20 000,00 ₸ / 25 000,00 ₸» и запись в `invoice_payments`).
14. **Повторная отправка платежа** (повтор `POST /api/invoices/[id]/payments` с тем же `Idempotency-Key` в авторизованной сессии браузера → `200 replayed: true`, без дублирования платежа в БД).
15. **Корректировка платежа** (`POST /api/invoices/[id]/adjustments` `refund` → обновление `paid_minor`, статуса в БД и сумм в UI после перезагрузки).
16. **Генерация и скачивание PDF** (скачивание счёта в браузере → проверка сигнатуры `%PDF-` и извлечённого текста через `unpdf` на номер счёта и покупателя).
17. **Русская и казахская локализации** (`/ru/shop`, `/kk/shop`, `/kk` → проверка `<html lang>`, заголовков, кнопок и интерфейса на обоих языках).

Дополнительно в интеграционных/unit-тестах (`tests/integration/subsystems.test.ts`, `tests/unit/domain-core.test.ts`) проверены все **6 PDF-шаблонов** (`order`, `orders_summary`, `quote`, `price_list`, `lead_brief`, `invoice`) на `ru` и `kk` с верификацией извлечённого текста через `unpdf`.

---

## 5. Имитация отказов (15/15 сценариев)

| № | Сценарий отказа | Где воспроизведено | Проверенный результат |
|---|---|---|---|
| 1 | Недоступность OpenAI | `tests/failure/failure-injection.test.ts` | Деградация в fallback-режим с честным статусом, без потери сообщения |
| 2 | Недоступность Bitrix24 | `tests/failure/failure-injection.test.ts` | Запись сохраняется в `leads`, задача в `integration_outbox` переводится в `retry_scheduled` / `ECONNREFUSED` |
| 3 | Недоступность Telegram | `tests/failure/failure-injection.test.ts` | Изолированная обработка ошибки без потери заказа/заявки, учёт в `integration_outbox_attempts` |
| 4 | Ошибка SQLite | `tests/failure/failure-injection.test.ts`, `tests/api/all-routes-contract.test.ts` | Контролируемые ответы `500`/`503` без раскрытия внутренних путей и стека |
| 5 | Таймаут | `tests/failure/failure-injection.test.ts` | Срабатывание `AbortSignal` в OpenAI (`provider_timeout`), Bitrix (`delivery_unknown`/`retryable`), Telegram (`telegram_timeout`) |
| 6 | HTTP 429 | `tests/failure/failure-injection.test.ts`, `tests/api/all-routes-contract.test.ts` | Учёт заголовка `Retry-After` при планировании `next_attempt_at` и возврат `Retry-After` клиенту |
| 7 | HTTP 503 | `tests/failure/failure-injection.test.ts` | Перевод задачи в retry (`bitrix_http_503`) и fallback AI (`provider_unavailable`) |
| 8 | Некорректный JSON | `tests/failure/failure-injection.test.ts`, `tests/api/all-routes-contract.test.ts` | Bitrix → безопасный `delivery_unknown` (защита от дубля лида); API → `400 invalid_json` |
| 9 | Потеря ответа после сохранения данных | `tests/failure/failure-injection.test.ts`, `tests/e2e/platform.spec.ts` | Идемпотентный replay для лидов, заказов и платежей (`replayed: true`, ровно 1 запись в БД) |
| 10 | Перезапуск worker | `tests/failure/failure-injection.test.ts` | Захваченная упавшим воркером задача с протухшим `locked_until` автоматически восстанавливается и доставляется новым воркером |
| 11 | Конкурентное создание платежа | `tests/db/integrity-and-concurrency.test.ts` | Исключение переплаты сверх `total_minor` и дублей при параллельных вызовах |
| 12 | Недоступность PDF-хранилища | `tests/failure/failure-injection.test.ts` | Счёт остаётся выставленным, `pdf_status` фиксируется честно, `/api/invoices/[id]/pdf/repair` восстанавливает файл |
| 13 | Повреждённый PDF | `tests/failure/failure-injection.test.ts`, `tests/integration/subsystems.test.ts`, `tests/e2e/platform.spec.ts` | Чат возвращает ошибку документа (`corrupt`); при повреждении сохранённого PDF счёта обнаруживается mismatch SHA-256 и выполняется `repair` |
| 14 | Истечение административной сессии | `tests/e2e/platform.spec.ts`, `tests/security/admin-sessions.test.ts` | При протухшей сессии UI возвращает администратора на форму входа, API возвращает `401` |
| 15 | Отключение сети браузера | `tests/e2e/platform.spec.ts` | Форма отображает ошибку сети, сохраняет все введённые поля (`Имя`, `Телефон`, `Сообщение`) и успешно отправляет заявку после восстановления сети |

---

## 6. Автоматизация и CI

### Команды в `package.json`
- **Проверка типов:** `npm run typecheck` (`tsc --noEmit`) — `0` ошибок.
- **Lint:** `npm run lint` (`next lint`) — `0` ошибок и предупреждений.
- **Unit:** `npm run test:unit` — `61/61`.
- **Integration:** `npm run test:integration` — `71/71`.
- **API contracts:** `npm run test:api` — `10/10`.
- **Security:** `npm run test:security` — `27/27`.
- **DB integrity & concurrency:** `npm run test:db` — `51/51`.
- **Failure injection:** `npm run test:failure` — `3/3`.
- **Backup & restore:** `npm run test:backup` — `1/1`.
- **E2E (Playwright):** `npm run test:e2e` — `8/8`.
- **Production build (изолированный):** `npm run build:isolated` (`scripts/build-isolated.mjs`) — чистая сборка Next.js с временной `DATABASE_PATH` в `os.tmpdir()`.
- **Полный QA-прогон:** `npm run qa` (`typecheck && lint && test && build:isolated && test:e2e`) — **выполнен целиком с кодом выхода `0`**.

### CI-конфигурация (`.github/workflows/ci.yml`)
- Запускается на `push` (`main`, `master`) и `pull_request` с правами `contents: read`.
- Выполняет: `npm ci` → `typecheck` → `lint` → все 7 уровней тестов → `build:isolated` → установка Chromium → `test:e2e`.
- Автоматический deployment **отсутствует** (только проверки качества и сборки).
