export type UiFetchStatus =
  | "loading"
  | "success"
  | "empty"
  | "error"
  | "stale"
  | "unauthorized"
  | "forbidden"
  | "partial_failure";

export type ParsedApiError = {
  status: number;
  code: string;
  message: string;
  requestId?: string;
  correlationId?: string;
  retryable: boolean;
  retryAfterSec?: number;
  fieldErrors?: Record<string, string>;
  fields?: string[];
  isNetworkError?: boolean;
};

/** Generates a client-side correlation ID to attach via `X-Correlation-Id` across related calls. */
export function createClientCorrelationId(prefix = "ui"): string {
  const rand =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID().replace(/-/g, "").slice(0, 12)
      : Math.random().toString(36).slice(2, 14);
  return `${prefix}_${rand}`;
}

export type ResourceState<T> = {
  status: UiFetchStatus;
  data: T;
  loadedOnce: boolean;
  error: ParsedApiError | null;
  lastLoadedAt: string | null;
};

export function createInitialResourceState<T>(initialData: T): ResourceState<T> {
  return {
    status: "loading",
    data: initialData,
    loadedOnce: false,
    error: null,
    lastLoadedAt: null,
  };
}

export function parseRetryAfterHeaderSec(
  retryAfterHeader: string | null | undefined,
  bodyRetryAfterSec?: unknown
): number | undefined {
  if (
    typeof bodyRetryAfterSec === "number" &&
    Number.isFinite(bodyRetryAfterSec) &&
    bodyRetryAfterSec > 0
  ) {
    return Math.ceil(bodyRetryAfterSec);
  }
  const raw = retryAfterHeader?.trim();
  if (!raw) return undefined;
  if (/^\d+(\.\d+)?$/.test(raw)) {
    const sec = Number(raw);
    return sec > 0 ? Math.ceil(sec) : undefined;
  }
  const ts = Date.parse(raw);
  if (Number.isFinite(ts) && ts > Date.now()) {
    return Math.max(1, Math.ceil((ts - Date.now()) / 1000));
  }
  return undefined;
}

export function localizedStatusMessage(
  status: number,
  locale: "ru" | "kk" = "ru",
  retryAfterSec?: number
): string {
  const kk = locale === "kk";
  if (status === 429) {
    if (retryAfterSec && retryAfterSec > 0) {
      return kk
        ? `Сұраулар тым көп. ${retryAfterSec} секундтан кейін қайталаңыз.`
        : `Слишком много запросов. Повторите попытку через ${retryAfterSec} сек.`;
    }
    return kk
      ? "Сұраулар тым көп. Бір минуттан кейін қайталаңыз."
      : "Слишком много запросов. Повторите попытку через минуту.";
  }
  if (status === 401) {
    return kk
      ? "Авторизация қажет. Жүйеге қайта кіріңіз."
      : "Сессия истекла. Войдите в админ-панель заново.";
  }
  if (status === 403) {
    return kk
      ? "Бұл әрекетке рұқсат жоқ."
      : "Доступ к этой операции запрещён.";
  }
  if (status === 404) {
    return kk
      ? "Сұралған жазба табылмады."
      : "Запрашиваемая запись не найдена.";
  }
  if (status === 409) {
    return kk
      ? "Деректер жаңартылған. Бетті жаңартып, қайта көріңіз."
      : "Данные изменились. Обновите страницу и повторите попытку.";
  }
  if (status === 422 || status === 400) {
    return kk
      ? "Енгізілген деректерді тексеріңіз."
      : "Проверьте корректность введённых данных.";
  }
  if (status === 502 || status === 503 || status === 504) {
    return kk
      ? "Сервер уақытша қолжетімсіз. Біраз уақыттан кейін қайталаңыз."
      : "Сервер временно недоступен. Повторите попытку чуть позже.";
  }
  return kk
    ? "Сервер қатесі орын алды. Қайта көріңіз."
    : "Произошла ошибка сервера. Попробуйте ещё раз.";
}

export async function parseApiErrorResponse(
  res: Response,
  locale: "ru" | "kk" = "ru"
): Promise<ParsedApiError> {
  const headerReqId = res.headers.get("x-request-id") || undefined;
  const correlationId = res.headers.get("x-correlation-id") || undefined;
  let body: Record<string, unknown> = {};
  try {
    const raw = await res.json();
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      body = raw as Record<string, unknown>;
    }
  } catch {
    body = {};
  }

  const code =
    typeof body.error === "string" && body.error.trim()
      ? body.error.trim()
      : `http_${res.status}`;
  const retryAfterSec = parseRetryAfterHeaderSec(
    res.headers.get("retry-after"),
    body.retryAfterSec
  );
  const requestId =
    typeof body.requestId === "string" && body.requestId.trim()
      ? body.requestId.trim()
      : headerReqId;
  const retryable =
    typeof body.retryable === "boolean"
      ? body.retryable
      : res.status === 429 || res.status >= 500;

  const fieldErrors =
    body.fieldErrors &&
    typeof body.fieldErrors === "object" &&
    !Array.isArray(body.fieldErrors)
      ? (body.fieldErrors as Record<string, string>)
      : undefined;
  const fields = Array.isArray(body.fields)
    ? body.fields.filter((f): f is string => typeof f === "string")
    : fieldErrors
      ? Object.keys(fieldErrors)
      : undefined;

  // Prefer localized client text for Kazakh or rate-limit countdowns; use safe server message for Russian
  let message: string;
  if (res.status === 429) {
    message = localizedStatusMessage(429, locale, retryAfterSec);
  } else if (
    locale === "ru" &&
    typeof body.message === "string" &&
    body.message.trim()
  ) {
    message = body.message.trim();
  } else {
    message = localizedStatusMessage(res.status, locale, retryAfterSec);
  }

  return {
    status: res.status,
    code,
    message,
    requestId,
    ...(correlationId ? { correlationId } : {}),
    retryable,
    retryAfterSec,
    fieldErrors,
    fields,
  };
}

export function parseNetworkError(
  error: unknown,
  locale: "ru" | "kk" = "ru"
): ParsedApiError {
  const isTimeout =
    error instanceof Error &&
    (error.name === "TimeoutError" || error.name === "AbortError");
  const kk = locale === "kk";
  return {
    status: isTimeout ? 504 : 0,
    code: isTimeout ? "network_timeout" : "network_error",
    message: isTimeout
      ? kk
        ? "Серверден жауап күту уақыты аяқталды. Қайта көріңіз."
        : "Превышено время ожидания ответа сервера. Проверьте сеть и повторите попытку."
      : kk
        ? "Желі қатесі. Интернет байланысын тексеріп, қайта көріңіз."
        : "Не удалось связаться с сервером. Проверьте подключение к интернету и повторите попытку.",
    retryable: true,
    isNetworkError: true,
  };
}

/**
 * Transitions a `ResourceState<T>` on error without erasing previously loaded data.
 * Guarantees API failures NEVER appear as empty lists or zeroed financial figures.
 */
export function reduceResourceError<T>(
  prev: ResourceState<T>,
  error: ParsedApiError
): ResourceState<T> {
  if (error.status === 401) {
    return { ...prev, status: "unauthorized", error };
  }
  if (error.status === 403) {
    return {
      ...prev,
      status: prev.loadedOnce ? "stale" : "forbidden",
      error,
    };
  }
  if (prev.loadedOnce) {
    return {
      ...prev,
      status: "stale",
      error,
    };
  }
  return {
    ...prev,
    status: "error",
    error,
  };
}

export function reduceResourceSuccess<T>(
  data: T,
  isEmpty: boolean
): ResourceState<T> {
  return {
    status: isEmpty ? "empty" : "success",
    data,
    loadedOnce: true,
    error: null,
    lastLoadedAt: new Date().toISOString(),
  };
}

export function formatErrorWithRequestId(
  error: Pick<ParsedApiError, "message" | "requestId">
): string {
  return error.requestId
    ? `${error.message} (код: ${error.requestId})`
    : error.message;
}
