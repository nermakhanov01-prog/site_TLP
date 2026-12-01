# Отчёт по ТЗ №5: Financial & Document Engine Integrity

## Согласованные бизнес-правила

До реализации спорных архитектурных и предметных вопросов были согласованы следующие решения:
1. **Валюты (п. 2)**: фиктивные захардкоженные курсы (`510`, `5.5`, `550`) полностью удалены; суммы группируются строго раздельно по валютам (`KZT`, `USD`, `RUB`) без вымышленной конвертации; в магазине переключение валюты работает как фильтр позиций без пересчёта `≈`.
2. **Возвраты и сторнирование (п. 5)**: реализован append-only учётный механизм возвратов и сторнирования без удаления или изменения исходных платежей; частичный возврат переводит `paid` → `partially_paid`, полный возврат всех оплат (`paid_minor === 0`) возвращает счёт в `issued` (допуская повторную оплату или последующее явное аннулирование в `cancelled`); ответы API и код явно указывают, что регистрируется бухгалтерское/учётное событие, а не факт банковского возврата денег клиенту.
3. **Локализация RUB в казахских документах (п. 8)**: минорная единица `RUB` в казахском языке — **`копейка`** (например, `«Бес рубль 02 копейка»`).

---

## Выполненные изменения

### 1. Мультивалютные счета (`createDraftsFromOrder`)
- `src/lib/invoices/repository.ts`:
  - `createDraftsFromOrder(orderId, locale)` полностью переписан в рамках **единой транзакции `withImmediateTransaction`** (чтение заказа, позиций, настроек компании, типов товаров, валидация и вставка всех черновиков по валютам). При ошибке по любой позиции или валюте откатывается вся операция целиком — частичных черновиков в БД не остаётся.
  - Применена согласованная валидация всех текстовых полей через `safeText(...)` (`customer.name`, `customer.phone` + `validatePhoneLoose`, `items[i].name`, `items[i].unit`, `purpose`, `terms`), проверка `qtyMilli <= MAX_QTY_MILLI` и лимита `MAX_INVOICE_ITEMS` на каждую валютную группу.
  - Выделен общий транзакционный helper `insertDraftTx(...)` для `createDraft` и `createDraftsFromOrder`.

### 2. Валюты и устранение фиктивных курсов
- `src/lib/currency.ts`:
  - Удалены захардкоженные курсы `KZT_PER_UNIT` (`USD: 510`, `RUB: 5.5`) и функции конвертации `toKzt`, `convertCurrency`, `convertFromKzt`.
  - Реализованы точные целочисленные функции на базе `majorToMinor` и `BigInt`: `groupMonetaryLinesByCurrency`, `sumSingleCurrencyLines`, `formatMinorCurrency`.
  - `sumMonetaryLines` при разных валютах возвращает `{ mixed: true, total: 0, byCurrency }` без сложения несовместимых валют; `formatDisplayPrice` форматирует цены в их исходной валюте без вымышленной конвертации.
- `src/lib/clients.ts` и `src/components/AdminPanel.tsx`:
  - Удалена конвертация трат клиента в KZT; добавлены `spentByCurrency: CurrencyBucketTotal[]` и `mixedCurrency: boolean`, рассчитываемые на `BigInt`. В CRM суммы по мультивалютной истории клиента отображаются раздельно по валютам.
- `src/components/ShopCatalog.tsx`, `src/components/ProductCard.tsx`, `src/lib/i18n.ts`:
  - Убрана фиктивная конвертация цен (`≈`), заменена на фильтрацию по валюте.
- `src/lib/legacy-migration.ts` и `scripts/migrate-sqlite.mjs`:
  - Удалена таблица фиктивных курсов `FX_TO_KZT` (`5.5`, `510`, `550`); исторические документы и заказы больше не пересчитываются задним числом.
- `src/core/pdf/dictionary.ts`:
  - Обновлены примечания `mixedCurrencyNote` (`ru` / `kk`) для явного указания раздельной группировки сумм по валютам без конвертации.

### 3. Генерация, целостность и безопасное восстановление PDF счетов
- `src/app/api/invoices/[id]/issue/route.ts`:
  - Устранён повторный вызов `ensureInvoicePdf(id)` (он уже выполняется внутри `issueInvoice`).
- `src/lib/invoices/storage.ts`:
  - Добавлена `verifyStoredPdf(relPath, expectedSha256)` — проверка корректности пути, наличия файла, непустоты и совпадения SHA-256.
  - Усилена `saveInvoicePdf`: цикл полной записи буфера (`writeBufferFully`), `fsyncSync`, атомарный `renameSync`, гарантированное закрытие дескриптора и удаление `.tmp` при любой ошибке (исключение частично созданных временных файлов), проверка SHA-256 уже существующего файла перед переиспользованием и верификация после записи.
- `src/lib/invoices/issue.ts`:
  - Добавлена защита от конкурентной генерации в рамках процесса (`inFlightPdfOps` по ключу `${resolveDbPath()}::${id}`).
  - При `pdf_status === 'ready'` `ensureInvoicePdf` проверяет и наличие файла, и его SHA-256 через `verifyStoredPdf`. При повреждении или утрате файла выставленного счёта документ **не подменяется незаметно**: статус переводится в `'failed'`, сохраняются прежние метаданные, записывается событие `pdf_integrity_failed` и возвращается диагностика `integrityError`.
  - Добавлена явная аудируемая процедура восстановления `repairInvoicePdf(id, { reason, adminActor, ifUpdatedAt })` и endpoint `POST /api/invoices/[id]/pdf/repair`: перегенерация строго из неизменяемого `snapshot_json` (с сохранением номера, дат, реквизитов, сумм и всей истории событий) с записью события `pdf_repaired` (старый/новый SHA-256, администратор, причина).
- `src/lib/invoices/schema.ts`:
  - Кэш готовности схемы переведён с `Set<string>` (по пути файла) на `WeakMap<Database.Database, boolean>` (по живому экземпляру соединения SQLite), что полностью устраняет устаревание кэша при закрытии/пересоздании БД по тому же пути.

### 4. Конкурентные изменения (Optimistic Locking и `nextMonotonicIso`)
- `nextMonotonicIso()` и условное обновление `WHERE ... AND updated_at = ?` с проверкой `info.changes === 1` (иначе `409 conflict`) применены во всех мутациях:
  - `src/lib/invoices/repository.ts`: `updateDraft`, `recordPayment`, `recordPaymentAdjustment`, `cancelInvoice`;
  - `src/lib/invoices/issue.ts`: `freezeAndNumber`, `ensureInvoicePdf`, `repairInvoicePdf`;
  - `src/lib/invoices/company.ts`: `updateCompanySettings`;
  - проверены и подтверждены `src/lib/orders.ts`, `src/lib/leads.ts`, `src/lib/products.ts`.
- В `src/lib/invoices/http.ts` добавлен `extractIfUpdatedAt(request, body)` (поддержка `ifUpdatedAt` в теле запроса и заголовка `If-Match`), подключённый во всех мутирующих маршрутах счетов и настроек компании (`/api/invoices/[id]`, `issue`, `cancel`, `payments`, `adjustments`, `pdf/repair`, `/api/settings/company`).

### 5. Возвраты и сторнирование без удаления исходных платежей (`invoices_v3`)
- `scripts/lib/invoices-schema.mjs` и `scripts/migrate-invoices.mjs`:
  - Добавлена версионированная миграция `invoices_v3` (безопасное обновление с `invoices_v2` с предварительным проверенным бэкапом и сохранением всех строк):
    - Append-only таблица `invoice_payment_adjustments` (`id`, `invoice_id`, `original_payment_id`, `kind IN ('refund', 'storno')`, `amount_minor > 0`, `reason`, `adjusted_at`, `admin_actor`, `idempotency_key`, `request_hash`, `created_at`).
    - Уникальный частичный индекс `(invoice_id, idempotency_key)`.
    - Триггеры неизменяемости (`trg_invoice_payment_adjustments_no_update`, `trg_invoice_payment_adjustments_no_delete` → `adjustment_immutable`).
    - Триггер контроля доступной суммы возврата по исходному платежу (`trg_invoice_payment_adjustments_validate` → `refund_exceeds_payment`).
    - Обновлённый триггер `trg_invoices_status_transitions`, проверяющий чистую оплату `SUM(invoice_payments) - SUM(invoice_payment_adjustments)` и разрешающий переходы `paid → partially_paid` и `paid / partially_paid → issued` при `paid_minor === 0`, при сохранении запрета на прямое аннулирование оплаченных счетов и любые несогласованные `UPDATE`.
- `src/lib/invoices/{types,input,repository,schema}.ts`, `src/lib/admin-auth.ts` и `src/app/api/invoices/[id]/adjustments/route.ts`:
  - Реализованы `parsePaymentAdjustmentInput`, `recordPaymentAdjustment`, `resolveAdminActor` и REST-маршруты `GET/POST /api/invoices/[id]/adjustments`.
  - Поддержаны идемпотентность (`Idempotency-Key` + `requestHash`, повтор → `200 replayed: true`, конфликт параметров → `409`), контроль доступной суммы по `originalPaymentId`, оптимистическая блокировка, запись событий `payment_refund` / `payment_storno` и явный флаг `accountingOnly: true` с уведомлением `ACCOUNTING_ADJUSTMENT_NOTICE` (подчёркивающим, что система регистрирует учётное событие и не подтверждает фактический банковский возврат).

### 6. Строгая валидация заказов
- `src/app/api/orders/route.ts` и `src/lib/orders.ts`:
  - Устранена молчаливая подмена некорректного `qty` (`Number(obj.qty) || 1`, `Math.min/Math.max`).
  - Нецелые, нулевые, отрицательные, нечисловые (`NaN`/`Infinity`/строки) значения `qty` отклоняются ошибкой `invalid_qty` (HTTP 400); превышение `MAX_QTY_PER_ITEM` (в строке или после объединения дубликатов) — ошибкой `qty_limit_exceeded` (HTTP 400).
  - Объединение дубликатов по `productId` выполняется **до** проверки `MAX_ITEMS`; молчаливое обрезание `.slice(0, MAX_ITEMS)` удалено (`too_many_items` при `merged.size > MAX_ITEMS`).
  - `expectedTotal` валидируется строго (`invalid_expected_total` → 400 при некорректном значении) и сверяется с серверной суммой в точных целочисленных минорных единицах (`majorToMinor` + `BigInt` → `price_changed` 409 при расхождении).

### 7. Финансовые PDF (`orders-summary.provider.ts`, `quote.provider.ts`, `order.provider.ts`)
- `src/core/pdf/providers/orders-summary.provider.ts` и `src/core/pdf/templates/orders-summary.template.ts`:
  - Все расчёты переведены на целочисленные минорные единицы и `BigInt`.
  - Итоги активных и отменённых заказов группируются раздельно по валютам (`activeTotalsByCurrency`, `cancelledTotalsByCurrency`).
  - Для исторических заказов без строк в `order_items` используется сохранённый достоверный итог `order.total` и `order.currency` с флагом `missingItemDetails: true` и явной пометкой об отсутствии детализации позиций (вместо фиктивного `0`).
- `src/core/pdf/providers/quote.provider.ts` и `src/core/pdf/templates/quote.template.ts`:
  - Строгая проверка `qty`, расчёты через `BigInt` (`unitPriceMinor`, `lineTotalMinor`), раздельные итоги `totalsByCurrency`.
- `src/core/pdf/providers/order.provider.ts`:
  - Переведён на `BigInt` и корректное отображение исторических заказов без позиций.

### 8. Локализация
- `src/lib/invoices/words.ts`:
  - В `KK_CURRENCIES.RUB.minor` исправлено обозначение с `"тиын"` на `"копейка"`.

---

## Проверка и верификация

| Проверка | Результат |
|---|---|
| `npx tsc --noEmit --incremental false` | **0 ошибок** |
| `npm run lint` | **✔ No ESLint warnings or errors** |
| `npm test` (включая новый набор `tests/financial/integrity.test.ts` и обновлённые `orders.test.ts`, `words-validators.test.ts`) | **169 / 169 тестов пройдено (56 suites, 0 failed)** |
| Изолированный `npm run build` с временной БД в `/tmp` | **Успешно (exit code 0, 30/30 страниц)** |
| Поиск захардкоженных курсов (`KZT_PER_UNIT`, `FX_TO_KZT`, `convertCurrency`, `510`, `5.5`, `550`) в `src/` и `scripts/` | **Отсутствуют** (единственное `5.5` — PDF-отступ `margin` в `sections.ts`) |
| Целостность рабочей БД `data/turan.db` | **Не изменена** (`SHA-256: e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693`) |
| Целостность `data/turan.db-wal` | **Не изменена** (`SHA-256: 70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9`) |

> **Примечание для продакшн-развёртывания**: для активации таблицы `invoice_payment_adjustments` (`invoices_v3`) на рабочей БД потребуется явный запуск `node scripts/migrate-invoices.mjs --apply` после резервного копирования (сама рабочая БД в рамках выполнения ТЗ не изменялась).
