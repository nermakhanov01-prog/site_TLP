# Отчёт по ТЗ №1: Security & Financial Integrity

**Статус:** Выполнено (код, миграции, автотесты, сборка и отчёт готовы; рабочая БД `data/turan.db` не изменялась)  
**Устранённые замечания аудита:** `AUD-002`, `AUD-003`, `AUD-004`, `AUD-022`, `AUD-025`, `AUD-031`  
**Дата:** 2026-11-30

---

> [!IMPORTANT]
> **Обязательное предупреждение о повторном входе администратора**
>
> После перехода на серверную модель административных сессий (`auth_sessions_v1` в SQLite) **все прежние cookie-сессии старого формата автоматически недействительны**. Хранилище работает по принципу **fail-closed**: пока миграция не применена, вход и доступ к `/admin` заблокированы (`503` при входе / отказ в доступе). После применения миграции администратору необходимо **выполнить повторный вход** с логином/паролем, а при необходимости принудительного завершения всех устройств использовать новую кнопку **«Выйти на всех устройствах»**.
>
> Рабочая база данных `data/turan.db` по условию ТЗ **не мигрировалась** (SHA-256 `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`, `npm run db:security:status` показывает ожидающие миграции `auth_sessions_v1, invoices_v2`). Перед деплоем выполните резервное копирование и примените миграцию:
> ```bash
> npm run db:backup
> npm run db:security:migrate
> ```

---

## 1. Rate Limiting, Trusted Proxy Chain и защита бюджета OpenAI (`AUD-002`, `AUD-025`)

### Что изменено
- **`src/lib/rate-limit.ts`**:
  - Полностью исключены `User-Agent` и `Accept-Language` из идентификации клиента (`anon-*` удалён).
  - Реализованы нормализация IPv4/IPv6 (включая `::ffff:a.b.c.d`), CIDR-матчинг (`parseTrustedProxyCidrs`, 4×32-битные маски для IPv6) и `resolveClientIdentity(request)` / `resolveClientIp(request)`.
  - Реализована проверка доверенной цепочки прокси:
    - При `TRUST_CLOUDFLARE=1`: проверяет доверенный прокси через `TRUSTED_PROXY_IPS` (если переменная задана) по `request.ip` / крайнему хопу `X-Forwarded-For`; при недоверенном источнике заголовок `CF-Connecting-IP` игнорируется.
    - При `TRUST_PROXY_HEADERS=1`: при заданном `TRUSTED_PROXY_IPS` проверяет, что непосредственный пир доверенный, и проходит `X-Forwarded-For` **справа налево**, отбрасывая только доверенные прокси-хопы и выбирая первый недоверенный клиентский IP. Без `TRUSTED_PROXY_IPS` используется `X-Real-IP` или крайний правый хоп `X-Forwarded-For` (никогда крайний левый, контролируемый клиентом).
    - При отключённых флагах доверия (`TRUST_CLOUDFLARE=0`, `TRUST_PROXY_HEADERS=0`) любые `X-Forwarded-For`, `X-Real-IP`, `CF-Connecting-IP` полностью игнорируются.
  - **Задокументированная fallback-стратегия при отсутствии достоверного IP**: при невозможности надёжно определить IP запрос попадает в общий бакет `"unverified"` (`source: "unverified", ip: null`) с однократным предупреждением `[security:proxy-untrusted]` в production-логах — смена `User-Agent` / `Accept-Language` или подделка заголовков больше не позволяют обойти лимиты.
  - **Устранена глобальная блокировка входа в админку**: удалён общий ключ `admin-login:global-fail`. Введены по-клиентские функции `checkAdminLoginGuard`, `recordAdminLoginFailure` и `resetAdminLoginFailures`:
    - Экспоненциальный backoff по клиентскому ключу: `[0, 0, 0, 5, 15, 45, 120, 300, 900]` сек.
    - Порог блокировки: 10 неудачных попыток за 15 минут только для атакующего клиента (легитимный администратор с другого IP не блокируется).
    - Структурированное логирование подозрительной активности без утечки пароля (`[security:admin_login_failed]`, `[security:suspicious_login_activity]`, `[security:admin_login_blocked]`).
- **`src/lib/http.ts`**:
  - Добавлен единый helper `enforceRateLimit(request, prefix, limit, windowMs)` с возвратом HTTP `429`, заголовком `Retry-After`, `Cache-Control: no-store` и структурированным логом `[security:rate_limit_exceeded]`.
- **Rate limiting распространён на все административные операции и чтения с приватными данными**:
  - `src/app/api/products/route.ts` (`GET ?all=1`: 120/мин, `POST`: 60/мин)
  - `src/app/api/products/[id]/route.ts` (`PUT`: 60/мин, `DELETE`: 60/мин)
  - `src/app/api/orders/route.ts` (`GET`: 120/мин)
  - `src/app/api/orders/[id]/route.ts` (`PATCH`: 60/мин, `DELETE`: 60/мин)
  - `src/app/api/leads/route.ts` (`GET`: 120/мин)
  - `src/app/api/leads/[id]/route.ts` (`PATCH`: 60/мин, `DELETE`: 60/мин)
  - `src/app/api/clients/route.ts` (`GET`: 120/мин)
  - `src/app/api/clients/[id]/route.ts` (`DELETE`: 60/мин)
  - `src/app/api/admin/login/route.ts` (`DELETE`: 30/мин) и `src/app/api/admin/sessions/revoke-all/route.ts` (`POST`: 20/мин)
- **Защита бюджета OpenAI (`src/app/api/chat/route.ts`)**:
  - Использует `resolveClientIdentity(request)` (исключён обход через `User-Agent`).
  - Добавлены многоуровневые лимиты платных LLM-вызовов с логом `[security:openai_budget_cap]` и переключением на бесплатный rule-based `fallback`:
    - `AI_HOURLY_LLM_LIMIT_PER_IP` (по умолчанию `60/ч` на клиента)
    - `AI_HOURLY_LLM_LIMIT` (по умолчанию `300/ч` глобально)
    - `AI_DAILY_LLM_LIMIT_PER_IP` (по умолчанию `300/д` на IP; для `"unverified"`-трафика ужесточён через `AI_DAILY_LLM_LIMIT_UNVERIFIED`, по умолчанию `100/д`)
    - `AI_DAILY_LLM_LIMIT` (по умолчанию `3000/д` глобально)
  - Повышение контекста чата до `channel: "admin"` дополнительно проверяет `rejectCrossOrigin(request) === null`.
- **`.env.example`**: задокументированы `TRUSTED_PROXY_IPS`, `ADMIN_SESSION_TTL_HOURS`, `AI_HOURLY_LLM_LIMIT`, `AI_HOURLY_LLM_LIMIT_PER_IP`, `AI_DAILY_LLM_LIMIT_UNVERIFIED` и стратегия `"unverified"`.

---

## 2. Серверные административные сессии в SQLite (`AUD-003`)

### Что изменено
- **`src/lib/admin-auth.ts`**:
  - Полностью переработана аутентификация на серверный реестр сессий в SQLite (`admin_sessions` и `admin_auth_state`).
  - **Криптостойкие токены**: формат `v2.<uuid>.<secretPart>.<hmacSig>` (`crypto.randomUUID()` + `crypto.randomBytes(32)` + HMAC-SHA256 по `ADMIN_SESSION_SECRET`). В базе хранится только `SHA-256(token)` (`token_hash`), исходный токен в БД не сохраняется.
  - **Срок действия и очистка**: `ADMIN_SESSION_TTL_HOURS` (1–720 ч, по умолчанию 168 ч = 7 дней), проверка `expires_at > now` и регулярная очистка истёкших и старых отозванных сессий (`cleanupExpiredAdminSessions`).
  - **Серверный отзыв**:
    - Одной сессии (`revokeAdminSessionByToken`) — мгновенно выставляет `revoked_at` и `revoked_reason`.
    - Всех сессий (`revokeAllAdminSessions`) — помечает все активные записи и сдвигает монотонный барьер `min_valid_after_ms` в `admin_auth_state` (работает даже при совпадении миллисекунды с созданием сессии).
    - Автоматический отзыв при смене `ADMIN_PASSWORD`: сравнивается HMAC-SHA256-отпечаток пароля (`password_fingerprint`), при изменении вызывается `onAdminPasswordChanged()`, отзывающий все старые сессии.
  - **Безопасные cookie**: `httpOnly: true`, `sameSite: "strict"`, `path: "/"`, `secure: process.env.NODE_ENV === "production"`, `maxAge` в секундах (0 при очистке).
  - **Fail-closed при недоступности хранилища**:
    - `verifyAdminSessionToken` / `isAdminAuthenticated` возвращают `false` при отсутствии миграции `auth_sessions_v1`, отсутствии таблиц `admin_sessions`/`admin_auth_state`, ошибке SQLite или отсутствии `ADMIN_PASSWORD` / `ADMIN_SESSION_SECRET` в production.
    - `createAdminSession` выбрасывает `AdminSessionStorageError` / `AdminAuthConfigError` (API логина возвращает `503`).
- **`src/app/api/admin/login/route.ts` и `src/app/api/admin/sessions/revoke-all/route.ts`**:
  - `POST /api/admin/login` проверяет CSRF, по-клиентский backoff/rate-limit, пароль в constant-time, создаёт запись сессии в SQLite и обрабатывает ошибки конфигурации/хранилища кодом `503`.
  - `DELETE /api/admin/login` защищён `enforceRateLimit` и `rejectCrossOrigin`, отзывает текущую сессию (или все при `?all=1` для авторизованной сессии) и очищает cookie.
  - `POST /api/admin/sessions/revoke-all` защищён `enforceRateLimit`, `rejectCrossOrigin` и `isAdminAuthenticated`; отзывает все серверные сессии и очищает cookie.
- **`src/components/AdminPanel.tsx`**:
  - Добавлена кнопка **«Выйти на всех устройствах»** (`logoutAllDevices`), вызывающая `POST /api/admin/sessions/revoke-all`.
  - Улучшена обработка `429` (`Retry-After`), `503` (хранилище/конфигурация недоступны) и `400 invalid_image_url`.

---

## 3. Идемпотентность платежей (`AUD-004`)

### Что изменено
- **Схема БД (`invoices_v2`)**: в таблицу `invoice_payments` добавлены колонки `idempotency_key TEXT` и `request_hash TEXT` и частичный уникальный индекс `idx_invoice_payments_idempotency ON invoice_payments(invoice_id, idempotency_key) WHERE idempotency_key IS NOT NULL`. Действующие триггеры неизменности `trg_invoice_payments_no_update` и `trg_invoice_payments_no_delete` полностью сохранены.
- **`src/lib/invoices/input.ts`**: добавлены `parseIdempotencyKey` (`^[a-zA-Z0-9_.:-]{8,128}$`) и опциональное поле `idempotencyKey` в `parsePaymentInput`.
- **`src/lib/invoices/repository.ts`**:
  - Реализована атомарная функция `recordPayment(id, input)` внутри `withImmediateTransaction` (`BEGIN IMMEDIATE`; `addPayment` делегирует в `recordPayment` для обратной совместимости).
  - Вычисляет `SHA-256` от канонического кортежа параметров платежа `[invoiceId, amountMinor, paidAt, method, reference, note]`.
  - Проверяет сохранённый `(invoice_id, idempotency_key)` **до** проверки статуса счёта (`paid` / `partially_paid`): повторная отправка после сетевого сбоя даже последнего закрывающего платежа идемпотентно возвращает `{ invoice, replayed: true }` без ошибки и дублирования записи.
  - При совпадении ключа и расхождении `request_hash` выбрасывает `InvoiceError("conflict", 409, ...)`.
  - Для `updated_at` использует `nextMonotonicIso(row.updated_at)`.
- **`src/app/api/invoices/[id]/payments/route.ts`**:
  - Принимает ключ из заголовка `Idempotency-Key` (и/или `body.idempotencyKey`, отклоняя несовпадение кодом `400`).
  - Возвращает HTTP `200` с `replayed: true` при идемпотентном повторе и HTTP `201` при создании нового платежа.
- **`src/components/invoices/api.ts` и `src/components/invoices/PaymentDialog.tsx`**:
  - `idempotencyKeyRef` создаётся один раз через `generateSecureId("pay-")` на логическую операцию в `PaymentDialog` и **сохраняется** при повторных попытках после сетевой или `5xx`-ошибки.
  - При получении клиентской ошибки `4xx` (не `401`) и последующем изменении суммы/даты/метода/комментария ключ перегенерируется, чтобы исправленная операция не конфликтовала по старому ключу.
  - Добавлена мгновенная синхронная блокировка повторной отправки (`submittingRef = useRef(false)`) помимо состояния `saving` у кнопки.

---

## 4. Усиление безопасности (`AUD-022`, `AUD-025`, `AUD-031`)

- **CSRF-защита и защита logout (`src/core/pdf/permissions.ts`, `src/lib/http.ts`)**:
  - `assertSameOriginRequest` разрешает по `Sec-Fetch-Site` строго только `"same-origin"` (блокирует `"same-site"`, `"cross-site"`, `"none"`).
  - Проверяет `Origin` (включая соответствие схеме `x-forwarded-proto` при `TRUST_PROXY_HEADERS=1`) и `Referer` при отсутствии `Origin`.
  - Блокирует запросы, несущие `Cookie` или браузерные заголовки `sec-ch-ua` / `sec-fetch-mode` / `sec-fetch-dest`, если отсутствуют `Origin`/`Referer` и нет `Sec-Fetch-Site: same-origin` (сохраняя совместимость с прямыми server-to-server запросами без cookie).
  - Проверены все административные endpoints (`/api/admin/login`, `/api/admin/sessions/revoke-all`, `/api/products`, `/api/products/[id]`, `/api/orders`, `/api/orders/[id]`, `/api/leads`, `/api/leads/[id]`, `/api/clients`, `/api/clients/[id]`, `/api/invoices/**`, `/api/settings/company`, `/api/documents/pdf`): все мутации защищены `rejectCrossOrigin`, `enforceRateLimit` и `isAdminAuthenticated`.
- **Строгая валидация URL изображений (`src/lib/product-utils.ts`, `src/lib/products.ts`, `src/app/api/products/route.ts`, `src/app/api/products/[id]/route.ts`, `src/components/ProductCover.tsx`)**:
  - `validateProductImageUrl` и `isSafeProductImageUrl` допускают только `""`, безопасный относительный путь `/...` (без `//`, `..`, `\`, пробелов и управляющих символов) или `https://` без встроенных учётных данных (`username`/`password`).
  - Невалидные URL (`javascript:`, `data:`, `http://`, `//evil.com`, `/../secret` и т.п.) отклоняются с `400 invalid_image_url` в API, валидируются в слое репозитория и дополнительно проверяются перед рендером `<img src>` в `ProductCover.tsx`.
- **Усиление триггеров статусов счетов (`scripts/lib/security-schema.mjs`, `scripts/lib/invoices-schema.mjs`, `src/lib/invoices/http.ts`)**:
  - `trg_invoices_immutable_fields`: дополнительно запрещает откат из не-черновика обратно в `draft`.
  - `trg_invoices_status_transitions`: на уровне SQLite проверяет допустимый граф переходов (`draft -> draft|issued`, `issued -> issued|partially_paid|paid|cancelled`, `partially_paid -> partially_paid|paid`, `paid -> paid`, `cancelled -> cancelled`), монотонность и согласованность `paid_minor` относительно статуса и `SUM(invoice_payments.amount_minor)`.
  - `trg_invoice_payments_no_insert_invalid`: блокирует вставку платежа при неподходящем статусе счёта или переплате (`paid_minor + amount_minor > total_minor`).
  - `src/lib/invoices/http.ts` отображает нарушения SQLite-триггеров в HTTP `409 conflict`.
- **Криптостойкая генерация идентификаторов (`src/lib/id.ts`)**:
  - Создан изоморфный (browser + Node) CSPRNG-генератор `generateUuid()` / `generateSecureId(prefix)` на `globalThis.crypto.randomUUID()` с fallback на `crypto.getRandomValues()`.
  - Заменены все вызовы `Math.random()` в генерации ID:
    - `src/lib/orders.ts` (`o<uuid>`)
    - `src/lib/leads.ts` (`l<uuid>`)
    - `src/lib/products.ts` (`p<uuid>`)
    - `src/components/CheckoutModal.tsx` (`ord-<uuid>`)
    - `src/components/LeadForm.tsx` (`lead-<uuid>`)
    - `src/components/QuizForm.tsx` (`quiz-<uuid>`)
    - `src/components/ChatWidget.tsx` (`s-<uuid>`, `f-<uuid>`)
  - Сохранён формат существующих ID (`p1..p6`, `o1795...`, правило валидации `^[a-zA-Z0-9_-]{1,128}$`).

---

## 5. Версионированные миграции и проверка БД

### Реализованные миграции
- **`scripts/lib/security-schema.mjs` и `scripts/migrate-security.mjs`** (npm-скрипты `db:security:status`, `db:security:migrate`, `db:security:rollback`):
  - `auth_sessions_v1`: создаёт таблицы `admin_sessions`, индексы и таблицу `admin_auth_state`.
  - `invoices_v2`: добавляет `idempotency_key` и `request_hash` в `invoice_payments`, создаёт уникальный частичный индекс `idx_invoice_payments_idempotency`, обновляет триггер `trg_invoices_immutable_fields` и добавляет `trg_invoices_status_transitions` и `trg_invoice_payments_no_insert_invalid`.
- **`scripts/lib/invoices-schema.mjs`, `scripts/migrate-invoices.mjs`, `src/lib/invoices/schema.ts`**:
  - При установке с нуля применяют обе версии (`invoices_v1` и `invoices_v2`), при апгрейде с `v1` накатывают `invoices_v2`.
  - `assertInvoiceSchemaReady()` требует наличия и `invoices_v1`, и `invoices_v2`.
- **`scripts/migrate-sqlite.mjs`**: `--status` работает строго в режиме `readonly`, при миграции также применяет `auth_sessions_v1`.

### Результаты проверки миграций (в изолированной `/tmp`-директории)
1. **Новая пустая БД (`fresh.db`)**:
   - Применены миграции: `auth_sessions_v1`, `invoices_v1`, `invoices_v2`, `legacy_json_v1`.
   - Присутствуют все 9 триггеров: `trg_invoice_items_no_delete_issued`, `trg_invoice_items_no_insert_issued`, `trg_invoice_items_no_update_issued`, `trg_invoice_payments_no_delete`, `trg_invoice_payments_no_insert_invalid`, `trg_invoice_payments_no_update`, `trg_invoices_immutable_fields`, `trg_invoices_no_delete_issued`, `trg_invoices_status_transitions`.
   - `PRAGMA integrity_check`: `ok`.
2. **Изолированная копия рабочей БД (`data/turan.db` → `turan-copy.db`)**:
   - До миграции (`--status`): зафиксированы ожидающие миграции `auth_sessions_v1, invoices_v2`.
   - После `--apply`: автоматически создан и проверен бэкап, применены `auth_sessions_v1` и `invoices_v2`.
   - Повторный `--apply`: идемпотентно сообщил `All applicable security migrations are already applied.`
   - Все существующие строки сохранены без потерь: `clients: 4`, `company_settings: 1`, `invoice_events: 3`, `invoice_items: 3`, `invoice_number_counters: 0`, `invoice_payments: 0`, `invoices: 1`, `leads: 0`, `order_items: 8`, `orders: 6`, `products: 6`, `rate_limits: 1`.
   - `PRAGMA foreign_key_check`: `0` нарушений; `PRAGMA integrity_check`: `ok`.
3. **Рабочая БД `data/turan.db` не затронута**:
   - Дата модификации: `Nov 28 14:47`, размер `114688`, SHA-256 `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`.

---

## 6. Сводный список файлов

### Новые файлы
- `src/lib/id.ts` — изоморфные CSPRNG-хелперы (`generateUuid`, `generateSecureId`, `isValidIdempotencyKey`).
- `src/app/api/admin/sessions/revoke-all/route.ts` — endpoint массового отзыва административных сессий.
- `scripts/lib/security-schema.mjs` — SQL-описания и функции миграции `auth_sessions_v1` и `invoices_v2`.
- `scripts/migrate-security.mjs` — CLI-мигратор (dry-run по умолчанию, backup + `--apply` + `--rollback`).
- `tests/security/rate-limit-and-proxy.test.ts` — тесты прокси-цепочки, исключения UA/Accept-Language, по-IP защиты входа и бюджета OpenAI, rate limit на админ-мутациях.
- `tests/security/admin-sessions.test.ts` — тесты серверных сессий SQLite, fail-closed, отзыва, смены пароля, TTL и CSRF.
- `tests/security/payment-idempotency-and-hardening.test.ts` — тесты идемпотентности платежей (повтор, конкурентность, 409-конфликт), триггеров БД, валидации URL картинок, CSPRNG ID и апгрейд-миграции `v1 -> v2`.
- `STAGE_01_REPORT.md` — текущий отчёт.

### Изменённые файлы
- `package.json`, `.env.example`
- `src/lib/rate-limit.ts`, `src/lib/http.ts`, `src/lib/admin-auth.ts`, `src/core/pdf/permissions.ts`
- `src/lib/product-utils.ts`, `src/lib/products.ts`, `src/lib/orders.ts`, `src/lib/leads.ts`
- `src/lib/invoices/schema.ts`, `src/lib/invoices/input.ts`, `src/lib/invoices/repository.ts`, `src/lib/invoices/http.ts`
- `src/app/api/admin/login/route.ts`, `src/app/api/chat/route.ts`, `src/app/api/invoices/[id]/payments/route.ts`
- `src/app/api/products/route.ts`, `src/app/api/products/[id]/route.ts`, `src/app/api/orders/route.ts`, `src/app/api/orders/[id]/route.ts`, `src/app/api/leads/route.ts`, `src/app/api/leads/[id]/route.ts`, `src/app/api/clients/route.ts`, `src/app/api/clients/[id]/route.ts`
- `src/components/AdminPanel.tsx`, `src/components/ProductCover.tsx`, `src/components/CheckoutModal.tsx`, `src/components/LeadForm.tsx`, `src/components/QuizForm.tsx`, `src/components/ChatWidget.tsx`, `src/components/invoices/api.ts`, `src/components/invoices/PaymentDialog.tsx`
- `scripts/lib/invoices-schema.mjs`, `scripts/migrate-invoices.mjs`, `scripts/migrate-sqlite.mjs`
- `tests/ai/core.test.ts`, `tests/invoices/lifecycle.test.ts`, `tests/orders/orders.test.ts` (добавлена инициализация `auth_sessions_v1` / обновлены ожидания с учётом новых проверок)

---

## 7. Верификация критериев приёмки и проверок

- **TypeScript (`npx tsc --noEmit --incremental false`)**: `0` ошибок.
- **ESLint (`npm run lint`)**: `0` предупреждений и ошибок (`✔ No ESLint warnings or errors`).
- **Production-сборка (`npm run build` на временной копии/БД в `/tmp`)**: успешная компиляция и генерация всех 28 страниц и маршрутов App Router.
- **Автотесты (`npm test`)**: **115/115** тестов пройдены, **31** test suite, **0** провалов (включая все 93 прежних теста и 22 новых security/idempotency теста).
- **Критерии приёмки**:
  - Смена `User-Agent` и `Accept-Language` не позволяет обходить лимиты (подтверждено тестами `rate-limit-and-proxy.test.ts`).
  - Массовые неудачные попытки входа с постороннего IP не блокируют легитимного администратора (подтверждено тестами `admin login protection without global DoS`).
  - Подделка `X-Forwarded-For` / `CF-Connecting-IP` при отключённых или несовпадающих настройках доверенного прокси игнорируется (подтверждено тестами).
  - Отозванная сессия немедленно перестаёт работать, так же как при «Выйти на всех устройствах» и смене `ADMIN_PASSWORD` (подтверждено тестами `admin-sessions.test.ts`).
  - Повторная регистрация платежа с одним `Idempotency-Key` и теми же параметрами (включая конкурентные запросы) создаёт ровно одну запись и возвращает `200`/`201` с одним состоянием (подтверждено тестами `payment-idempotency-and-hardening.test.ts`).
  - Повтор с тем же ключом и изменённой суммой или параметрами возвращает `409 conflict` (подтверждено тестами).
  - Недопустимые переходы статусов и ручная правка `paid_minor` блокируются триггерами SQLite (подтверждено тестами).
  - Все старые и новые тесты проходят (`115/115`).
