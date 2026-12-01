# Новые находки, регрессии и остаточные риски (NEW_FINDINGS)

**Дата независимого аудита:** 2026-11-30  
**Источник:** Прямой аудит исходного кода, миграций, конфигурации `.env.local`, рабочей БД `data/turan.db`, артефактов сборки `.next/routes-manifest.json`, `npm audit` и тестовых наборов после завершения этапов 0–8.

---

## Сводка новых находок

| ID | Критичность | Модуль | Краткое описание |
|---|---|---|---|
| `NEW-001` | **P1 — Высокая** | Invoices UI (`InvoiceDetails.tsx`, `api.ts`) | На бэкенде реализованы возврат/сторно (`invoices_v3`), но в админ-UI полностью отсутствуют и форма оформления корректировки, и отображение списка `adjustments`. |
| `NEW-002` | **P1 — Высокая** | Invoices UI (`InvoiceDetails.tsx`) | При повреждении/утере PDF (`integrityError: "requires_repair"`) кнопка «Сформировать PDF» вызывает `/issue` вместо `/pdf/repair` — восстановление PDF из UI не работает. |
| `NEW-003` | **P0 — Критическая** *(блокер окружения + баг readiness)* | `data/turan.db` + `health.ts` (`/api/health/ready`) | Рабочая БД `data/turan.db` не мигрирована (отсутствуют `auth_sessions_v1`, `invoices_v2`, `invoices_v3`, `integrations_outbox_v1`), реквизиты компании пусты, а `/api/health/ready` при этом ошибочно возвращает **`200 ready`** (не проверяет `missingCoreMigrations` и `workerStatus`). |
| `NEW-004` | **P1 — Высокая** | Observability / Security (`/api/health/ready`) | Публичный неаутентифицированный `GET /api/health/ready` запускает `evaluateAlerts: true` без rate-limit, позволяя внешним запросам инициировать запись и отправку системных алертов. |
| `NEW-005` | **P1 — Высокая** | Config / `.env.local` / `env.ts` / `admin-auth.ts` | В `.env.local` задан 9-символьный `ADMIN_PASSWORD` (не валидируется по длине в `env.ts`), не настроены `TRUST_PROXY_HEADERS`/`TRUST_CLOUDFLARE` (весь трафик без socket IP сливается в общий бакет `"unverified"`), не настроены Bitrix24/Telegram/Alert Webhook; в `admin-auth.ts` для dev сохранён fallback `"turan-dev-only"`, расходящийся с сообщением `env.ts`. |
| `NEW-006` | **P2 — Средняя** | Security Headers (`next.config.ts`, `csp.ts`) | `CSP_MODE=report-only` по умолчанию зашивается в `.next/routes-manifest.json` на этапе `next build`, а политика содержит `'unsafe-inline'` в `script-src` и `style-src`. |
| `NEW-007` | **P2 — Средняя** | Dependencies (`npm audit`) | В дереве зависимостей обнаружено **2 уязвимости** (`postcss <=8.5.22`, High `GHSA-6g55-p6wh-862q` / Moderate `GHSA-qx2v-qp2m-jg93`, через `next` / `@tailwindcss/postcss`). |
| `NEW-008` | **P2/P3 — Средняя/Низкая** | Observability / Tests / Infra | (a) 7 вызовов `console.*` в `admin-auth.ts`, `rate-limit.ts`, `http.ts` обходят JSON-логгер; (b) в E2E тесте 18 `expires_at` обновляется строкой вместо числа; (c) в `data/` остались старые `*.json`; (d) отсутствуют инфраструктурные манифесты (`Dockerfile`/proxy/cron) и внешняя репликация бэкапов; (e) `CartProvider.addItem` молча ограничивает повторное добавление одной позиции на `20` без показа `limitNotice`. |

---

## Детальное описание находок

### `NEW-001` — Отсутствие UI для оформления и просмотра корректировок оплат (`refund` / `storno`)
- **Критичность:** P1 — Высокая (связано с `AUD-013` → `PARTIALLY_FIXED`).
- **Где:** `src/components/invoices/InvoiceDetails.tsx`, `src/components/invoices/api.ts` vs `src/app/api/invoices/[id]/adjustments/route.ts`.
- **Факт:** В рамках ТЗ №5 были реализованы таблица `invoice_payment_adjustments` (`invoices_v3`), триггеры пересчёта `paid_minor` и API-эндпоинты `GET/POST /api/invoices/[id]/adjustments`. Однако в коде `src/components/invoices/` поиск по `adjustments`, `refund`, `storno` даёт **0 совпадений**.
- **Риск:**
  1. Администратор не может оформить возврат или сторнирование через веб-интерфейс `/admin`.
  2. Если корректировка проведена через API, в `InvoiceDetails.tsx` отображаются исходные платежи (`20 000 + 10 000`) и уменьшенный итог (`Оплачено: 25 000`), но сам факт и причина возврата (`-5 000`) в карточке счёта не видны — создаётся расхождение между списком платежей и суммой оплаты на экране.
- **Рекомендация:** Добавить метод `invoiceApi.addAdjustment` в `src/components/invoices/api.ts`, кнопку/диалог «Возврат / Сторно» с обязательным указанием `originalPaymentId`, суммы, даты, причины и предупреждением `accountingOnly`, а также таблицу «Корректировки платежей» в `InvoiceDetails.tsx`.

---

### `NEW-002` — Нерабочий путь восстановления повреждённого PDF счёта в UI (`InvoiceDetails.tsx`)
- **Критичность:** P1 — Высокая (связано с `AUD-011` → `PARTIALLY_FIXED`).
- **Где:** `src/components/invoices/InvoiceDetails.tsx:176-182, 313` vs `src/lib/invoices/issue.ts:275-283, 396`, `src/app/api/invoices/[id]/pdf/repair/route.ts`.
- **Факт:** Если выставленный PDF был ранее сохранён (`pdf_path` и `pdf_sha256` не `NULL`), но файл на диске пропал или повреждён, `ensureInvoicePdf()` корректно переводит `pdf_status = 'failed'` и при повторном вызове `/issue` отказывает с `integrityError: "requires_repair"`, требуя аудируемого восстановления через `POST /api/invoices/[id]/pdf/repair`. Однако `InvoiceDetails.tsx:176`:
  ```ts
  const onRetryPdf = () =>
    withBusy(async () => {
      const result = await invoiceApi.issue(invoiceId); // Всегда вызывает /issue, а не /pdf/repair!
      ...
  ```
  Не вызывает `/pdf/repair` и не запрашивает у администратора причину восстановления (`reason`).
- **Риск:** При реальной потере или повреждении файла в `invoice-docs/` кнопка «Сформировать PDF» в интерфейсе всегда возвращает `"PDF по-прежнему не удаётся сформировать."`, оставляя администратора заблокированным в UI.
- **Рекомендация:** Различать первичную ошибку генерации (`pdf_path === null` → `/issue`) и ошибку целостности (`pdf_path !== null` / `integrityError === "requires_repair"` → модальный запрос причины и вызов `/api/invoices/[id]/pdf/repair`).

---

### `NEW-003` — Немигрированная рабочая БД `data/turan.db` + ложный `200 ready` в `/api/health/ready`
- **Критичность:** **P0 — Критическая (блокер запуска на текущем окружении)**.
- **Где:** `data/turan.db`, `src/lib/observability/health.ts:692-697`, `src/app/api/health/ready/route.ts`.
- **Факты, проверенные напрямую:**
  1. На диске в `data/turan.db` применены только `invoices_v1` и `legacy_json_v1`. Отсутствуют: `auth_sessions_v1`, `invoices_v2`, `invoices_v3`, `integrations_outbox_v1`; реквизиты `company_settings` пустые (`legal_name = ''`, `bin = ''`, `iban = ''`).
  2. В `src/lib/observability/health.ts:692-697`:
     ```ts
     const ready =
       !shuttingDown &&
       dbReadable &&
       storageStatus !== "unhealthy" &&
       envReport.ok;
     ```
     Массив `missingCoreMigrations` вычисляется (строка 541), но **не включён в `ready`**! Также не проверяется `workerStatus === "unhealthy"`.
- **Последствие:** При запуске `next start` на текущей `data/turan.db` probe `GET /api/health/ready` ответит **`200 { status: "ready" }`**, хотя вход в админку (`/api/admin/login` → `503`), модули счетов (`/api/invoices/*` → `503`), приём заявок/заказов (`integration_outbox` отсутствует → `500`) **неработоспособны**! Классический ложный положительный readiness-сигнал для балансировщика/оркестратора.
- **Рекомендация:**
  1. Перед запуском выполнить полный цикл бэкапа и миграций БД (`db:backup`, `db:security:migrate`, `db:invoices:migrate`, `db:integrations:migrate`).
  2. В `health.ts` включить `missingCoreMigrations.length === 0` (и отсутствие нездорового worker при включённом `OUTBOX_WORKER_DISABLED !== "1"`) в условие `ready`.

---

### `NEW-004` — Публичный `GET /api/health/ready` запускает `evaluateAlerts: true` без rate-limit
- **Критичность:** P1 — Высокая.
- **Где:** `src/app/api/health/ready/route.ts:17` (`collectSystemHealthSnapshot({ evaluateAlerts: true })`).
- **Факт:** Endpoint `/api/health/ready` доступен без авторизации (что нормально для probe) и не ограничен rate-limit. При этом каждый `GET` вызывает `evaluateAlerts: true`, что при деградации БД/очереди/воркера/бэкапа вызывает `emitSystemAlert(...)`, отправляющий HTTP-запросы в `ALERT_WEBHOOK_URL` и Telegram, и модифицирует глобальное in-memory состояние алертов.
- **Рекомендация:** Перенести оценку и отправку алертов на фоновый интервал воркера / `GET /api/admin/system/health`, оставив `GET /api/health/ready` строго пассивной проверкой без побочных эффектов (side-effect free) либо защитить rate-лимитом.

---

### `NEW-005` — Риски текущей конфигурации `.env.local`, недостаточная валидация в `env.ts` и расхождение dev-fallback в `admin-auth.ts`
- **Критичность:** P1 — Высокая (операционная безопасность).
- **Где:** `.env.local`, `src/lib/observability/env.ts:72-102`, `src/lib/rate-limit.ts:350-427`, `src/lib/admin-auth.ts:50-75`.
- **Факты:**
  1. В `.env.local` `ADMIN_PASSWORD` имеет длину **9 символов**. `validateEnvironment()` в `env.ts` проверяет только наличие значения и отсутствие в списке `PLACEHOLDER_SECRETS`, но **не проверяет минимальную длину/сложность `ADMIN_PASSWORD`** (в отличие от `ADMIN_SESSION_SECRET >= 32`).
  2. В `.env.local` не заданы `TRUST_PROXY_HEADERS` / `TRUST_CLOUDFLARE` / `TRUSTED_PROXY_IPS`. Как документировано в `rate-limit.ts:427`, без socket IP (`request.ip` в Node `next start` равен `undefined`) все запросы падают в единый бакет `"unverified"`. При развёртывании за reverse proxy без этих флагов 10 неверных попыток входа с любого IP заблокируют `"unverified"` — то есть **блокировка входа администратора вернётся как эксплуатационный DoS**, а `env.ts` об этом не предупреждает.
  3. В `.env.local` не настроены `BITRIX24_WEBHOOK_URL`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `ALERT_WEBHOOK_URL`, `NEXT_PUBLIC_TELEGRAM_USERNAME`.
  4. `env.ts:81` в dev-режиме сообщает `"в development админ-вход заблокирован до настройки"`, но `admin-auth.ts:55,74` всё ещё возвращает дефолтные строки `"turan-dev-only"` и `"turan-dev-session-secret"` при `NODE_ENV !== "production"`.
- **Рекомендация:** Усилить `ADMIN_PASSWORD` (>= 16 случайных символов), добавить проверку длины `ADMIN_PASSWORD` и предупреждение о `TRUST_*` в `env.ts`, синхронизировать поведение `admin-auth.ts` в dev с описанием `env.ts`.

---

### `NEW-006` — Режим `CSP_MODE=report-only` запекается при `next build` и разрешает `'unsafe-inline'`
- **Критичность:** P2 — Средняя.
- **Где:** `next.config.ts:5`, `src/lib/observability/csp.ts:18-26`, `.next/routes-manifest.json`.
- **Факт:** Проверка скомпилированного `.next/routes-manifest.json` подтвердила, что `next.config.ts` фиксирует `Content-Security-Policy-Report-Only` (и `Content-Security-Policy: frame-ancestors 'self'`) во время сборки `next build`. Изменение `CSP_MODE=enforce` только в `.env` без пересборки не активирует полную CSP, а сама политика содержит `script-src 'self' 'unsafe-inline'` и `style-src 'self' 'unsafe-inline'` (компромисс Next.js 15 без nonce-middleware).
- **Рекомендация:** Собирать production-релиз с `CSP_MODE=enforce` после проверки CSP-отчётов на staging; в дальнейшем рассмотреть внедрение per-request CSP nonce через `src/middleware.ts`.

---

### `NEW-007` — Уязвимости зависимостей по результатам `npm audit`
- **Критичность:** P2 — Средняя.
- **Где:** `package.json` / `package-lock.json` (`next ^15.2.0` -> `15.5.29`, `postcss <=8.5.22`).
- **Факты (`npm audit --json`):**
  - Всего уязвимостей: **2** (`1 high`, `1 moderate`, `0 critical`).
  - `postcss` (`range: <=8.5.22`, транзитивно через `next` / `@tailwindcss/postcss`):
    - **High:** `GHSA-6g55-p6wh-862q` (CVSS 7.5 — Arbitrary file read via attacker-controlled `sourceMappingURL` in CSS comments).
    - **Moderate:** `GHSA-qx2v-qp2m-jg93` (CVSS 6.1 — XSS via unescaped `</style>` in CSS Stringify Output).
  - `npm audit` предлагает обновление `next@16.4.6` (major bump).
- **Оценка риска:** С учетом того, что приложение не компилирует произвольный пользовательский CSS в runtime (`postcss` используется только при сборке CSS и внутри Next.js runtime), реальная эксплуатируемость в runtime минимальна, но требование контроля зависимостей фиксируется.

---

### `NEW-008` — Неоднородности логирования, тестов, инфраструктуры и мелкие UX-нюансы
- **Критичность:** P2/P3 — Средняя/Низкая.
- **Перечень подтверждённых деталей:**
  1. **Обход JSON-логгера (`src/lib/admin-auth.ts:169,382,470`; `rate-limit.ts:421,486,586`; `http.ts:91`):** 7 вызовов пишут в `console.warn`/`console.error`/`console.info` неструктурированным текстом, без поля `module`/`requestId` централизованного `logger`.
  2. **Инфраструктурный вакуум в репозитории:** Нет `Dockerfile`, `docker-compose.yml`, `nginx.conf`, `systemd`/PM2 unit-файла и cron/timer скрипта для регулярного запуска `db:backup` / `db:backup:verify` + копирования за пределы сервера. Из-за SQLite + локального хранилища `invoice-docs/` архитектура строго ограничена одним экземпляром процесса (`single-node`).
  3. **Модель хранения бэкапов PDF (`scripts/backup-sqlite.mjs:140-192`):** БД сохраняется в версионированные файлы `turan-<timestamp>.db`, а папка `invoice-docs/` зеркалируется в один общий каталог `backups/invoice-docs` (что экономит место при content-addressed именах `<id>.<sha256>.pdf`, но делает `restore-verify` привязанным к текущему общему зеркалу).
  4. **Несоответствие типа в E2E тесте 18 (`tests/e2e/platform.spec.ts:737`):** Записывает строку `'2020-01-01T00:00:00.000Z'` в `INTEGER` столбец `expires_at` (тест проходит благодаря `!Number.isFinite(row.expires_at)` в `admin-auth.ts:318`, однако корректнее проверять числовую метку `0`).
  5. **Устаревшие JSON-файлы в `data/`:** `products.json`, `clients.json`, `orders.json`, `leads.json` всё ещё находятся рядом с `data/turan.db`. Хотя runtime-автоимпорт отключён, при случайном запуске `npm run db:import-legacy` файлы доступны; их стоит архивировать/переместить после релиза.
  6. **Ограничение повторного добавления в корзину (`CartProvider.tsx:228`):** Добавление уже лежащей в корзине услуги сверх `MAX_QTY_PER_ITEM` (`20`) тихо ограничивается на `20` без показа `limitNotice` (в отличие от лимита 30 разных позиций).
