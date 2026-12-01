import {
  parseRetryAfterMs,
  sanitizeIntegrationError,
} from "@/lib/integrations/sanitize";
import { getRequestContext } from "@/lib/observability/context";
import type {
  AdapterDeliveryResult,
  TelegramAdapter,
  TelegramNotificationPayload,
} from "@/lib/integrations/types";

/**
 * Telegram Bot API hard limit for `sendMessage` text is 4096 UTF-16 code units.
 * We reserve headroom for a clear truncation notice so messages never fail with HTTP 400
 * `Bad Request: message is too long`.
 */
export const TELEGRAM_MAX_MESSAGE_LENGTH = 4096;
const TELEGRAM_TRUNCATION_SUFFIX =
  "\n… [сообщение сокращено, полные данные в админ-панели]";
const DEFAULT_TELEGRAM_TIMEOUT_MS = 8_000;

export function truncateTelegramText(
  text: string,
  maxLength = TELEGRAM_MAX_MESSAGE_LENGTH
): string {
  const normalized = text.replace(/\r\n/g, "\n").trim();
  if (normalized.length <= maxLength) {
    return normalized;
  }

  const budget = Math.max(64, maxLength - TELEGRAM_TRUNCATION_SUFFIX.length);
  let sliced = normalized.slice(0, budget);

  // Avoid splitting a UTF-16 surrogate pair at the boundary
  const lastCode = sliced.charCodeAt(sliced.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    sliced = sliced.slice(0, -1);
  }

  // Prefer breaking cleanly on a newline when reasonable
  const lastNewline = sliced.lastIndexOf("\n");
  if (lastNewline >= Math.floor(budget * 0.65)) {
    sliced = sliced.slice(0, lastNewline);
  }

  return `${sliced.trimEnd()}${TELEGRAM_TRUNCATION_SUFFIX}`;
}

export function formatTelegramNotificationText(
  payload: TelegramNotificationPayload
): string {
  if (payload.kind === "lead") {
    const answerLines =
      payload.answers && Object.keys(payload.answers).length > 0
        ? Object.entries(payload.answers).map(([k, v]) => `• ${k}: ${v}`)
        : [];
    const lines = [
      "📩 Новая заявка",
      `ID: ${payload.leadId}`,
      `Имя: ${payload.name}`,
      `Телефон: ${payload.phone}`,
      `Источник: ${payload.source}`,
      payload.message ? `Сообщение: ${payload.message}` : null,
      answerLines.length > 0 ? `Ответы:\n${answerLines.join("\n")}` : null,
    ].filter(Boolean) as string[];

    return truncateTelegramText(lines.join("\n"));
  }

  const itemLines = payload.items.map(
    (it, idx) =>
      `${idx + 1}. ${it.title} × ${it.qty} (${it.price.toLocaleString("ru-RU")} ${it.currency})`
  );
  const lines = [
    `🧾 Новый заказ (${payload.orderId})`,
    `Имя: ${payload.customerName}`,
    `Телефон: ${payload.customerPhone}`,
    `Канал: ${payload.channel === "telegram" ? "Telegram" : "WhatsApp"}`,
    `Сумма: ${payload.total.toLocaleString("ru-RU")} ${payload.currency}`,
    "Позиции:",
    ...itemLines,
  ];
  return truncateTelegramText(lines.join("\n"));
}

type TelegramApiEnvelope = {
  ok?: boolean;
  result?: { message_id?: number | string };
  error_code?: number;
  description?: string;
  parameters?: { retry_after?: number };
};

function createAttemptSignal(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_TELEGRAM_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Telegram request timed out", "TimeoutError"));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason);
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      clearTimeout(timer);
      controller.abort(externalSignal.reason);
    } else {
      externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    didTimeout: () => timedOut,
    cleanup: () => {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
    },
  };
}

/**
 * Sends a structured lead/order notification to Telegram via Bot API `sendMessage`.
 *
 * Handles:
 * - Missing `TELEGRAM_BOT_TOKEN` / `TELEGRAM_CHAT_ID` -> `configuration_required`
 * - Message length limits (`<= 4096` UTF-16 code units with safe truncation)
 * - Request timeouts & network errors -> `retryable`
 * - HTTP 429 (`parameters.retry_after` + `Retry-After` header) -> `retryable` with `retryAfterMs`
 * - HTTP 5xx -> `retryable`
 * - Secret token redaction in all error descriptions
 */
export async function sendTelegramNotification(
  payload: TelegramNotificationPayload,
  options?: {
    signal?: AbortSignal;
    timeoutMs?: number;
    botToken?: string;
    chatId?: string;
  }
): Promise<AdapterDeliveryResult> {
  const token = (options?.botToken ?? process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
  const chatId = (options?.chatId ?? process.env.TELEGRAM_CHAT_ID ?? "").trim();

  if (!token || !chatId) {
    return {
      kind: "configuration_required",
      errorCode: "telegram_config_missing",
      errorMessage:
        "Интеграция Telegram не настроена: задайте TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID.",
    };
  }

  const text = formatTelegramNotificationText(payload);
  const { signal, cleanup, didTimeout } = createAttemptSignal(
    options?.signal,
    options?.timeoutMs ?? DEFAULT_TELEGRAM_TIMEOUT_MS
  );

  const trace = getRequestContext();
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${token}/sendMessage`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
          ...(trace?.requestId ? { "X-Request-Id": trace.requestId } : {}),
          ...(trace?.correlationId ? { "X-Correlation-Id": trace.correlationId } : {}),
        },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          disable_web_page_preview: true,
        }),
        signal,
      }
    );

    const rawBody = await response.text().catch(() => "");
    let parsed: TelegramApiEnvelope | null = null;
    try {
      parsed = rawBody ? (JSON.parse(rawBody) as TelegramApiEnvelope) : null;
    } catch {
      parsed = null;
    }

    if (response.ok && parsed?.ok === true) {
      const msgId =
        parsed.result?.message_id !== undefined
          ? String(parsed.result.message_id)
          : null;
      return {
        kind: "delivered",
        externalId: msgId,
        httpStatus: response.status,
      };
    }

    const retryAfterMs = parseRetryAfterMs(
      response.headers.get("retry-after"),
      parsed?.parameters?.retry_after
    );
    const safeDesc = sanitizeIntegrationError(
      parsed?.description || rawBody || `HTTP ${response.status}`
    );

    if (response.status === 429 || parsed?.error_code === 429) {
      return {
        kind: "retryable",
        errorCode: "telegram_rate_limited",
        errorMessage: `Лимит Telegram API (HTTP 429: ${safeDesc})`,
        httpStatus: 429,
        retryAfterMs,
      };
    }

    if (response.status >= 500) {
      return {
        kind: "retryable",
        errorCode: `telegram_http_${response.status}`,
        errorMessage: `Временная ошибка сервера Telegram (HTTP ${response.status}: ${safeDesc})`,
        httpStatus: response.status,
        retryAfterMs,
      };
    }

    if (response.status === 401 || response.status === 403) {
      return {
        kind: "configuration_required",
        errorCode: `telegram_auth_${response.status}`,
        errorMessage: `Ошибка авторизации бота/чата Telegram (HTTP ${response.status}: ${safeDesc})`,
        httpStatus: response.status,
      };
    }

    return {
      kind: "failed",
      errorCode: `telegram_http_${response.status}`,
      errorMessage: `Telegram API отклонил сообщение (HTTP ${response.status}: ${safeDesc})`,
      httpStatus: response.status,
    };
  } catch (error) {
    if (didTimeout() || (error instanceof Error && error.name === "TimeoutError")) {
      return {
        kind: "retryable",
        errorCode: "telegram_timeout",
        errorMessage: "Таймаут запроса к Telegram Bot API.",
      };
    }

    return {
      kind: "retryable",
      errorCode: "telegram_network_error",
      errorMessage: `Сетевая ошибка при обращении к Telegram API: ${sanitizeIntegrationError(error)}`,
    };
  } finally {
    cleanup();
  }
}

export const defaultTelegramAdapter: TelegramAdapter = {
  sendNotification: (payload, options) =>
    sendTelegramNotification(payload, options),
};
