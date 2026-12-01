import {
  parseBitrixWebhookUrls,
  parseRetryAfterMs,
  sanitizeIntegrationError,
} from "@/lib/integrations/sanitize";
import { getRequestContext } from "@/lib/observability/context";
import type {
  AdapterDeliveryResult,
  BitrixAdapter,
  BitrixLeadDeliveryPayload,
  BitrixReconcileResult,
} from "@/lib/integrations/types";

/**
 * Stable external-system identifier passed to Bitrix24 `crm.lead.add` / `crm.lead.list`.
 *
 * Bitrix24 Deduplication & Idempotency Analysis:
 * 1. `crm.lead.add` does NOT support HTTP `Idempotency-Key` headers or atomic server-side
 *    upsert-by-external-key.
 * 2. Phone-based duplicate search (`crm.duplicate.findbycomm`) matches historical closed leads
 *    of returning clients and would falsely suppress legitimate new inquiries.
 * 3. Bitrix24 natively exposes `ORIGINATOR_ID` + `ORIGIN_ID` on `crm.lead` entities and supports
 *    exact filtering via `crm.lead.list` (`filter: { "=ORIGINATOR_ID": ..., "=ORIGIN_ID": leadId }`).
 * 4. Residual risk:
 *    - `crm.lead.list` requires inbound webhook read permission on CRM leads; write-only webhooks
 *      return HTTP 401/403 (`insufficient_scope` / `ACCESS_DENIED`).
 *    - Check-then-act (`crm.lead.list` -> `crm.lead.add`) is serialized locally per lead via SQLite
 *      `integration_outbox.locked_until` lease, preventing concurrent duplicate sends from our app.
 *    - When a request ends ambiguously (timeout, mid-flight socket reset, 502/504 gateway error,
 *      malformed 200 payload) and `crm.lead.list` cannot verify state, the task transitions to
 *      `delivery_unknown` rather than blindly calling `crm.lead.add` again.
 */
export const BITRIX_ORIGINATOR_ID = "turan_law_site";

const DEFAULT_BITRIX_TIMEOUT_MS = 10_000;

type BitrixJsonEnvelope = {
  result?: unknown;
  error?: unknown;
  error_description?: unknown;
};

function parseJsonSafe(raw: string): BitrixJsonEnvelope | null {
  if (!raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? (parsed as BitrixJsonEnvelope)
      : null;
  } catch {
    return null;
  }
}

function createAttemptSignal(
  externalSignal?: AbortSignal,
  timeoutMs = DEFAULT_BITRIX_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException("Bitrix24 request timed out", "TimeoutError"));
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

function isDefinitelyPreConnectError(error: unknown): boolean {
  const cause =
    error && typeof error === "object" && "cause" in error
      ? (error as { cause?: { code?: string } }).cause
      : undefined;
  const code = cause?.code || (error as { code?: string } | null)?.code || "";
  return (
    code === "ECONNREFUSED" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "EHOSTUNREACH" ||
    code === "ENETUNREACH" ||
    code === "ERR_INVALID_URL"
  );
}

function buildBitrixLeadFields(payload: BitrixLeadDeliveryPayload) {
  const comments = [
    `ID заявки: ${payload.leadId}`,
    `Источник: ${payload.source}`,
    `Язык: ${payload.locale}`,
    payload.message ? `Сообщение: ${payload.message}` : null,
    payload.answers && Object.keys(payload.answers).length > 0
      ? Object.entries(payload.answers)
          .map(([key, value]) => `${key}: ${value}`)
          .join("\n")
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    TITLE: `Заявка с сайта — ${payload.name}`,
    NAME: payload.name,
    PHONE: [{ VALUE: payload.phone, VALUE_TYPE: "WORK" }],
    COMMENTS: comments,
    SOURCE_ID: "WEB",
    SOURCE_DESCRIPTION: payload.source,
    ORIGINATOR_ID: BITRIX_ORIGINATOR_ID,
    ORIGIN_ID: payload.leadId,
  };
}

/**
 * Sends a single lead creation request to Bitrix24 (`crm.lead.add`).
 *
 * - Never returns a fake success when `BITRIX24_WEBHOOK_URL` is missing/invalid (`configuration_required`).
 * - Does not hide retries in an in-request `setTimeout` loop; retry scheduling belongs to `OutboxWorker`.
 * - Classifies post-dispatch timeouts, socket drops, 502/504, and malformed 200 responses as
 *   `delivery_unknown` so the worker reconciles before ever attempting a duplicate `crm.lead.add`.
 */
export async function sendLeadToBitrix(
  payload: BitrixLeadDeliveryPayload,
  options?: { signal?: AbortSignal; timeoutMs?: number; webhookUrl?: string }
): Promise<AdapterDeliveryResult> {
  const parsedConfig = parseBitrixWebhookUrls(options?.webhookUrl);
  if (!parsedConfig.ok) {
    return {
      kind: "configuration_required",
      errorCode: parsedConfig.errorCode,
      errorMessage: parsedConfig.errorMessage,
    };
  }

  const { signal, cleanup, didTimeout } = createAttemptSignal(
    options?.signal,
    options?.timeoutMs ?? DEFAULT_BITRIX_TIMEOUT_MS
  );

  const trace = getRequestContext();
  try {
    const response = await fetch(parsedConfig.addUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        ...(trace?.requestId ? { "X-Request-Id": trace.requestId } : {}),
        ...(trace?.correlationId ? { "X-Correlation-Id": trace.correlationId } : {}),
      },
      body: JSON.stringify({
        fields: buildBitrixLeadFields(payload),
        params: { REGISTER_SONET_EVENT: "Y" },
      }),
      signal,
    });

    const rawBody = await response.text().catch(() => "");
    const data = parseJsonSafe(rawBody);
    const apiError =
      data && typeof data.error === "string" && data.error.trim()
        ? data.error.trim()
        : null;
    const apiDesc =
      data && typeof data.error_description === "string" && data.error_description.trim()
        ? data.error_description.trim()
        : "";

    if (response.ok && !apiError) {
      const resultId =
        typeof data?.result === "number" ||
        (typeof data?.result === "string" && data.result.trim())
          ? String(data.result).trim()
          : null;

      if (!resultId) {
        return {
          kind: "delivery_unknown",
          errorCode: "bitrix_malformed_200",
          errorMessage:
            "Bitrix24 вернул HTTP 200 без идентификатора созданного лида; требуется сверка.",
          httpStatus: response.status,
        };
      }

      return {
        kind: "delivered",
        externalId: resultId,
        httpStatus: response.status,
      };
    }

    const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
    const safeDetail = sanitizeIntegrationError(
      apiError
        ? `${apiError}${apiDesc ? `: ${apiDesc}` : ""}`
        : rawBody || `HTTP ${response.status}`
    );

    // Rate limiting (HTTP 429 or Bitrix QUERY_LIMIT_EXCEEDED) -> safe to retry
    if (response.status === 429 || apiError === "QUERY_LIMIT_EXCEEDED") {
      return {
        kind: "retryable",
        errorCode: "bitrix_rate_limited",
        errorMessage: `Превышен лимит запросов Bitrix24 (${safeDetail})`,
        httpStatus: response.status,
        retryAfterMs,
      };
    }

    // Gateway timeouts / bad gateway after forwarding request -> outcome in Bitrix24 is ambiguous
    if (response.status === 502 || response.status === 504) {
      return {
        kind: "delivery_unknown",
        errorCode: `bitrix_gateway_${response.status}`,
        errorMessage: `Шлюз Bitrix24 вернул HTTP ${response.status}; результат создания лида требует сверки.`,
        httpStatus: response.status,
      };
    }

    // Other 5xx (500 / 503 maintenance) -> transient server failure, schedule retry
    if (
      response.status >= 500 ||
      apiError === "INTERNAL_SERVER_ERROR" ||
      apiError === "SERVICE_UNAVAILABLE"
    ) {
      return {
        kind: "retryable",
        errorCode: `bitrix_http_${response.status}`,
        errorMessage: `Временная ошибка сервера Bitrix24 (HTTP ${response.status}: ${safeDetail})`,
        httpStatus: response.status,
        retryAfterMs,
      };
    }

    // Invalid webhook credentials / insufficient permissions -> operator configuration issue
    if (
      response.status === 401 ||
      response.status === 403 ||
      apiError === " NO_AUTH_FOUND" ||
      apiError === "NO_AUTH_FOUND" ||
      apiError === "INVALID_CREDENTIALS" ||
      apiError === "insufficient_scope" ||
      apiError === "ACCESS_DENIED"
    ) {
      return {
        kind: "configuration_required",
        errorCode: "bitrix_auth_error",
        errorMessage: `Ошибка доступа вебхука Bitrix24 (HTTP ${response.status}: ${safeDetail})`,
        httpStatus: response.status,
      };
    }

    // Permanent 4xx validation / method errors
    return {
      kind: "failed",
      errorCode: apiError ? `bitrix_${apiError.toLowerCase()}` : `bitrix_http_${response.status}`,
      errorMessage: `Bitrix24 отклонил запрос (HTTP ${response.status}: ${safeDetail})`,
      httpStatus: response.status,
    };
  } catch (error) {
    if (didTimeout() || (error instanceof Error && error.name === "TimeoutError")) {
      return {
        kind: "delivery_unknown",
        errorCode: "bitrix_timeout",
        errorMessage:
          "Таймаут ответа Bitrix24 после отправки запроса; лид мог быть создан, требуется сверка.",
      };
    }

    if (options?.signal?.aborted) {
      return {
        kind: "delivery_unknown",
        errorCode: "bitrix_aborted_shutdown",
        errorMessage:
          "Запрос к Bitrix24 прерван при остановке воркера; перед повтором требуется сверка.",
      };
    }

    if (isDefinitelyPreConnectError(error)) {
      return {
        kind: "retryable",
        errorCode: "bitrix_connect_error",
        errorMessage: `Не удалось установить соединение с Bitrix24: ${sanitizeIntegrationError(error)}`,
      };
    }

    // Mid-flight socket reset / TLS drop after request started -> ambiguous!
    return {
      kind: "delivery_unknown",
      errorCode: "bitrix_network_ambiguous",
      errorMessage: `Обрыв соединения с Bitrix24 во время запроса (${sanitizeIntegrationError(error)}); требуется сверка.`,
    };
  } finally {
    cleanup();
  }
}

/**
 * Reconciles whether a lead with `ORIGINATOR_ID = "turan_law_site"` and `ORIGIN_ID = leadId`
 * already exists in Bitrix24 via `crm.lead.list`.
 */
export async function reconcileBitrixLead(
  leadId: string,
  options?: { signal?: AbortSignal; timeoutMs?: number; webhookUrl?: string }
): Promise<BitrixReconcileResult> {
  const parsedConfig = parseBitrixWebhookUrls(options?.webhookUrl);
  if (!parsedConfig.ok) {
    return {
      kind: "configuration_required",
      errorCode: parsedConfig.errorCode,
      errorMessage: parsedConfig.errorMessage,
    };
  }

  if (!parsedConfig.listUrl) {
    return {
      kind: "unavailable",
      errorCode: "bitrix_reconcile_unsupported_url",
      errorMessage:
        "URL вебхука не позволяет определить метод crm.lead.list для автоматической сверки.",
    };
  }

  const { signal, cleanup } = createAttemptSignal(
    options?.signal,
    options?.timeoutMs ?? DEFAULT_BITRIX_TIMEOUT_MS
  );

  try {
    const response = await fetch(parsedConfig.listUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        filter: {
          "=ORIGINATOR_ID": BITRIX_ORIGINATOR_ID,
          "=ORIGIN_ID": leadId,
        },
        select: ["ID", "ORIGINATOR_ID", "ORIGIN_ID"],
        order: { ID: "ASC" },
      }),
      signal,
    });

    const rawBody = await response.text().catch(() => "");
    const data = parseJsonSafe(rawBody);
    const apiError =
      data && typeof data.error === "string" && data.error.trim()
        ? data.error.trim()
        : null;

    if (response.ok && !apiError && Array.isArray(data?.result)) {
      const match = (data.result as Array<Record<string, unknown>>).find(
        (item) =>
          item &&
          (typeof item.ID === "string" || typeof item.ID === "number") &&
          (!item.ORIGIN_ID || String(item.ORIGIN_ID) === leadId)
      );

      if (match) {
        return {
          kind: "found",
          externalId: String(match.ID),
          httpStatus: response.status,
        };
      }

      return {
        kind: "not_found",
        httpStatus: response.status,
      };
    }

    const safeDetail = sanitizeIntegrationError(
      apiError || rawBody || `HTTP ${response.status}`
    );

    return {
      kind: "unavailable",
      errorCode: apiError
        ? `bitrix_reconcile_${apiError.toLowerCase()}`
        : `bitrix_reconcile_http_${response.status}`,
      errorMessage: `Сверка через crm.lead.list недоступна (${safeDetail}). Проверьте наличие лида вручную в Bitrix24 по ID заявки ${leadId}.`,
      httpStatus: response.status,
    };
  } catch (error) {
    return {
      kind: "unavailable",
      errorCode: "bitrix_reconcile_network_error",
      errorMessage: `Не удалось выполнить сверку с Bitrix24 (${sanitizeIntegrationError(error)}).`,
    };
  } finally {
    cleanup();
  }
}

export const defaultBitrixAdapter: BitrixAdapter = {
  sendLead: (payload, options) => sendLeadToBitrix(payload, options),
  reconcileLead: (leadId, options) => reconcileBitrixLead(leadId, options),
};
