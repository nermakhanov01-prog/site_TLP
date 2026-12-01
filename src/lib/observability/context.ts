import { AsyncLocalStorage } from "node:async_hooks";
import { randomBytes } from "node:crypto";

export type RequestTraceContext = {
  requestId: string;
  correlationId: string;
};

const globalCtx = globalThis as unknown as {
  __turanRequestTraceAls?: AsyncLocalStorage<RequestTraceContext>;
};

const requestTraceAls =
  globalCtx.__turanRequestTraceAls ??
  (globalCtx.__turanRequestTraceAls = new AsyncLocalStorage<RequestTraceContext>());

const SAFE_TRACE_ID_RE = /^[A-Za-z0-9._:-]{6,64}$/;

export function createTraceId(prefix = "req"): string {
  return `${prefix}_${randomBytes(6).toString("hex")}`;
}

export function sanitizeInboundTraceId(raw: string | null | undefined): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!SAFE_TRACE_ID_RE.test(trimmed)) return undefined;
  return trimmed;
}

/**
 * Generates a fresh server-owned `requestId` and derives `correlationId`
 * from an inbound `X-Correlation-Id` header if valid, otherwise falls back to `requestId`.
 */
export function deriveRequestTrace(
  request?: { headers?: { get(name: string): string | null } } | null
): RequestTraceContext {
  const requestId = createTraceId("req");
  const inboundCorrelation = sanitizeInboundTraceId(
    request?.headers?.get("x-correlation-id")
  );
  return {
    requestId,
    correlationId: inboundCorrelation ?? requestId,
  };
}

export function getRequestContext(): RequestTraceContext | undefined {
  return requestTraceAls.getStore();
}

export function runWithRequestContext<T>(
  ctx: Partial<RequestTraceContext>,
  fn: () => T
): T {
  const current = requestTraceAls.getStore();
  const requestId = ctx.requestId || current?.requestId || createTraceId("req");
  const correlationId =
    ctx.correlationId || current?.correlationId || requestId;
  return requestTraceAls.run({ requestId, correlationId }, fn);
}
