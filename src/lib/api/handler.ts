import { NextRequest, NextResponse } from "next/server";
import { assertSameOriginRequest } from "@/core/pdf/permissions";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import {
  deriveRequestTrace,
  getRequestContext,
  runWithRequestContext,
} from "@/lib/observability/context";
import { logger } from "@/lib/observability/logger";
import {
  recordApiOutcome,
  recordAuthSecurityEvent,
} from "@/lib/observability/metrics";
import { clientKey, rateLimit, resolveClientIp } from "@/lib/rate-limit";
import { ApiError, type ApiErrorBody, toApiError } from "./errors";

if (typeof window !== "undefined") {
  throw new Error("src/lib/api/handler.ts is server-only");
}

export const API_NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export function apiJsonOk(
  data: unknown,
  status = 200,
  options?: {
    requestId?: string;
    correlationId?: string;
    headers?: Record<string, string>;
  }
): NextResponse {
  const ctx = getRequestContext();
  const requestId = options?.requestId ?? ctx?.requestId;
  const correlationId = options?.correlationId ?? ctx?.correlationId;
  const headers: Record<string, string> = {
    ...API_NO_STORE_HEADERS,
    ...options?.headers,
  };
  if (requestId) {
    headers["X-Request-Id"] = requestId;
  }
  if (correlationId) {
    headers["X-Correlation-Id"] = correlationId;
  }
  return NextResponse.json(data, { status, headers });
}

export function apiErrorResponse(
  error: ApiError,
  requestId: string,
  options?: {
    includeOkFalse?: boolean;
    correlationId?: string;
    headers?: Record<string, string>;
  }
): NextResponse {
  const ctx = getRequestContext();
  const correlationId = options?.correlationId ?? ctx?.correlationId ?? requestId;
  const headers: Record<string, string> = {
    ...API_NO_STORE_HEADERS,
    "X-Request-Id": requestId,
    "X-Correlation-Id": correlationId,
    ...options?.headers,
  };
  if (error.retryAfterSec) {
    headers["Retry-After"] = String(error.retryAfterSec);
  }

  const payload: ApiErrorBody = {
    ...(options?.includeOkFalse ? { ok: false as const } : {}),
    error: error.code,
    message: error.publicMessage,
    requestId,
    retryable: error.retryable,
    ...(error.fieldErrors ? { fieldErrors: error.fieldErrors } : {}),
    ...(error.fields ? { fields: error.fields } : {}),
    ...(error.retryAfterSec ? { retryAfterSec: error.retryAfterSec } : {}),
  };

  return NextResponse.json(payload, { status: error.status, headers });
}

export async function readBoundedJson(
  request: NextRequest,
  options?: { maxBytes?: number; optional?: boolean; requireObject?: boolean }
): Promise<unknown> {
  const maxBytes = options?.maxBytes ?? 65_536;
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(
      "payload_too_large",
      413,
      "Размер запроса превышает допустимый лимит."
    );
  }

  const stream = request.body;
  if (!stream) {
    if (options?.optional) return undefined;
    throw new ApiError("invalid_json", 400, "Пустое тело запроса.");
  }

  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;

  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new ApiError(
          "payload_too_large",
          413,
          "Размер запроса превышает допустимый лимит."
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError("invalid_json", 400, "Не удалось прочитать тело запроса.");
  }

  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(
      Buffer.concat(chunks)
    );
  } catch {
    throw new ApiError("invalid_json", 400, "Тело запроса должно быть в UTF-8.");
  }

  if (!text.trim()) {
    if (options?.optional) return undefined;
    throw new ApiError("invalid_json", 400, "Пустое тело запроса.");
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError("invalid_json", 400, "Некорректный формат JSON.");
  }

  if (
    options?.requireObject &&
    (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
  ) {
    throw new ApiError(
      "invalid_json",
      400,
      "Тело запроса должно быть JSON-объектом."
    );
  }

  return parsed;
}

export type ApiRouteRateLimitOption = {
  prefix: string;
  limit: number;
  windowMs: number;
  message?: string;
};

export type ApiRouteOptions = {
  routeName: string;
  rateLimit?: ApiRouteRateLimitOption;
  requireAdmin?: boolean;
  /** Enforces same-origin CSRF checks before executing mutation logic. */
  mutation?: boolean;
  /** Reads and validates JSON body with strict byte budget. */
  body?:
    | boolean
    | {
        maxBytes?: number;
        optional?: boolean;
        requireObject?: boolean;
      };
  /** Include `ok: false` in error JSON for routes whose contract expects it (e.g. /api/lead). */
  includeOkFalse?: boolean;
  /** Optional hook invoked after auth/CSRF and before reading the request body (e.g. schema migration gate). */
  beforeBody?: () => Promise<void> | void;
  /** Optional hook invoked before throwing 401 when `requireAdmin` fails (e.g. security audit logging). */
  onUnauthorized?: (info: { requestId: string; ip: string }) => void;
};

export type ApiRouteContext = {
  requestId: string;
  correlationId: string;
  body: unknown;
};

/**
 * Unified server API route wrapper:
 * requestId/correlationId (ALS) -> rate limit -> admin auth -> same-origin (mutations)
 * -> bounded JSON -> handler -> structured JSON logging + metrics + unified error envelope.
 */
export async function runApiRoute(
  request: NextRequest,
  options: ApiRouteOptions,
  handler: (ctx: ApiRouteContext) => Promise<NextResponse> | NextResponse
): Promise<NextResponse> {
  const trace = deriveRequestTrace(request);
  const { requestId, correlationId } = trace;
  const startedMs = Date.now();

  return runWithRequestContext(trace, async () => {
    try {
      if (options.rateLimit) {
        const key = clientKey(request, options.rateLimit.prefix);
        const limited = rateLimit(
          key,
          options.rateLimit.limit,
          options.rateLimit.windowMs
        );
        if (!limited.ok) {
          logger.warn({
            module: "security",
            operation: "rate_limit_exceeded",
            status: 429,
            errorCode: "rate_limited",
            duration: Date.now() - startedMs,
            meta: {
              route: options.routeName,
              prefix: options.rateLimit.prefix,
              retryAfterSec: limited.retryAfterSec,
            },
          });
          throw new ApiError(
            "rate_limited",
            429,
            options.rateLimit.message ||
              "Слишком много запросов. Повторите попытку позже.",
            { retryAfterSec: limited.retryAfterSec, retryable: true }
          );
        }
      }

      if (options.mutation && !options.requireAdmin) {
        assertSameOriginRequest(request);
      }

      if (options.requireAdmin) {
        const authed = await isAdminAuthenticated(request);
        if (!authed) {
          const ip = resolveClientIp(request);
          options.onUnauthorized?.({ requestId, ip });
          recordAuthSecurityEvent({
            ipBucket: ip,
            reason: "unauthorized_admin",
            requestId,
          });
          throw new ApiError(
            "unauthorized",
            401,
            "Требуется авторизация администратора."
          );
        }
        if (options.mutation) {
          assertSameOriginRequest(request);
        }
      }

      if (options.beforeBody) {
        await options.beforeBody();
      }

      let body: unknown = undefined;
      if (options.body) {
        const bodyOpts =
          typeof options.body === "object"
            ? options.body
            : { maxBytes: 65_536, requireObject: true };
        body = await readBoundedJson(request, bodyOpts);
      }

      const response = await handler({ requestId, correlationId, body });
      if (!response.headers.has("X-Request-Id")) {
        response.headers.set("X-Request-Id", requestId);
      }
      if (!response.headers.has("X-Correlation-Id")) {
        response.headers.set("X-Correlation-Id", correlationId);
      }

      const durationMs = Date.now() - startedMs;
      recordApiOutcome({
        route: options.routeName,
        status: response.status,
        durationMs,
        requestId,
      });

      if (options.mutation || response.status >= 400) {
        logger[response.status >= 500 ? "error" : response.status >= 400 ? "warn" : "info"]({
          module: "api",
          operation: options.routeName,
          status: response.status,
          duration: durationMs,
        });
      }

      return response;
    } catch (error) {
      const mapped = toApiError(error);
      const durationMs = Date.now() - startedMs;

      recordApiOutcome({
        route: options.routeName,
        status: mapped.status,
        durationMs,
        requestId,
        errorCode: mapped.code,
      });

      if (mapped.status >= 500) {
        logger.error({
          module: "api",
          operation: options.routeName,
          status: mapped.status,
          duration: durationMs,
          errorCode: mapped.code,
          errorMessage: mapped.publicMessage,
          meta: {
            errorName: error instanceof Error ? error.name : typeof error,
          },
        });
      } else if (mapped.status >= 400) {
        logger.warn({
          module: "api",
          operation: options.routeName,
          status: mapped.status,
          duration: durationMs,
          errorCode: mapped.code,
          errorMessage: mapped.publicMessage,
        });
      }

      return apiErrorResponse(mapped, requestId, {
        includeOkFalse: options.includeOkFalse,
        correlationId,
      });
    }
  });
}
