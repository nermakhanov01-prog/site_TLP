# Отчёт по ТЗ №7: Technical Debt & Database Lifecycle

**Дата:** 2026-11-30  
**Статус:** Выполнено (проверено автотестами, TypeScript, ESLint, изолированной production-сборкой и read-only прогоном `npm run db:status`; рабочая БД `data/turan.db` не изменялась).

---

## 1. Миграции и жизненный цикл БД (`AUD-014`, `AUD-029`)

### 1.1. Строгий read-only режим `scripts/migrate-sqlite.mjs --status` (`npm run db:status`)
- Создан общий утилитарный модуль `scripts/lib/migration-utils.mjs` (`scripts/lib/migration-utils.d.mts`) с функцией `openDatabaseReadOnlySafe(dbPath)`:
  - при отсутствии непустого `-wal` открывает SQLite через URI `?immutable=1` (`{ readonly: true, fileMustExist: true }`) без каких-либо записей в файловую систему;
  - при наличии `-wal` копирует `.db` и `-wal` во временный изолированный каталог `os.tmpdir()` и читает состояние оттуда, полностью исключая создание побочного `-shm` в рабочем каталоге `data/` и обеспечивая работу даже на read-only файловой системе (`chmod 0555`) с учётом всех незачекпоинченных WAL-фреймов;
  - при отсутствии файла БД возвращает `{ exists: false, readOnly: true, counts: {}, migrations: [], legacyJsonFiles: [...] }` и **не создаёт** ни файла БД, ни каталога.
- Подтверждено прогоном `npm run db:status` на реальной `data/turan.db` + `data/turan.db-wal` и автотестом в каталоге `0555`: SHA-256, `mtime` и список файлов в каталоге не изменяются.

### 1.2. Устранение дублирования и дрейфа логики миграций
- Создан **единый источник истины** `scripts/lib/core-schema.mjs` (`scripts/lib/core-schema.d.mts`):
  - `CORE_SCHEMA_SQL` — единая схема базовых таблиц (`schema_migrations`, `products`, `clients`, `orders`, `order_items`, `leads` с `external_id` и всеми 10 статусами `delivery`, `rate_limits`), импортируемая одновременно из `src/lib/db.ts` и `scripts/migrate-sqlite.mjs`.
  - `importLegacyJsonInTx` и `inspectLegacyJsonFiles` — единая реализация импорта устаревших JSON-файлов (без фиктивных курсов валют, с единым префиксом `phoneKey:` для `idempotency_key` и в `orders`, и в `leads`, со всеми каноническими статусами `leads.delivery`).
- `src/lib/legacy-migration.ts` сведён к тонкой типизированной обёртке над `scripts/lib/core-schema.mjs` — дублирование 300+ строк кода и расхождение с `scripts/migrate-sqlite.mjs` полностью устранены.
- `src/lib/db.ts` импортирует `CORE_SCHEMA_SQL` из `scripts/lib/core-schema.mjs` и `INTEGRATIONS_OUTBOX_SCHEMA_SQL` из `scripts/lib/integrations-schema.mjs` (`scripts/lib/integrations-schema.d.mts`), удалён дубликат `FRESH_OUTBOX_BOOTSTRAP_SQL`.
- В `scripts/migrate-sqlite.mjs`, `scripts/migrate-invoices.mjs`, `scripts/migrate-security.mjs` и `scripts/migrate-integrations.mjs` вынесены общие функции (`parseCliArgs`, `tableExists`, `hasColumn`, `hasMigration`, `countRows`, `snapshotCounts`, `openDatabaseReadOnlySafe`, `createVerifiedPreMigrationBackup`) в `scripts/lib/migration-utils.mjs`.

### 1.3. Отключение неявного автоимпорта устаревших `data/*.json`
- Из `src/lib/db.ts` (`initializeSchema`) полностью удалён неявный вызов `importLegacyJsonInTx(...)` при старте приложения.
- По умолчанию `node scripts/migrate-sqlite.mjs` (`npm run db:migrate`) применяет только миграции схемы и **не импортирует** `data/*.json`.
- Импорт устаревших JSON-файлов возможен **только через явную контролируемую процедуру**:
  - CLI: `npm run db:import-legacy` (`node scripts/migrate-sqlite.mjs --import-legacy-json`), который предварительно снимает и проверяет резервную копию (`createVerifiedPreMigrationBackup`);
  - в `NODE_ENV=production` импорт заблокирован по умолчанию как в CLI, так и в `runLegacyJsonMigration()`, и требует явного подтверждения `LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION=yes` (или `{ confirmProduction: true }`);
  - при уже применённой миграции `legacy_json_v1` **или** при наличии данных в базовых таблицах (`non_empty_database`) импорт пропускается без перезаписи/слияния актуальных данных, если явно не передан `--force`.

---

## 2. Унификация валидации телефонных номеров (`AUD-029`, `AUD-017`)

- **`src/lib/phone.ts`** стал единым источником истины для frontend, backend, AI-инструментов и модуля счетов:
  - исправлена ошибка регулярного выражения `isValidKzPhone` (ранее `^7(0|4|5|6|7)\d{9}$` пропускало российские номера `+7 495...` и `+7 000...`, при этом `normalizePhoneKey` отклоняло 10-значные городские номера РК `7273000000` и не фильтровало встроенные буквы/шум);
  - добавлена проверка допустимых символов `hasAllowedPhoneChars` (запрет букв, дублирующихся `+`, управляющих символов);
  - `isValidKzPhone` проверяет канонический 11-значный казахстанский номер `^77\d{9}$` — корректно принимает и **мобильные** (`+7 70x/747/75x/76x/77x`), и **корпоративные городские** номера РК (`+7 727...` Алматы, `+7 7172...` Астана и др.), и отклоняет неказахстанские `+7 495...`/`+7 999...`, неполные `+7` и мусорный ввод;
  - выделена строгая `isValidKzMobilePhone` (`^77(0|4|5|6|7)\d{8}$`) для сценариев, требующих исключительно мобильного оператора;
  - реализована `isValidBusinessPhone` (ITU-T E.164: 7–15 реальных цифр, допустимые символы, длина ≤ 25; устранена ошибка старого `validatePhoneLoose`, который принимал `"1-----"` и `"++++++"`), на которую переведён `validatePhoneLoose` в `src/lib/invoices/validators.ts`;
  - введены единые константы и локализованные сообщения `KZ_PHONE_PLACEHOLDER = "+7 7XX XXX XX XX"`, `getKzPhoneErrorMessage("ru" | "kk")` и `getBusinessPhoneErrorMessage("ru" | "kk")`.
- **Согласование frontend и backend (RU и KK)**:
  - `src/lib/i18n.ts`: `cart.checkoutPhoneError` (RU и KK) синхронизированы с `getKzPhoneErrorMessage`, добавлены `form.phonePlaceholder` (`+7 7XX XXX XX XX`) и `form.nameRequired` (RU/KK).
  - `src/components/LeadForm.tsx`, `src/components/QuizForm.tsx`, `src/components/CheckoutModal.tsx`: разделены ошибки пустого имени и некорректного телефона, используется единый `dict.form.phonePlaceholder` и `inputMode="tel"`.
  - `src/components/invoices/InvoiceEditor.tsx`, `src/components/invoices/CompanySettingsPanel.tsx`: добавлены `inputMode="tel"`, `placeholder="+7 7XX XXX XX XX"` и клиентская предпроверка через `validatePhoneLoose` с тем же сообщением, что и на сервере (`src/lib/invoices/input.ts`, `src/lib/invoices/company.ts`).
  - `src/app/api/lead/route.ts` и `src/app/api/orders/route.ts`: возвращают локализованные RU/KK сообщения `getKzPhoneErrorMessage(errLocale)`, совпадающие с frontend.
  - `src/core/ai/tools/lead.tool.ts` и `src/core/ai/tools/order.tool.ts`: обновлены описания/инструкции телефона (мобильные и городские номера РК), а в `order.tool.ts` дополнительно устранена последняя остаточная часть `AUD-017` — вместо молчаливого клампинга `qty` нецелые/некорректные значения строго отклоняются с `error: "invalid_qty"`, обрабатываются `qty_limit_exceeded`, `mixed_currency` и `too_many_items`.

---

## 3. Аудит и очистка неиспользуемого кода (`AUD-027`)

Проведена полная проверка всех статических и динамических (`import(...)`) ссылок, тестов, маршрутов и публичных контрактов по всему репозиторию:

| Объект | Результат расследования | Принятое решение |
|---|---|---|
| `src/lib/aiym.ts` (`askAiym`, `systemPrompt`, `ChatMessage`, `ChatContentPart`, `ChatAttachmentPayload`) | `0` статических и динамических импортов в `src/`, `tests/`, `scripts/`; проект приватный (`"private": true`), внешнего HTTP-контракта нет | **Удалён** |
| `AIEngine.askMessages` (`src/core/ai/engine.ts`) и `buildStaticSystemPrompt` (`src/core/ai/prompts/builder.ts`, `src/core/ai/index.ts`) | Единственным потребителем в репозитории был удалённый `src/lib/aiym.ts` | **Удалены** |
| `src/lib/clients.ts`: `getClients`, `syncClientsFromOrders`, `upsertClient`, реэкспорты `normalizePhoneKey`/`isValidKzPhone` | `0` вызовов в `src/`, `tests/`, `scripts/`; все потребители используют `upsertClientInTx`, `getClientsWithStats`, `deleteClient` и прямой импорт из `@/lib/phone` | **Удалены** (активные экспорты сохранены) |
| `src/lib/currency.ts` | `convertFromKzt`, `toKzt`, `convertCurrency`, `KZT_PER_UNIT` уже удалены в ТЗ №5; все оставшиеся экспорты активно используются | **Изменений не требуется** |
| Скрытые/будущие каналы AI (`channel: "admin"`, типы `"telegram"`, `"whatsapp"` в `src/core/ai/types.ts`) | `channel: "admin"` заблокирован fail-closed в `POST /api/chat` (HTTP `403`) и `channelAccessMiddleware` (`AIChannelDisabledError`); типы `AIChannel` не открывают незащищённых endpoints и обеспечивают расширяемость `ToolRegistry` | **Сохранены без активации** (требуется бизнес-согласование перед включением) |

### Дополнительная многокомпонентная проверка (`AUD-009`)
- `src/app/sitemap.ts` и `src/app/(site)/[locale]/page.tsx`: добавлен перехват сбоев SQLite вокруг `getActiveProducts()` со структурированным логированием (`logger.warn` / `logger.error`) для безопасной деградации `/sitemap.xml` (статические маршруты сохраняются) и главной страницы (рендерится без опционального блока превью-каталога), при этом `/[locale]/shop` и `/[locale]/shop/[id]` корректно передают сбой БД в `src/app/(site)/[locale]/error.tsx` и не подменяют ошибку пустым каталогом.

---

## 4. Полная сверка реестра аудита (`AUD-001` — `AUD-031`)

| ID | Критичность | Модуль | Этап устранения | Актуальный статус | Примечание / проверка многокомпонентности |
|---|---|---|---|---|---|
| `AUD-001` | **P0** | Leads & Bitrix24 | ТЗ №2 | **Устранено** | Транзакционный outbox (`integration_outbox`), воркер с retry/backoff/reconcile (`ORIGINATOR_ID`/`ORIGIN_ID`), честный `configuration_required`, UI-вкладка «Интеграции». *(Операционно: проверить право `crm.lead.list` у prod-вебхука.)* |
| `AUD-002` | **P0** | Auth & Rate Limiting | ТЗ №1 | **Устранено** | Удалена идентификация `User-Agent`/`Accept-Language`, внедрена проверка `TRUSTED_PROXY_IPS`/CIDR, по-клиентский backoff админ-логина без глобального DoS, многоуровневые лимиты OpenAI. |
| `AUD-003` | **P0** | Auth & Security | ТЗ №1 | **Устранено** | Серверные сессии в SQLite (`admin_sessions`, `admin_auth_state`), отзыв одной/всех сессий и при смене пароля, fail-closed при отсутствии миграции. |
| `AUD-004` | **P0** | Invoices (`payments`) | ТЗ №1 | **Устранено** | `Idempotency-Key` + `request_hash` в `invoice_payments` (`invoices_v2`), `200 replayed` / `409 conflict`, `useRef`-блокировка в `PaymentDialog`. |
| `AUD-005` | **P1** | Admin CRM Panel | ТЗ №3 | **Устранено** | `ResourceState` для `orders`/`leads`/`clients`/`products`/`invoiceCounts`, сохранение `stale`-данных, разделение `401`/`403`/`429`/`503`/сети во всех действиях `AdminPanel`. |
| `AUD-006` | **P1** | AI Consultant | ТЗ №4 | **Устранено** | Явные `AIMode` и `AIDegradedReason`, честные баннеры RU/KK, запрет имитации анализа вложений в fallback, сквозная отмена `AbortSignal` во всех слоях. |
| `AUD-007` | **P1** | AI Consultant UI | ТЗ №4 | **Устранено** | `chat-state.ts` со статусами `sending`/`sent`/`failed`, сохранение текста и вложений при ошибках, исключение failed из истории, повтор на месте и возврат в ввод. |
| `AUD-008` | **P1** | Invoices (`from-order`) | ТЗ №5 | **Устранено** | Единая атомарная `withImmediateTransaction` в `createDraftsFromOrder`, полная валидация `safeText` и `validatePhoneLoose`. |
| `AUD-009` | **P1** | Storefront SSR & API | ТЗ №3, ТЗ №7 | **Устранено** | Error Boundaries (`global-error.tsx`, `error.tsx`, `(site)/[locale]/error.tsx`, `(admin)/admin/error.tsx`), `runApiRoute` на всех 32 API-маршрутах, безопасная деградация `sitemap.ts` и главной страницы. |
| `AUD-010` | **P1** | Currency & CRM/PDF | ТЗ №5 | **Устранено** | Удалены все захардкоженные курсы (`510`, `5.5`, `550`), `BigInt`-агрегация строго раздельно по валютам (`KZT`/`USD`/`RUB`) в `currency.ts`, `clients.ts`, `ShopCatalog`, PDF и миграциях. |
| `AUD-011` | **P1** | Invoices Lifecycle | ТЗ №5 | **Устранено** | Устранён повторный `ensureInvoicePdf`, проверка SHA-256 файла на диске (`verifyStoredPdf`), конкурентная дедупликация, `repairInvoicePdf`, `nextMonotonicIso` + optimistic locking, кэш схемы `WeakMap<Database, boolean>`. |
| `AUD-012` | **P1** | Observability | ТЗ №6 | **Устранено** | JSON-логгер с маскированием секретов/ПДн, `requestId`/`correlationId` (`AsyncLocalStorage`), `/api/health/live`, `/api/health/ready`, `/api/admin/system/health`, вкладка «Состояние системы», алерты с дедупликацией. |
| `AUD-013` | **P1** | Invoices & Telegram | ТЗ №2, ТЗ №5 | **Устранено** | Telegram переведён в outbox + обрезка `<= 4096` (ТЗ №2); append-only возвраты и сторнирование `invoice_payment_adjustments` (`invoices_v3`, `GET/POST /api/invoices/[id]/adjustments`) без удаления исходных оплат (ТЗ №5). |
| `AUD-014` | **P1** | DB Lifecycle & Scripts | ТЗ №1, ТЗ №7 | **Устранено** | `db:status` работает строго read-only без мутации `.db`/`.db-wal` и создания `-shm` (даже в `0555`), удалён неявный автоимпорт `data/*.json`, введена явная контролируемая процедура `db:import-legacy` с защитой production. |
| `AUD-015` | **P1** | AI Core | ТЗ №4 | **Устранено** | Разделение middleware и prompt-модулей на `required` (fail-closed → `AIGuardrailError` 503) и `optional`, безопасное логирование без ПДн. |
| `AUD-016` | **P1** | QA / Test Coverage | ТЗ №0–№7 | **Частично устранено** | Покрытие выросло с **93** до **186** автотестов (67 suites): безопасность, сессии, rate-limit, outbox/Bitrix/Telegram, единая обработка ошибок API, AI reliability, финансовая целостность, observability/backup/restore, жизненный цикл миграций и валидация. **Остаток:** браузерные E2E (Playwright) и DOM-тесты UI-компонентов — требуют согласования добавления Playwright в стек. |
| `AUD-017` | **P2** | Cart & Orders | ТЗ №5, ТЗ №7 | **Устранено** | Строгая валидация `qty` (`invalid_qty`/`qty_limit_exceeded`), дедупликация до `MAX_ITEMS`, `expectedTotal` через `BigInt` в `orders.ts`, `/api/orders` и `src/core/ai/tools/order.tool.ts`. |
| `AUD-018` | **P2** | PDF Engine | ТЗ №5 | **Устранено** | `orders-summary`, `quote`, `order` PDF переведены на `BigInt` и раздельную группировку по валютам; исторические заказы без позиций используют сохранённый итог с пометкой `missingItemDetails`. |
| `AUD-019` | **P2** | PDF UI | ТЗ №3 | **Устранено** | `usePdfDocument.print()` ожидает загрузку `iframe` (`onload`/таймаут), возвращает честный статус (`dialog_opened`/`popup_blocked`/`error`), обработаны блокировки `window.open` в `PdfDialog`, `InvoicesTab`, `InvoiceDetails`. |
| `AUD-020` | **P2** | Orders & Invoices | ТЗ №3 | **Устранено** | `countInvoicesByOrder` учитывает все связанные счета (включая `cancelled`) согласованно с `deleteOrder`; `PdfError("busy")` маппится в HTTP `503` + `Retry-After`. |
| `AUD-021` | **P2** | Leads & Quiz UI | ТЗ №3 | **Устранено** | `LeadForm` и `QuizForm` обрабатывают `429` с разбором `Retry-After`, обратным отсчётом и сохранением всех полей/шага. |
| `AUD-022` | **P2** | Security & Products | ТЗ №1 | **Устранено** | Строгий CSRF (`same-origin` only, проверка `Origin`/`Referer`/cookie), строгая валидация `product.image` (`validateProductImageUrl` в API, репозитории и `ProductCover`). |
| `AUD-023` | **P2** | Infrastructure | ТЗ №6 | **Устранено** | Graceful shutdown (`SIGTERM`/`SIGINT`), бэкапы БД + PDF с проверкой согласованности SHA-256 и `db:backup:verify`, Next.js-совместимая CSP (`CSP_MODE=report-only` по умолчанию). *(Операционно: перевод в `enforce` после наблюдения.)* |
| `AUD-024` | **P2** | Cart UI | ТЗ №3 | **Устранено** | `CartProvider.refreshCatalog` отслеживает `catalogStatus` (`stale`), `CartDrawer`/`cart/page.tsx` показывают предупреждение, `CheckoutModal` блокирует оформление без серверной проверки цен. |
| `AUD-025` | **P2** | Invoices DB & Admin API | ТЗ №1 | **Устранено** | SQLite-триггеры `trg_invoices_immutable_fields`, `trg_invoices_status_transitions`, `trg_invoice_payments_no_insert_invalid`, rate-limiting на всех CRM-мутациях и чтениях. |
| `AUD-026` | **P3** | Localization (KK) | ТЗ №5 | **Устранено (технически); требуется вычитка юристом-носителем** | Минорная единица `RUB` в `KK_CURRENCIES` исправлена на `"копейка"` (`words-validators.test.ts` подтверждает); полная стилистическая вычитка юридических формулировок KK требует согласования носителя. |
| `AUD-027` | **P3** | Tech Debt | ТЗ №4, ТЗ №7 | **Устранено** | Удалены доказанно неиспользуемые `src/lib/aiym.ts`, `askMessages`, `buildStaticSystemPrompt`, `getClients`, `syncClientsFromOrders`, `upsertClient` и дублирующие реэкспорты; `channel: "admin"` заблокирован fail-closed. |
| `AUD-028` | **P3** | Admin UI | ТЗ №3 | **Устранено** | `AdminPanel.notifyConflict` использует `conflictTimerRef` с `clearTimeout` перед новым таймером и при размонтировании. |
| `AUD-029` | **P3** | Validation & Migration | ТЗ №7 | **Устранено** | Единый модуль телефонов (`src/lib/phone.ts`) с поддержкой мобильных и городских кодов РК, E.164 для счетов, согласованными RU/KK текстами и placeholder; единая база миграций (`scripts/lib/core-schema.mjs`, `migration-utils.mjs`). |
| `AUD-030` | **P3** | Config & Env | ТЗ №6 | **Устранено** | Стартовая валидация окружения `validateEnvironment()` в `src/instrumentation.ts`, актуальный `.env.example` с `NEXT_PUBLIC_TELEGRAM_USERNAME` и разделением обязательных/опциональных переменных без секретов. |
| `AUD-031` | **P3** | Security / IDs | ТЗ №1 | **Устранено** | Все генерации ID сущностей и ключей идемпотентности переведены с `Math.random()` на CSPRNG `src/lib/id.ts` (`crypto.randomUUID()`). |

---

## 5. Нерешённые вопросы, требующие бизнес-согласования и операционных решений

1. **Применение накопленных миграций на рабочую БД `data/turan.db` (окно обслуживания):**
   - В ходе ТЗ №0–№7 рабочая БД `data/turan.db` по условию инварианта **не изменялась** (`npm run db:status` показывает применёнными только `invoices_v1` и `legacy_json_v1`).
   - Перед выводом в production требуется согласованное окно развёртывания:
     1. Снять и проверить резервную копию (`npm run db:backup && npm run db:backup:verify`).
     2. Применить миграции с явным подтверждением владельца: `db:security:migrate` (`auth_sessions_v1`, `invoices_v2`), `db:integrations:migrate` (`integrations_outbox_v1`), `db:invoices:migrate` (`invoices_v3`).
     3. Убрать/переместить в архив устаревшие `data/products.json`, `data/clients.json`, `data/orders.json`, `data/leads.json` (хотя автоимпорт отключён, хранение устаревших копий ПДн рядом с рабочей БД нежелательно).
     4. Предупредить администраторов о необходимости повторного входа после включения серверных сессий (`auth_sessions_v1`).
2. **Браузерные E2E-тесты Playwright (`AUD-016`):**
   - Сейчас все 186 автотестов выполняются на `node:test` + `tsx` (HTTP-роуты, сервисы, БД, миграции, бэкапы, безопасность, state-машина чата). Для полного закрытия UI/E2E-части `AUD-016` требуется бизнес/техническое решение о добавлении Playwright в зависимости и CI-пайплайн.
3. **Юридическая вычитка казахских шаблонов документов (`AUD-026`):**
   - Техническая ошибка `RUB → "копейка"` исправлена; финальное утверждение юридической терминологии казахской версии счетов и PDF-документов рекомендуется провести с юристом-носителем языка.
4. **Будущие каналы AI (`AUD-027` — `channel: "admin"`, `"telegram"`, `"whatsapp"`):**
   - Канал `admin` отключён fail-closed, расширение на Telegram/WhatsApp-ботов не активировано. Включение любого из этих каналов требует отдельного продуктового ТЗ и согласования правил доступа/бюджета OpenAI.
5. **Перевод CSP в режим `enforce` (`AUD-023`):**
   - В коде настроен безопасный режим `CSP_MODE=report-only`. Переключение на `CSP_MODE=enforce` следует согласовать после проверки на staging/production в реальных браузерах (включая предпросмотр и печать PDF).
6. **Конфигурация production-интеграций (`AUD-001`, `AUD-030`):**
   - Проверить наличие обязательных секретов (`ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`), `TRUSTED_PROXY_IPS`, `NEXT_PUBLIC_TELEGRAM_USERNAME`, `ALERT_WEBHOOK_URL` и права `crm.lead.list` у входящего вебхука Bitrix24 (для автоматической сверки при таймаутах).

---

## 6. Верификация и сохранность рабочей БД

| Проверка | Результат |
|---|---|
| `npx tsc --noEmit --incremental false` | **0 ошибок** |
| `npm run lint` | **✔ No ESLint warnings or errors** |
| `npm test` (включая новый `tests/lifecycle/tech-debt-and-migrations.test.ts`) | **186 / 186 тестов пройдено (67 suites, 0 failed)** |
| `npm run db:status` на `data/turan.db` | **`readOnly: true`, exit code 0**, SHA-256 и WAL не изменены |
| Изолированный `npm run build` (с временной БД и каталогами в `/tmp`) | **Успешно (exit code 0, 30/30 страниц + все 32 API-маршрута)** |
| Целостность рабочей БД `data/turan.db` | **Не изменена** (`SHA-256: e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`) |
| Целостность `data/turan.db-wal` | **Не изменена** (`SHA-256: 70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9`) |
