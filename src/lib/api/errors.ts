import { randomUUID } from "node:crypto";
import {
  AIAbortError,
  AIChannelDisabledError,
  AIGuardrailError,
  AIProviderError,
  AIValidationError,
} from "@/core/ai";
import { isPdfError } from "@/core/pdf/errors";
import {
  AdminAuthConfigError,
  AdminSessionStorageError,
} from "@/lib/admin-auth";
import {
  OutboxActionConflictError,
  OutboxNotMigratedError,
} from "@/lib/integrations/outbox";
import { isInvoiceError } from "@/lib/invoices/errors";
import { MoneyError } from "@/lib/invoices/money";

export type ApiFieldErrors = Record<string, string>;

export type ApiErrorBody = {
  error: string;
  message: string;
  requestId: string;
  retryable: boolean;
  fieldErrors?: ApiFieldErrors;
  fields?: string[];
  retryAfterSec?: number;
  ok?: false;
};

export type ApiErrorOptions = {
  retryable?: boolean;
  fieldErrors?: ApiFieldErrors;
  fields?: string[];
  retryAfterSec?: number;
  cause?: unknown;
};

export function defaultRetryableForStatus(status: number): boolean {
  return (
    status === 429 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504
  );
}

export function defaultPublicMessageForStatus(status: number): string {
  switch (status) {
    case 400:
      return "Некорректные данные запроса.";
    case 401:
      return "Требуется авторизация администратора.";
    case 403:
      return "Доступ к операции запрещён.";
    case 404:
      return "Запрашиваемая запись не найдена.";
    case 409:
      return "Конфликт данных. Обновите страницу и повторите попытку.";
    case 413:
      return "Размер запроса превышает допустимый лимит.";
    case 422:
      return "Данные не прошли проверку валидации.";
    case 429:
      return "Слишком много запросов. Повторите попытку позже.";
    case 502:
      return "Внешний сервис временно вернул некорректный ответ.";
    case 503:
      return "Сервис временно недоступен. Повторите попытку позже.";
    case 504:
      return "Превышено время ожидания ответа сервера.";
    default:
      return "Внутренняя ошибка сервера.";
  }
}

export function fieldsToFieldErrors(
  fields: string[] | undefined,
  fallbackMessage = "Проверьте корректность значения"
): ApiFieldErrors | undefined {
  if (!fields || fields.length === 0) return undefined;
  const out: ApiFieldErrors = {};
  for (const field of fields) {
    const clean = String(field || "").trim();
    if (clean) out[clean] = fallbackMessage;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly publicMessage: string;
  readonly retryable: boolean;
  readonly fieldErrors?: ApiFieldErrors;
  readonly fields?: string[];
  readonly retryAfterSec?: number;

  constructor(
    code: string,
    status: number,
    publicMessage?: string,
    options?: ApiErrorOptions
  ) {
    const message = publicMessage || defaultPublicMessageForStatus(status);
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.publicMessage = message;
    this.retryable = options?.retryable ?? defaultRetryableForStatus(status);
    this.fieldErrors =
      options?.fieldErrors ?? fieldsToFieldErrors(options?.fields, message);
    this.fields =
      options?.fields ??
      (options?.fieldErrors ? Object.keys(options.fieldErrors) : undefined);
    this.retryAfterSec =
      options?.retryAfterSec !== undefined && options.retryAfterSec > 0
        ? Math.ceil(options.retryAfterSec)
        : undefined;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

export function generateRequestId(): string {
  return `req_${randomUUID()}`;
}

/**
 * Maps any domain, validation, SQLite, PDF, Invoice, Outbox, Auth, or unexpected runtime error
 * into a safe `ApiError` with explicit HTTP status, code, retryable flag, and zero stack traces.
 */
export function toApiError(error: unknown): ApiError {
  if (isApiError(error)) return error;

  if (isInvoiceError(error)) {
    return new ApiError(error.code, error.status, error.publicMessage, {
      fields: error.fields,
      fieldErrors: fieldsToFieldErrors(error.fields, error.publicMessage),
      retryAfterSec: error.retryAfterSec,
      retryable:
        error.code === "busy" || defaultRetryableForStatus(error.status),
    });
  }

  if (isPdfError(error)) {
    if (error.code === "busy") {
      return new ApiError("busy", error.status || 503, error.publicMessage, {
        retryable: true,
        retryAfterSec: error.retryAfterSec ?? 2,
      });
    }
    if (error.code === "rate_limited") {
      return new ApiError("rate_limited", 429, error.publicMessage, {
        retryable: true,
        retryAfterSec: error.retryAfterSec,
      });
    }
    return new ApiError(error.code, error.status, error.publicMessage, {
      retryable:
        error.code === "render_failed" ||
        defaultRetryableForStatus(error.status),
      retryAfterSec: error.retryAfterSec,
    });
  }

  if (error instanceof OutboxNotMigratedError) {
    return new ApiError(error.code, error.status, error.message, {
      retryable: true,
    });
  }

  if (error instanceof OutboxActionConflictError) {
    return new ApiError(error.code, error.status, error.message, {
      retryable: defaultRetryableForStatus(error.status),
    });
  }

  if (
    error instanceof AdminAuthConfigError ||
    error instanceof AdminSessionStorageError
  ) {
    return new ApiError(
      error.code,
      503,
      "Сервис авторизации временно недоступен или не настроен.",
      { retryable: true }
    );
  }

  if (error instanceof AIChannelDisabledError) {
    return new ApiError(
      "channel_disabled",
      403,
      "Запрошенный AI-канал отключён.",
      { retryable: false }
    );
  }

  if (error instanceof AIGuardrailError) {
    return new ApiError(
      "ai_guardrail_unavailable",
      error.status || 503,
      "AI-консультант временно недоступен из-за сбоя обязательной проверки безопасности.",
      { retryable: true }
    );
  }

  if (error instanceof AIAbortError) {
    return new ApiError(
      "request_aborted",
      499,
      "Запрос был отменён.",
      { retryable: true }
    );
  }

  if (error instanceof AIProviderError) {
    if (error.code === "provider_rate_limited") {
      return new ApiError(
        "rate_limited",
        429,
        "Внешний AI-сервис временно ограничил число запросов. Повторите позже.",
        { retryable: true, retryAfterSec: error.retryAfterSec }
      );
    }
    if (error.code === "provider_timeout") {
      return new ApiError(
        "gateway_timeout",
        504,
        "Превышено время ожидания ответа от AI-сервиса.",
        { retryable: true }
      );
    }
    return new ApiError(
      error.code,
      503,
      "AI-сервис временно недоступен. Повторите попытку позже.",
      { retryable: error.retryable }
    );
  }

  if (error instanceof AIValidationError) {
    return new ApiError(
      "invalid_message",
      400,
      "Некорректный текст сообщения или вложение.",
      {
        fieldErrors: { message: "Проверьте текст сообщения и размер вложений." },
      }
    );
  }

  if (error instanceof MoneyError) {
    return new ApiError("invalid_request", 400, error.message, {
      retryable: false,
    });
  }

  if (error instanceof Error) {
    if (error.name === "InvalidJsonError" || error.message === "invalid_json") {
      return new ApiError("invalid_json", 400, "Некорректный формат JSON.");
    }

    if (error.name === "TimeoutError" || error.name === "AbortError") {
      return new ApiError(
        "gateway_timeout",
        504,
        "Превышено время ожидания обработки запроса.",
        { retryable: true }
      );
    }

    const errCode = (error as { code?: string }).code || "";
    if (
      errCode === "SQLITE_BUSY" ||
      errCode === "SQLITE_BUSY_SNAPSHOT" ||
      errCode === "SQLITE_LOCKED"
    ) {
      return new ApiError(
        "service_busy",
        503,
        "База данных временно занята. Повторите запрос через пару секунд.",
        { retryable: true, retryAfterSec: 2 }
      );
    }

    if (errCode === "ETIMEDOUT") {
      return new ApiError(
        "gateway_timeout",
        504,
        "Превышено время ожидания ответа внешнего сервиса.",
        { retryable: true }
      );
    }

    if (
      errCode === "ECONNREFUSED" ||
      errCode === "ECONNRESET" ||
      errCode === "ENOTFOUND"
    ) {
      return new ApiError(
        "bad_gateway",
        502,
        "Не удалось связаться с внешним сервисом.",
        { retryable: true }
      );
    }

    const message = error.message || "";
    if (
      message.includes("invoice_immutable") ||
      message.includes("payment_immutable") ||
      message.includes("invalid_status_transition") ||
      message.includes("invoice_not_payable")
    ) {
      return new ApiError(
        "conflict",
        409,
        "Недопустимая операция со счётом или его статусом."
      );
    }
    if (message.includes("UNIQUE constraint failed")) {
      return new ApiError(
        "conflict",
        409,
        "Конфликт данных. Обновите страницу и повторите операцию."
      );
    }
  }

  return new ApiError("internal", 500, "Внутренняя ошибка сервера.", {
    retryable: true,
  });
}
