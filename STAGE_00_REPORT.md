# Отчёт по ТЗ №0: Контроль версий, резервное копирование и изолированная среда

**Статус:** Выполнено  
**Дата:** 2026-11-30  
**Порядок выполнения:** По согласованию с владельцем проекта ТЗ №0 выполнено поверх уже присутствующих в рабочем каталоге изменений ТЗ №1 (`STAGE_01_REPORT.md`) без отката внесённых улучшений безопасности и с явной фиксацией как исходного аудиторского базового уровня (**93/93** теста), так и текущего верифицированного состояния (**118/118** тестов).

---

## 1. Контроль версий (Git) и `.gitignore`

- **Исходное состояние:** Локальный и удалённый Git-репозиторий в проекте отсутствовали (`.git` не существовал).
- **Выполненные действия:**
  - Инициализирован локальный репозиторий Git (`git init`, ветка `main`, локальная конфигурация автора `user.name = "Нурсултан"`, `user.email = "local@turan.invalid"`).
  - Удалённый репозиторий **не создавался**, `git push` **не выполнялся** (`git remote -v` пуст).
  - Настроен `.gitignore` с исключением всех чувствительных и временных категорий:
    - `.env`, `.env.*` (с сохранением только безопасных шаблонов `!.env.example`, `!.env.test.example`), `*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.crt`, `credentials*.json`, `*.secret*`;
    - рабочие базы данных SQLite, журналы WAL/SHM и блокировки: `/data/*.db`, `/data/*.db-wal`, `/data/*.db-shm`, `/data/*.bak`, `/data/*.lock`, `/data/*.tmp`, `*.db`, `*.db-wal`, `*.db-shm`, `*.sqlite`, `*.sqlite3`, `*.sqlite-wal`, `*.sqlite-shm`;
    - персональные данные и клиентские документы: `/data/*.json`, `/data/uploads/`, `/data/documents/`, `/data/client-docs/`, `*.csv`, `*.xlsx`, `*.xls`;
    - файловое хранилище счетов: `/data/invoice-docs/`, `invoice-docs/`;
    - резервные копии и архивы: `/data/backups/`, `/backups/`, `backups/`, `/.backups/`, `*.tar.gz`, `*.tgz`, `*.bak`;
    - зависимости и сборочные артефакты: `/node_modules/`, `/.pnp`, `.pnp.*`, `.yarn/*`, `/coverage/`, `/.next/`, `/out/`, `/build/`, `*.tsbuildinfo`, `next-env.d.ts`;
    - диагностические материалы аудита и логи (по выбранной политике исключения): `/audit/`, `*.log`, `npm-debug.log*`, `yarn-debug.log*`, `yarn-error.log*`, `.DS_Store`, `Thumbs.db`, `/tmp/`.
- **Проверка исключений (`git status --ignored --short`):** подтверждено исключение `.env.local`, `data/`, `.backups/`, `audit/`, `node_modules/`, `.next/`, `.DS_Store`, `src/.DS_Store`, `next-env.d.ts`, `tsconfig.tsbuildinfo`.

---

## 2. Проверка исходного кода на наличие секретов и ПДн перед commit

Проведена автоматическая проверка всех **207** файлов-кандидатов к индексации в Git (`git ls-files --others --exclude-standard`) до создания baseline commit:
- **Проверка секретов:** поиск токенов OpenAI (`sk-*`), Telegram Bot Token (`\d+:[A-Za-z0-9_-]+`), Bitrix24 Webhook URL, приватных ключей (`BEGIN PRIVATE KEY`), AWS-ключей, JWT и хардкод-присвоений секретных переменных.
  - **Результат:** `0` реальных секретов. Единственные совпадения — плейсхолдер в `.env.example` и тестовые фикстуры в `tests/isolation.test.ts`, `tests/security/*.test.ts`.
- **Проверка ПДн:** поиск телефонных номеров и email-адресов в небинарных файлах (за исключением `package-lock.json`).
  - **Результат:** `0` персональных данных клиентов. Найдены только публичные контакты компании (`+7 706 616 05 00`, `info@turanlaw.kz` в `src/lib/site.ts` и `README.md`) и синтетические тестовые данные (`+7 707 123 45 67`, `+7 701 111 22 33`, `+7 707 111 22 33`, `test@example.invalid`, `buyer@example.invalid`, `pass@example.com`).

---

## 3. Согласованное резервное копирование (SQLite + PDF) и проверка восстановления

- **Директория резервной копии:** `data/backups/stage-00-baseline-2026-11-30T14-04-45-902Z/` (исключена из Git).
- **Метод снятия копии SQLite:** безопасный SQLite Online Backup API (`better-sqlite3` `srcDb.backup(...)` на `{ readonly: true }` соединении) с приведением копии к автономному однофайловому виду (`journal_mode = DELETE`), включающему все незачекпоинченные страницы из `data/turan.db-wal`.
- **Резервная копия PDF-хранилища:** зеркалирование `data/invoice-docs/` в `invoice-docs/` внутри пакета бэкапа. На момент снятия копии `data/invoice-docs/` не существует (`0` PDF-файлов), так как единственный счёт в `data/turan.db` является черновиком (`status = "draft"`, `pdf_status = "none"`, `pdf_path = null`).
- **SHA-256 манифест (`manifest.json`, SHA-256 `1f76d829eec98b10f04e420f390a7d50dde98bf6dc7cf301ec72d4f83c504108`):**
  - Исходная БД `data/turan.db`: `114 688` байт, SHA-256 `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`.
  - Исходный WAL `data/turan.db-wal`: `655 112` байт, SHA-256 `70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9`.
  - **Неизменность рабочей БД подтверждена:** `sourceUnmodifiedByBackup = true` (хэши `data/turan.db` и `data/turan.db-wal` до и после бэкапа идентичны).
  - Снятая автономная копия `turan.db`: `196 608` байт, SHA-256 `896f4ba9bd876f6ef245a4b25e946ded654ca6a2c1bab8a189d44dc3f764c85f`.
  - Миграции в БД на момент бэкапа: `invoices_v1`, `legacy_json_v1`.
  - Состав таблиц (строк): `clients: 4`, `company_settings: 1`, `invoice_events: 3`, `invoice_items: 3`, `invoice_number_counters: 0`, `invoice_payments: 0`, `invoices: 1`, `leads: 0`, `order_items: 8`, `orders: 6`, `products: 6`, `rate_limits: 1`, `schema_migrations: 2`.
- **Проверка восстановления в отдельной временной директории (`/tmp/turan-restore-verify-*`):**
  - SHA-256 восстановленного `turan.db` совпал с манифестом (`restoredDbSha256Match = true`).
  - `PRAGMA integrity_check` = `ok`.
  - `PRAGMA foreign_key_check` = `0` нарушений.
  - Количества записей во всех 13 таблицах полностью совпали с исходными (`restoredTableCountsMatch = true`), контрольное чтение (`activeProducts: 6, orders: 6, invoices: 1`) прошло успешно.

---

## 4. Изолированная тестовая среда

Для полного исключения обращения тестов к рабочей БД `data/turan.db`, локальному хранилищу `data/invoice-docs` и реальным внешним интеграциям (OpenAI, Bitrix24, Telegram) внедрены:
- **`tests/setup-isolation.ts`** (подключается автоматически в `package.json` через `node --import tsx --import ./tests/setup-isolation.ts --test "tests/**/*.test.ts"`):
  - принудительно выставляет `NODE_ENV = "test"` (если не задан);
  - очищает переменные реальных интеграций (`OPENAI_API_KEY`, `OPENAI_BASE_URL`, `BITRIX24_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) на старте каждого тестового процесса;
  - назначает изолированные пути `DATABASE_PATH` и `INVOICE_STORAGE_DIR` в `os.tmpdir()` с автоочисткой при завершении и немедленно выбрасывает исключение, если кто-то передаст путь внутрь рабочего каталога `data/` (проверено запуском с `DATABASE_PATH=./data/turan.db` → `Error: Refusing to run tests with DATABASE_PATH inside production data/`);
  - оборачивает `globalThis.fetch`, блокируя любые немокированные исходящие HTTP(S)-запросы на внешние домены (разрешён только loopback `localhost` / `127.0.0.1` / `::1`, при сохранении возможности мокировать `globalThis.fetch` внутри отдельных тестов).
- **`tests/invoices/helpers.ts`**: `createTestEnv()` также принудительно очищает переменные внешних интеграций для прямого запуска одиночных тестов.
- **`.env.test.example`**: безопасный шаблон переменных тестовой среды без секретов.
- **`tests/isolation.test.ts`**: автотесты, подтверждающие невозможность записи в `data/`, отсутствие интеграционных секретов и блокировку реальных внешних HTTP-запросов.

---

## 5. Зафиксированные результаты проверок (TypeScript, ESLint, тесты и сборка)

### 5.1. Исходный базовый уровень аудита (до правок ТЗ №1, по `audit/platform-full-audit/12_TEST_COVERAGE_AUDIT.md`)
- **TypeScript (`tsc --noEmit --incremental false`):** `0` ошибок (exit 0).
- **ESLint (`eslint src tests scripts next.config.ts`):** `0` ошибок, `0` предупреждений (exit 0).
- **Тесты (`npm test`):** **93/93** подтестов (21 suite), exit 0.

### 5.2. Текущее верифицированное состояние (после ТЗ №1 + изоляции тестов ТЗ №0)
- **Next.js Production Build (`npm run build` на изолированной временной БД в `/tmp`):** успешная сборка и генерация всех 28 страниц и API-маршрутов App Router (exit 0; рабочая БД `data/turan.db` не затрагивалась).
- **TypeScript (`npx tsc --noEmit --incremental false`):** `0` ошибок (exit 0).
- **ESLint (`npm run lint`):** `0` ошибок и предупреждений (`✔ No ESLint warnings or errors`, exit 0).
- **Тесты (`npm test` с `--import ./tests/setup-isolation.ts`):** **118/118** подтестов пройдено (**32** suite, **0** провалов):
  - **93** исходных доменных/AI/инвойс/заказ теста;
  - **22** теста безопасности и идемпотентности из ТЗ №1 (`tests/security/*.test.ts`);
  - **3** теста изоляции тестовой среды (`tests/isolation.test.ts`).

---

## 6. Реестр всех 31 проблемы аудита (`AUD-001` .. `AUD-031`)

Сведено по результатам первоначального аудита (`audit/platform-full-audit/00_MASTER_AUDIT_REPORT.md`): **4 P0**, **12 P1**, **9 P2**, **6 P3**.  
*(В ходе ТЗ №0 функциональные исправления не выполнялись; в столбце статуса отмечены проблемы, уже закрытые ранее выполненным ТЗ №1.)*

| ID | Критичность | Модуль | Краткое описание проблемы | Ключевые файлы | Статус на ТЗ №0 |
|---|---|---|---|---|---|
| `AUD-001` | **P0** | Leads & Bitrix24 | Потеря доставки лидов в Bitrix24 при сбое/отключении и рестарте с ложным HTTP 200; нет outbox/retry | `src/lib/bitrix.ts`, `src/lib/leads.ts`, `src/app/api/lead/route.ts`, `src/components/AdminPanel.tsx` | Открыто |
| `AUD-002` | **P0** | Auth & Rate Limiting | Идентификация по `User-Agent \| Accept-Language` (`anon-*`), обход лимитов OpenAI/API и глобальный DoS входа в админку | `src/lib/rate-limit.ts`, `src/app/api/admin/login/route.ts`, `src/app/api/chat/route.ts` | Устранено в ТЗ №1 |
| `AUD-003` | **P0** | Auth & Security | Отсутствие серверного отзыва админ-сессий (stateless HMAC-cookie на 30 дней) | `src/lib/admin-auth.ts`, `src/app/api/admin/login/route.ts` | Устранено в ТЗ №1 |
| `AUD-004` | **P0** | Invoices (`payments`) | Риск необратимых дублей оплат: нет `Idempotency-Key` и `useRef`-блокировки при запрещённых `UPDATE/DELETE` | `src/components/invoices/PaymentDialog.tsx`, `src/app/api/invoices/[id]/payments/route.ts`, `src/lib/invoices/repository.ts` | Устранено в ТЗ №1 |
| `AUD-005` | **P1** | Admin CRM Panel | Маскировка ошибок 500/503/сети в `AdminPanel` под пустые списки; ошибки в `login`/`logout`/удалении | `src/components/AdminPanel.tsx` | Открыто |
| `AUD-006` | **P1** | AI Consultant | Скрытая деградация AI к `RuleFallbackProvider` с HTTP 200 и потерей контекста вложений; нет проверки `AbortSignal` | `src/core/ai/providers/index.ts`, `fallback.provider.ts`, `engine.ts`, `src/components/ChatWidget.tsx` | Открыто |
| `AUD-007` | **P1** | AI Consultant UI | Потеря прикреплённых файлов и загрязнение истории диалога в `ChatWidget` при сетевой/серверной ошибке | `src/components/ChatWidget.tsx` | Открыто |
| `AUD-008` | **P1** | Invoices (`from-order`) | Неатомарное создание мультивалютных черновиков из заказа и обход санитайзера `safeText` | `src/lib/invoices/repository.ts` | Открыто |
| `AUD-009` | **P1** | Storefront SSR & API | Отсутствие `error.tsx` / `global-error.tsx` и неперехваченные сбои SQLite/env на SSR и `GET/DELETE` роутах | `src/app/**`, `src/app/api/{orders,leads,clients,products}/**` | Открыто |
| `AUD-010` | **P1** | Currency & CRM/PDF | Захардкоженные фиктивные курсы валют (`USD=510`, `RUB=5.5`) в аналитике клиентов, `quote` и `orders_summary` | `src/lib/currency.ts`, `src/lib/clients.ts`, `src/core/pdf/providers/*`, `src/components/ShopCatalog.tsx` | Открыто |
| `AUD-011` | **P1** | Invoices Lifecycle | Двойной вызов `ensureInvoicePdf` в `/issue`, доверие `pdf_status='ready'` без проверки файла, `new Date()` вместо `nextMonotonicIso`, не сбрасываемый кэш схемы | `src/app/api/invoices/[id]/issue/route.ts`, `src/lib/invoices/{issue,repository,company,schema}.ts` | Открыто |
| `AUD-012` | **P1** | Observability | Отсутствие `/api/health`, Request ID, структурированного логгера и обрезка ошибок до `error.name`; ПДн в `console.info` | `src/lib/invoices/{http,issue}.ts`, `src/app/api/documents/pdf/route.ts`, `src/lib/bitrix.ts` | Открыто |
| `AUD-013` | **P1** | Invoices & Telegram | Не реализован возврат/аннулирование оплаченных счетов; Telegram-уведомления без очереди повторов и обрезки >4096 | `src/lib/invoices/repository.ts`, `src/lib/telegram.ts`, `src/app/api/orders/route.ts`, `src/lib/leads.ts` | Открыто |
| `AUD-014` | **P1** | DB Lifecycle & Scripts | `migrate-sqlite.mjs --status` мутирует БД до проверки флага; риск автоимпорта старых `data/*.json` | `scripts/migrate-sqlite.mjs`, `src/lib/db.ts`, `src/lib/legacy-migration.ts` | Частично (`--status` readonly в ТЗ №1; автоимпорт и дрейф открыты) |
| `AUD-015` | **P1** | AI Core | Silent `catch` в `runBeforeMiddlewares`, `runAfterMiddlewares` и `PromptBuilder.build` (fail-open) | `src/core/ai/middleware.ts`, `src/core/ai/prompts/builder.ts` | Открыто |
| `AUD-016` | **P1** | QA / Test Coverage | Нулевое покрытие автотестами большинства API-роутов, UI, интеграций Bitrix/Telegram, документ-экстракторов и E2E | `tests/**`, `src/app/api/**`, `src/components/**` | Частично (добавлены security-тесты в ТЗ №1; API/UI/E2E открыты) |
| `AUD-017` | **P2** | Cart & Orders | Отсечение строк (`slice(0, 30)`) до дедупликации и молчаливая нормализация невалидного `qty`; пропуски в `order.tool.ts` | `src/lib/orders.ts`, `src/app/api/orders/route.ts`, `src/core/ai/tools/order.tool.ts` | Открыто |
| `AUD-018` | **P2** | PDF Engine | Расчёт `0` при пустых позициях в `orders-summary` и float-арифметика в `quote.provider.ts` | `src/core/pdf/providers/orders-summary.provider.ts`, `src/core/pdf/providers/quote.provider.ts` | Открыто |
| `AUD-019` | **P2** | PDF UI | Ложный возврат `true` в `usePdfDocument.print()` до загрузки iframe и необработанная блокировка `window.open` | `src/components/documents/usePdfDocument.ts`, `src/components/invoices/{InvoicesTab,InvoiceDetails}.tsx` | Открыто |
| `AUD-020` | **P2** | Orders & Invoices | Несогласованность `countInvoicesByOrder` vs `deleteOrder` для `cancelled` счетов; `PdfError("busy")` маппится в `invalid_request` | `src/lib/invoices/{http,repository}.ts`, `src/lib/orders.ts`, `src/components/AdminPanel.tsx` | Открыто |
| `AUD-021` | **P2** | Leads & Quiz UI | `LeadForm` и `QuizForm` не отличают HTTP `429 rate_limited` от общей ошибки | `src/components/LeadForm.tsx`, `src/components/QuizForm.tsx` | Открыто |
| `AUD-022` | **P2** | Security & Products | Ослабление CSRF при `same-site` / отсутствии `Origin` и отсутствие валидации URL `product.image` | `src/core/pdf/permissions.ts`, `src/lib/http.ts`, `src/app/api/products/**`, `src/components/ProductCover.tsx` | Устранено в ТЗ №1 |
| `AUD-023` | **P2** | Infrastructure | Отсутствие `SIGTERM`/`SIGINT` graceful shutdown, неполные бэкапы без PDF (исходно) и отсутствие CSP `script-src` | `src/lib/db.ts`, `scripts/backup-sqlite.mjs`, `next.config.ts` | Открыто (частично mitigated в ТЗ №0 для baseline-бэкапа) |
| `AUD-024` | **P2** | Cart UI | Тихое игнорирование ошибок синхронизации каталога в `CartProvider.refreshCatalog` | `src/components/CartProvider.tsx` | Открыто |
| `AUD-025` | **P2** | Invoices DB & Admin API | Неполный SQLite-триггер на откат статуса счёта в `draft` и отсутствие rate limit на CRM-мутациях | `scripts/lib/invoices-schema.mjs`, `src/app/api/{products,orders,leads,clients}/**` | Устранено в ТЗ №1 |
| `AUD-026` | **P3** | Localization (KK) | Неточная казахская локализация минорной единицы `RUB` («тиын») и необходимость вычитки KK | `src/lib/invoices/words.ts` | Открыто |
| `AUD-027` | **P3** | Tech Debt | Неиспользуемые экспорты/фасад (`aiym.ts`, `getClients`, `syncClientsFromOrders`, `convertFromKzt`) и `channel: "admin"` без UI | `src/lib/{aiym,clients,currency}.ts`, `src/core/ai/prompts/builder.ts`, `src/app/api/chat/route.ts` | Открыто |
| `AUD-028` | **P3** | Admin UI | Гонка `setTimeout` в `AdminPanel.notifyConflict` без `clearTimeout` | `src/components/AdminPanel.tsx` | Открыто |
| `AUD-029` | **P3** | Validation & Migration | Расхождение валидации телефонов между CRM и счетами; дрейф логики двух миграционных скриптов | `src/lib/phone.ts`, `src/lib/invoices/validators.ts`, `scripts/migrate-sqlite.mjs`, `src/lib/legacy-migration.ts` | Открыто |
| `AUD-030` | **P3** | Config & Env | Ленивая проверка обязательных секретов только при запросе; `NEXT_PUBLIC_TELEGRAM_USERNAME` отсутствует в шаблонном конфиге | `src/lib/admin-auth.ts`, `src/lib/cart-order.ts`, `.env.example` | Частично (документировано в `.env.example`; startup-проверка открыта) |
| `AUD-031` | **P3** | Security / IDs | Использование `Math.random()` вместо `crypto.randomUUID()` для ID сущностей и клиентских ключей идемпотентности | `src/lib/{orders,leads,products}.ts`, `src/components/{CheckoutModal,LeadForm,QuizForm,ChatWidget}.tsx` | Устранено в ТЗ №1 |

---

## 7. Критерии приёмки ТЗ №0

- **Исходное состояние проекта можно восстановить:** локальный Git baseline commit + полная резервная копия БД в `data/backups/stage-00-baseline-2026-11-30T14-04-45-902Z/`.
- **Рабочая БД не изменена:** `data/turan.db` (`114 688` байт, SHA-256 `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`) и `data/turan.db-wal` не модифицированы.
- **Секреты и данные клиентов не попали в Git:** `.env.local`, `data/*`, `audit/`, `.backups/` исключены через `.gitignore`, секрет-скан и ПДн-скан всех 207 индексируемых файлов чисты.
- **Тесты не имеют доступа к production:** `tests/setup-isolation.ts` и `tests/invoices/helpers.ts` блокируют пути в `data/`, очищают ключи интеграций и блокируют немокированные внешние запросы `fetch`.
- **Резервная копия успешно восстановлена:** проверка в отдельной временной директории прошла (`PRAGMA integrity_check = ok`, `PRAGMA foreign_key_check = 0`, SHA-256 и счётчики 13 таблиц совпали).
- **Зафиксированы исходные результаты (93 теста) и текущее состояние (118 тестов), `tsc`, `eslint`, `next build`.**
- **Создан реестр всех 31 проблемы аудита и `STAGE_00_REPORT.md`.**
