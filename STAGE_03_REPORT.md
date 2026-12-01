# Отчёт по этапу 3 (ТЗ №3): Unified Error Handling

**Дата завершения:** 30.11.2026  
**Статус:** Выполнено, проверено тестами, typecheck, ESLint и production-сборкой.

---

## 1. Backend — Единая архитектура обработки ошибок

### 1.1. Контракт ошибок и базовые модули
Созданы единые серверные модули обработки ошибок на основе существующего `runInvoiceRoute`:

- **`src/lib/api/errors.ts`**:
  - Класс `ApiError` и единая схема ответа `ApiErrorBody`:
    - `error` — машиночитаемый код ошибки;
    - `message` — безопасное локализованное сообщение (без внутренних деталей и stack trace);
    - `requestId` — уникальный идентификатор запроса (`req_<uuid>`), дублируется в заголовке `X-Request-Id`;
    - `retryable` — булев флаг допустимости безопасного повтора;
    - `fieldErrors` / `fields` — ошибки конкретных полей (если применимо);
    - `retryAfterSec` — интервал ожидания для `429`/`503` (дублируется в заголовке `Retry-After`);
    - `ok: false` — сохраняется для маршрутов с существующим `{ ok: boolean }` контрактом (`/api/lead`).
  - `toApiError(error)` — централизованный маппинг доменных (`InvoiceError`, `PdfError`, `MoneyError`, `AIValidationError`, `AdminAuthConfigError`, `AdminSessionStorageError`, `OutboxActionConflictError`, `OutboxNotMigratedError`) и системных ошибок (`SQLITE_BUSY`/`SQLITE_LOCKED` → `503`, `TimeoutError`/`AbortError`/`ETIMEDOUT` → `504`, `ECONNREFUSED`/`ECONNRESET`/`ENOTFOUND` → `502`, constraint/conflict → `409`, неизвестные исключения → `500 internal`).
  - Полная поддержка HTTP статусов **400, 401, 403, 404, 409, 413, 422, 429, 500, 502, 503, 504**.
  - **Ни при каких условиях клиенту не возвращаются `stack` или внутренние сообщения SQLite/Node.js.**
- **`src/lib/api/handler.ts`**:
  - Универсальный wrapper `runApiRoute(request, options, handler)`:
    - генерация `requestId` и проставление `X-Request-Id` + `Cache-Control: no-store`;
    - rate limiting с `429` + `Retry-After`;
    - проверка авторизации администратора (`401`);
    - CSRF-проверка для мутаций (`403`);
    - `beforeBody` hook (используется в `runInvoiceRoute` для `assertInvoiceSchemaReady()`);
    - потоковое чтение JSON с жёстким лимитом байт (`readBoundedJson` → `413` / `400`);
    - структурированное логирование `5xx` только по метаданным (`requestId`, `status`, `code`, `errorName`, `at`) без утечки ПДн.
- **`src/lib/invoices/http.ts`**, **`src/lib/invoices/errors.ts`**, **`src/lib/http.ts`**:
  - `runInvoiceRoute` переведён на делегирование в `runApiRoute`;
  - `invalidJsonResponse`, `rejectCrossOrigin`, `enforceRateLimit` приведены к `apiErrorResponse`.

### 1.2. Покрытие всех 27 API-маршрутов
Все 22 исходных + 5 новых API-маршрутов проверены и работают через `runApiRoute` / `runInvoiceRoute`:

1. `src/app/api/admin/login/route.ts` (`POST`, `DELETE`)
2. `src/app/api/admin/sessions/revoke-all/route.ts` (`POST`)
3. `src/app/api/admin/integrations/route.ts` (`GET`)
4. `src/app/api/admin/integrations/[id]/route.ts` (`GET`)
5. `src/app/api/admin/integrations/[id]/retry/route.ts` (`POST`)
6. `src/app/api/admin/integrations/process/route.ts` (`POST`)
7. `src/app/api/chat/route.ts` (`POST`)
8. `src/app/api/clients/route.ts` (`GET`)
9. `src/app/api/clients/[id]/route.ts` (`DELETE`)
10. `src/app/api/documents/pdf/route.ts` (`POST`)
11. `src/app/api/lead/route.ts` (`POST`)
12. `src/app/api/leads/route.ts` (`GET`)
13. `src/app/api/leads/[id]/route.ts` (`PATCH`, `DELETE`)
14. `src/app/api/orders/route.ts` (`GET`, `POST`)
15. `src/app/api/orders/[id]/route.ts` (`PATCH`, `DELETE`)
16. `src/app/api/products/route.ts` (`GET`, `POST`)
17. `src/app/api/products/[id]/route.ts` (`PUT`, `DELETE`)
18. `src/app/api/invoices/route.ts` (`GET`, `POST`)
19. `src/app/api/invoices/[id]/route.ts` (`GET`, `PUT`, `DELETE`)
20. `src/app/api/invoices/[id]/issue/route.ts` (`POST`)
21. `src/app/api/invoices/[id]/cancel/route.ts` (`POST`)
22. `src/app/api/invoices/[id]/duplicate/route.ts` (`POST`)
23. `src/app/api/invoices/[id]/payments/route.ts` (`POST`)
24. `src/app/api/invoices/[id]/pdf/route.ts` (`GET`)
25. `src/app/api/invoices/counts/route.ts` (`GET`)
26. `src/app/api/invoices/from-order/route.ts` (`POST`)
27. `src/app/api/settings/company/route.ts` (`GET`, `PUT`)

---

## 2. Frontend — Состояния, парсинг ошибок и Error Boundaries

- **`src/lib/api/client.ts`**:
  - Введена единая модель состояний `UiFetchStatus`:
    `"loading" | "success" | "empty" | "error" | "stale" | "unauthorized" | "forbidden" | "partial_failure"`.
  - Введены `ResourceState<T>`, `createInitialResourceState`, `reduceResourceSuccess`, `reduceResourceError` (сохраняет ранее загруженные данные как `stale` вместо обнуления).
  - Реализованы `parseApiErrorResponse`, `parseNetworkError`, `parseRetryAfterHeaderSec` (поддержка числовых секунд и HTTP-date), `localizedStatusMessage` (RU/KK), `formatErrorWithRequestId`.
- **Error Boundaries (перехват необработанных исключений на границах приложения)**:
  - `src/app/global-error.tsx` — глобальная граница на уровне корневого `<html>` с кнопкой повтора и возврата на главную;
  - `src/app/error.tsx` — корневая граница сегмента;
  - `src/app/(site)/[locale]/error.tsx` — локализованная (RU/KK) граница клиентской витрины с восстановлением (`reset`) и переходом на главную;
  - `src/app/(admin)/admin/error.tsx` — граница административной панели с восстановлением и перезагрузкой.

---

## 3. AdminPanel и модули админки

- **`src/components/AdminPanel.tsx`**:
  - Переведены списки `orders`, `leads`, `clients`, `products` на `ResourceState` — устранена подмена ошибок пустыми списками (пустое состояние «Пока нет …» показывается только при `status === "empty"`).
  - При ошибке повторной загрузки сохраняются предыдущие данные (включая суммы заказов и `totalSpent` клиентов) с явным предупреждением `stale` и кнопкой «Повторить».
  - Устранено обнуление `invoiceCounts` при сетевых ошибках (`catch` больше не вызывает `setInvoiceCounts({})`) — отображается баннер `partial_failure` с кнопкой повторной загрузки счётчиков.
  - Исправлена гонка таймера `notifyConflict`: используется `conflictTimerRef`, предыдущий `clearTimeout` очищается перед постановкой нового и при размонтировании, добавлена кнопка ручного закрытия.
  - Обработаны сетевые и серверные ошибки во всех операциях: `login` (401 не смешивается с 500/503/сетью, поддержан `429 Retry-After`), `logout`, `logoutAllDevices`, `saveProduct` (сохраняет поля формы при ошибке и при 409-конфликте), `removeProduct`, `changeOrderStatus`, `removeOrder`, `changeLeadStatus`, `removeLead`, `removeClient`.
- **`src/components/invoices/api.ts`**, **`InvoicesTab.tsx`**, **`InvoiceDetails.tsx`**, **`CompanySettingsPanel.tsx`**:
  - `InvoiceApiError` расширен `requestId`, `retryable`, `retryAfterSec`, `fieldErrors` и использует `parseApiErrorResponse`/`parseNetworkError`.
  - `<ModuleNotReady />` показывается строго при `503` с кодом `module_not_migrated`, а не при любом `503` (`busy` / временная недоступность).
  - В `InvoicesTab` разделены состояния `loading`, `empty`, `error`, `forbidden`, `stale` с сохранением загруженной таблицы и кнопкой «Повторить».
  - В `CompanySettingsPanel` и `InvoiceDetails` добавлены кнопки повтора при сбое загрузки.
- **`src/components/IntegrationsTab.tsx`**:
  - Разделены состояния `loading`, `success`, `empty`, `error`, `stale`, `forbidden`.
  - Добавлена полная обработка сетевых исключений (`try/catch`) в загрузке списка, истории попыток, действиях над задачами и запуске очереди; ранее загруженные метрики `summary` и список задач не затираются при временных сбоях обновления.

---

## 4. Формы (`LeadForm` и `QuizForm`)

- **`src/components/LeadForm.tsx`** и **`src/components/QuizForm.tsx`**:
  - Реализована отдельная обработка HTTP `429` с разбором `Retry-After` и обратным отсчётом до повторной отправки.
  - Все введённые поля (имя, телефон, комментарий, ответы квиза и текущий шаг) полностью сохраняются при любой ошибке; кнопка повторной отправки безопасна за счёт сохранения `idempotencyKey` до успешного ответа.
  - Отображаются `fieldErrors` и локализованные (RU/KK) причины ошибок.

---

## 5. Каталог и корзина

- **`src/components/CartProvider.tsx`**:
  - `refreshCatalog()` больше не глотает ошибки молча: возвращает `CatalogRefreshResult`, ведёт `catalogStatus` (`idle | loading | fresh | stale`) и `catalogError`.
- **`src/components/CartDrawer.tsx`** и **`src/app/(site)/[locale]/cart/page.tsx`**:
  - При `catalogStatus === "stale"` отображается явное предупреждение (RU/KK) о том, что актуальность цен не удалось проверить, с кнопкой повторной проверки цен.
- **`src/components/CheckoutModal.tsx`**:
  - При открытии модалки и **обязательно перед отправкой `POST /api/orders`** выполняется серверная проверка актуальной стоимости через `/api/products`; при недоступности каталога оформление блокируется с понятным предупреждением и кнопкой повтора.
  - Корректно обрабатываются `409` (изменившиеся цены/состав), `429` (`Retry-After`) и сетевые ошибки без потери введённых данных клиента.

---

## 6. PDF и согласование связанных счетов

- **Исправлен `PdfError("busy")`**:
  - В `src/lib/api/errors.ts` и `src/lib/invoices/errors.ts` ошибка `PdfError("busy")` маппится в **HTTP `503`**, `code: "busy"`, `retryable: true`, `Retry-After` (ранее ошибочно возвращался `400 invalid_request`).
- **Исправлен `usePdfDocument.print()` (`src/components/documents/usePdfDocument.ts`, `PdfDialog.tsx`, `src/core/pdf/dictionary.ts`)**:
  - `print()` дожидается фактической загрузки PDF в скрытом `iframe` (`onload` с защитой `onerror` и таймаутом 10 с) и только после вызова `iframe.contentWindow.print()` возвращает структурированный результат `{ status: "dialog_opened" | "popup_blocked" | "error", message, fallbackUrl? }`.
  - Тексты UI (RU/KK) честно сообщают, что открыт диалог печати браузера, и **не утверждают**, что физическая печать завершилась.
  - При невозможности печати через `iframe` выполняется fallback через `window.open`; если окно заблокировано браузером (`popup === null`), возвращается `popup_blocked` и в интерфейсе предлагаются прямые кнопки «Открыть в новой вкладке» и «Скачать PDF».
  - Аналогичная обработка блокировки всплывающего окна `window.open` добавлена в `InvoicesTab.openPdf` и `InvoiceDetails.onOpenPdf`.
- **Согласование подсчёта связанных счетов с удалением заказов**:
  - В `src/lib/invoices/repository.ts` функция `countInvoicesByOrder` теперь считает **все** связанные счета по `order_id` (включая `cancelled`), что точно соответствует ограничению `deleteOrder` (`SELECT 1 FROM invoices WHERE order_id = ? LIMIT 1`).
  - `GET /api/invoices/counts` возвращает `{ counts, activeCounts, cancelledCounts }`.
  - В `AdminPanel` на карточке заказа отображается «Счета по заказу: N» с пометкой `(аннулир.: K)` при наличии аннулированных счетов, а кнопка удаления визуально предупреждает о серверном ограничении `409 has_invoices`.

---

## 7. Верификация и сохранность рабочей БД

| Проверка | Команда | Результат |
|---|---|---|
| TypeScript | `npx tsc --noEmit --incremental false` | **0 ошибок** |
| ESLint | `npm run lint` | **✔ No ESLint warnings or errors** |
| Автотесты | `npm test` (включая новый `tests/errors/unified-error-handling.test.ts`) | **136 / 136 passed, 0 failed, 0 skipped** |
| Production build (на временной копии БД в `/tmp`) | `DATABASE_PATH="$TMP_DIR/turan.db" npm run build` | **Успешно (30/30 страниц + все 27 API-роутов)** |

### Контроль целостности `data/turan.db` (SHA-256)
- `data/turan.db`: `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693` (не изменялась)
- `data/turan.db-wal`: `70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9` (не изменялась)

---

## 8. Проверка критериев приёмки

- [x] Ошибка API не отображается как отсутствие данных.
- [x] Пользователь видит понятную локализованную причину сбоя (и `requestId` для диагностики).
- [x] Ошибка не приводит к бесконечной загрузке.
- [x] Формы не теряют введённые данные при ошибках и `429`.
- [x] Повтор операции безопасен (`retryable`, `Retry-After`, `idempotencyKey`).
- [x] Все 27 API-маршрутов имеют согласованный контракт ошибок без утечки stack trace.
- [x] Необработанные исключения перехватываются на границах `global-error.tsx`, `error.tsx`, `(site)/[locale]/error.tsx` и `(admin)/admin/error.tsx`.
