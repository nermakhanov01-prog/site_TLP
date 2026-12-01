# STAGE 04 REPORT — AI Engine Reliability (ТЗ №4)

Дата: 2026-11-30  
Статус: **Выполнено** (все критерии приёмки подтверждены автоматическими тестами, сборкой и проверкой целостности БД).

---

## 1. Честные режимы работы AI-консультанта

В рамках существующей модульной архитектуры `src/core/ai/` введена явная модель режимов работы (`AIMode`) и причин деградации (`AIDegradedReason`), полностью устраняющая скрытую подмену полноценного AI-ответа шаблонным автоответчиком:

- `ai_available` — полноценный ответ основного LLM-провайдера.
- `ai_unavailable` — внешний AI временно недоступен (отсутствует ключ, таймаут, `429`, `5xx`, некорректный ответ API). Возвращаются `isFallback: true`, `degradedReason` и явное локализованное уведомление `notice` (`ru`/`kk`).
- `autoresponder_limited` — ограниченный режим автоответчика (исчерпан дневной/часовой лимит AI или `insufficient_quota` от OpenAI).
- `document_analysis_unavailable` — приложены файлы/изображения, но AI недоступен или работает в ограниченном режиме. Содержимое файлов **не анализируется и не имитируется** — клиент получает прямое уведомление об этом.
- `document_processing_error` — ошибка обработки одного или нескольких приложенных файлов (`corrupt`, `encrypted`, `empty`, `too_large`, `unsupported`, `timeout`) с явным перечнем проблемных файлов и причин в `notice` и `documents[].error`.

Изменения:
- `src/core/ai/types.ts` — добавлены `AIMode`, `AIDegradedReason`, поля `mode`, `isFallback`, `degradedReason`, `notice` в `AIResponse`, `fallbackUsed`/`degradedReason`/`retryAfterSec` в `AIProviderGenerateOutput`, `turnId` в `AIRunRequest`/`AIContext`, `required` в `AIMiddleware`.
- `src/core/ai/providers/fallback.provider.ts` — удалена имитация полноценного AI («Я AI-консультант Turan Law Partners» заменено на честное обозначение ограниченного автоответчика на `ru` и `kk`); при наличии вложений всегда возвращается прямое сообщение о недоступности автоматического анализа файла.
- `src/core/ai/providers/index.ts` (`ProviderRouter`) — устранено скрытое переключение на `RuleFallbackProvider`: роутер фиксирует `fallbackUsed: true` и структурированную причину отказа (`degradedReason`), передавая их в `AIEngine`.
- `src/core/ai/engine.ts` — вычисляет честный `mode`, `isFallback`, `degradedReason` и локализованный `notice`.
- `src/app/api/chat/route.ts` — возвращает `mode`, `isFallback`, `degradedReason`, `notice` вместе с `reply`, `actions`, `provider`, `documents`.
- `src/components/ChatWidget.tsx`, `src/lib/i18n.ts` — отображение заметных бейджей режима и пояснений `notice` для всех деградированных режимов на русском и казахском языках.

---

## 2. Сохранность вложений и статусы сообщений (`ChatWidget`)

Создан тестируемый модуль переходов состояния `src/components/chat-state.ts` и обновлён `src/components/ChatWidget.tsx`:

- Введены статусы пользовательских сообщений: `sending`, `sent`, `failed`.
- При HTTP `429` (с поддержкой `Retry-After`), `5xx`, таймауте, сетевой ошибке или отмене запроса:
  - Прикреплённые файлы (включая PDF/DOCX data URL и изображения) **не удаляются** — сохраняются в `retryPayload`.
  - Текст сообщения **не теряется**.
  - Неотправленные (`sending` и `failed`) сообщения **исключены** из подтверждённой истории (`buildConfirmedHistory`) и не отправляются в `/api/chat`.
  - Кнопка **«Повторить»** (`retryMessage`) переводит исходное сообщение на месте (`failed → sending → sent`) с тем же `turnId` и `turnTimestampMs`, **без дублирования**.
  - Кнопка **«Вернуть в ввод»** (`restoreFailedDraft`) возвращает и текст, и все вложения обратно в поле ввода для редактирования.
  - После успешной отправки (`sent`) сырые байты PDF/DOCX очищаются из `retryPayload`, а извлечённый сервером текст сохраняется в `docs` для продолжения диалога.

---

## 3. Отмена запросов (`AbortSignal`)

Реализована сквозная обработка отмены во всех слоях:
- `src/core/ai/errors.ts` — введён `AIAbortError` (`name = "AbortError"`, `code = "client_aborted"`) и helper `isAbortError()`.
- `src/core/ai/documents/{types,text,pdf.extractor,docx.extractor,registry}.ts` — `AbortSignal` прокинут в `resolve()`, `extract()`, `withTimeout()` и постраничное чтение PDF.
- `src/core/ai/prompts/builder.ts` — проверка `signal?.aborted` перед каждым модулем промпта.
- `src/core/ai/providers/openai.provider.ts` — различает клиентскую отмену (`AIAbortError`) и внутренний таймаут (`AIProviderError("provider_timeout")`); задержка перед retry (`abortableSleep`) прерывается немедленно по `AbortSignal`, предотвращая повторный `fetch`.
- `src/core/ai/providers/index.ts` — при `AIAbortError` или `input.signal?.aborted` **немедленно пробрасывает отмену**, не переключаясь на `RuleFallbackProvider` и другие провайдеры.
- `src/core/ai/engine.ts` — проверяет `raw.signal?.aborted` до middleware, до извлечения документов, до сборки промпта, на каждом шаге цикла инструментов, перед вызовом tool calls, **перед финальным summary-вызовом** и перед `afterRun` middleware (устранён прежний баг, при котором после `break` запускалась генерация summary и fallback).
- `src/components/ChatWidget.tsx` — добавлена кнопка **«Отменить»** во время загрузки и безопасная отмена активного `AbortController` при размонтировании компонента.

---

## 4. Middleware и PromptBuilder (разделение на обязательные и необязательные)

Устранён fail-open для критических защитных модулей:
- `src/core/ai/errors.ts` — введены `AIGuardrailError` (HTTP `503`) и `AIChannelDisabledError` (HTTP `403`).
- `src/core/ai/middleware.ts`:
  - **Обязательные (`required: true`)**: `channelAccessMiddleware` (блокировка отключённых каналов), `inputNormalizationMiddleware`, `actionDedupeMiddleware` (фильтрация небезопасных `href`). Сбой любого обязательного middleware останавливает операцию (`AIGuardrailError`), запрос в LLM не отправляется.
  - **Необязательные (`required: false`)**: `plainTextReplyMiddleware`, `telemetryMiddleware`. Сбой логируется безопасно (без ПДн) и не роняет ответ.
- `src/core/ai/prompts/knowledge.ts` и `src/core/ai/prompts/builder.ts`:
  - **Обязательные (`required: true`)**: `personaPromptModule`, `legalGuardrailsModule`, `attachmentsGuidelinesModule`, `companyContactsModule`, `catalogSnapshotModule` (устранён скрытый `catch { return null; }` при ошибке БД каталога), `channelAndToolsModule` (`allowEmpty: true` при отсутствии tools).
  - Сбой или пустой вывод обязательного prompt-модуля выбрасывает `AIGuardrailError` и предотвращает отправку запроса в LLM без обязательных ограничений.

---

## 5. Внешний AI API, инструменты, частичные tool calls и идемпотентность

- `src/core/ai/providers/openai.provider.ts` — структурированная классификация ошибок в `AIProviderError`:
  - отсутствие/невалидность ключа (`api_key_missing`, `401`/`403`);
  - превышение квоты (`429 insufficient_quota` / `billing_hard_limit` → `budget_exceeded`, без бесполезного retry);
  - rate limit (`429` → `provider_rate_limited`, парсинг `Retry-After`, безопасный retry при наличии бюджета времени);
  - серверные ошибки (`5xx` → `provider_error`, 1 retry при наличии бюджета);
  - таймауты и исчерпание deadline (`provider_timeout`);
  - битый JSON, отсутствие `choices`/`message` или пустой ответ (`invalid_provider_response`).
- `src/core/ai/tools/lead.tool.ts` и `src/core/ai/tools/order.tool.ts`:
  - Идемпотентность усилена поддержкой `turnId` и `turnTimestampMs` в дополнение к 5-минутному окну `sessionId + phone` — повторная отправка того же сообщения после сбоя не создаёт дублей заявок и заказов.
  - Заявка и заказ считаются успешными (`submitted: true` / `created: true`) **только** после подтверждения сохранения в SQLite и наличия реального `leadId` / `orderId`. Ошибки хранилища перехватываются и возвращают явную инструкцию **не сообщать** клиенту об успехе.
- `src/core/ai/registry.ts`, `src/core/ai/engine.ts`, `src/core/ai/providers/fallback.provider.ts`:
  - Частично выполненные `toolCalls` отслеживаются по каждому вызову (`toolTraces` с `ok` и `error`, `degradedReason: "partial_tool_failure"`).
  - В `RuleFallbackProvider` recovery подтверждает **только** реально сохранённые заявки/заказы с непустым `leadId`/`orderId` и честно сообщает клиенту, если часть операций завершилась с ошибкой.
- `src/lib/api/errors.ts` — добавлен маппинг `AIChannelDisabledError` (403), `AIGuardrailError` (503), `AIAbortError` (499), `AIProviderError` (429/503/504) в единый безопасный API-контракт.

---

## 6. Безопасность документов и очистка диагностических логов

- Сохранены все существующие защиты:
  - Anti-SSRF (`isSafeRasterDataUrl`, `createDocumentDataUrlValidator`, блокировка `http://`, SVG и поддельных MIME).
  - Anti-zip-bomb (`assertSafeZip`: проверка EOCD, ZIP64, лимит 2000 записей и 40 МБ несжатых данных).
- Усилена обработка граничных файлов:
  - Пустые PDF (`numPages === 0`), 0-байтовые вложения, пустые текстовые файлы (`empty`), повреждённые файлы (`corrupt`), защищённые паролем PDF (`encrypted`), неподдерживаемые форматы (`unsupported`), превышение лимитов (`too_large`) и таймауты (`timeout`) возвращают явный код ошибки и предупреждение пользователю.
- Аудит логирования (`logSafeAIDiagnostic` в `src/core/ai/errors.ts`):
  - Из всех логов AI Engine (`middleware.ts`, `prompts/builder.ts`, `providers/index.ts`, `documents/registry.ts`, `registry.ts`, `tools/lead.tool.ts`, `tools/order.tool.ts`) убран вывод сырых объектов ошибок, текстов переписок, содержимого документов и API-ключей — пишутся только безопасные структурированные метаданные (`errorName`, `code`, `status`, `degradedReason`).

---

## 7. Аудит неиспользуемых каналов

1. **`channel: "admin"`**:
   - Проверен весь репозиторий: административный AI-интерфейс в UI отсутствует; ранее `POST /api/chat` допускал повышение до `channel: "admin"` с обходом per-IP бюджета.
   - Без реализации нового админ-UI канал безопасно **отключён fail-closed**:
     - на уровне `AIEngine` — обязательный `channelAccessMiddleware` отклоняет `channel: "admin"` исключением `AIChannelDisabledError`;
     - на уровне HTTP `POST /api/chat` — явный запрос `channel: "admin"` получает HTTP `403` (`error: "channel_disabled"`).
2. **Legacy-фасад `src/lib/aiym.ts`**:
   - Проверен весь репозиторий (`Grep`): ни один файл приложения или тестов не импортирует `@/lib/aiym`.
   - Файл и его экспорты помечены `@deprecated` с явным указанием использовать `@/core/ai` напрямую; обратная совместимость сигнатур сохранена без добавления нового функционала.

---

## 8. Верификация и критерии приёмки

| Проверка | Результат |
| --- | --- |
| `npx tsc --noEmit --incremental false` | **0 ошибок** |
| `npm run lint` | **0 ошибок, 0 предупреждений** |
| `npm test` (включая новый `tests/ai/reliability.test.ts`) | **153 / 153 тестов пройдено (49 сьютов, 0 провалов)** |
| Изолированный `npm run build` (`DATABASE_PATH` в `/tmp`) | **Успешно (30/30 статических страниц + API routes)** |
| Целостность `data/turan.db` (SHA-256) | `e7b20a91dbac5a04ca5a4bbd3b971e2e173603ed6034b69f4e246e2898a68693` (без изменений) |
| Целостность `data/turan.db-wal` (SHA-256) | `70da886f2e3d37e804576b69a9d22ae9085c39e09602a1d02846a14b80034db9` (без изменений) |

### Чек-лист критериев приёмки ТЗ №4
- [x] При отключении OpenAI нет имитации полноценного AI-ответа (`mode: "ai_unavailable"`, `isFallback: true`, явный `notice`, честные тексты автоответчика).
- [x] При ошибке анализа/обработки документа пользователь получает явное предупреждение (`mode: "document_processing_error"` / `"document_analysis_unavailable"` + `notice` + бейдж в `ChatWidget`).
- [x] Вложения и текст сохраняются при `429`/5xx/таймауте/сетевой ошибке/отмене, неотправленные сообщения не попадают в подтверждённую историю, повторная отправка выполняется без дублирования (`sending | sent | failed`).
- [x] Отменённый через `AbortSignal` запрос немедленно прекращает работу и не запускает fallback, summary или повторный `fetch`.
- [x] Ошибка обязательного middleware или обязательного prompt-модуля (guardrails/каталог/доступ) останавливает выполнение (`AIGuardrailError`), без fail-open.
- [x] Существующие сценарии консультаций на русском (`ru`) и казахском (`kk`) языках полностью сохранены.
