import { emitSystemAlert } from "./alerts";
import { redactSensitiveString } from "./redact";

export type ServiceHealthState =
  | "healthy"
  | "degraded"
  | "unhealthy"
  | "not_configured"
  | "no_data";

type TimedApiEvent = {
  atMs: number;
  status: number;
  route: string;
  durationMs: number;
  errorCode?: string;
  requestId: string;
};

type AuthFailureEvent = {
  atMs: number;
  ipBucket: string;
  reason: string;
};

export type PassiveServiceTelemetry = {
  totalCalls: number;
  successCount: number;
  failureCount: number;
  consecutiveFailures: number;
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorCode: string | null;
  lastErrorMessage: string | null;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  latencySumMs: number;
  latencySamples: number;
};

type TelemetryStore = {
  startedAt: string;
  apiEvents: TimedApiEvent[];
  authFailures: AuthFailureEvent[];
  openai: PassiveServiceTelemetry & { lastModel: string | null };
  pdf: PassiveServiceTelemetry & { integrityFailures: number; lastTemplateId: string | null };
  workerLastTickAt: string | null;
  workerLastRecovered: number;
};

const API_WINDOW_MS = 15 * 60 * 1000;
const AUTH_WINDOW_MS = 10 * 60 * 1000;
const MAX_API_EVENTS = 2_000;
const MAX_AUTH_EVENTS = 500;

function createEmptyServiceTelemetry(): PassiveServiceTelemetry {
  return {
    totalCalls: 0,
    successCount: 0,
    failureCount: 0,
    consecutiveFailures: 0,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    lastLatencyMs: null,
    avgLatencyMs: null,
    latencySumMs: 0,
    latencySamples: 0,
  };
}

const globalMetrics = globalThis as unknown as {
  __turanTelemetryStore?: TelemetryStore;
};

function getStore(): TelemetryStore {
  if (!globalMetrics.__turanTelemetryStore) {
    globalMetrics.__turanTelemetryStore = {
      startedAt: new Date().toISOString(),
      apiEvents: [],
      authFailures: [],
      openai: { ...createEmptyServiceTelemetry(), lastModel: null },
      pdf: {
        ...createEmptyServiceTelemetry(),
        integrityFailures: 0,
        lastTemplateId: null,
      },
      workerLastTickAt: null,
      workerLastRecovered: 0,
    };
  }
  return globalMetrics.__turanTelemetryStore;
}

export function resetTelemetryStore(): void {
  globalMetrics.__turanTelemetryStore = undefined;
}

function pruneWindow<T extends { atMs: number }>(
  items: T[],
  cutoffMs: number,
  maxItems: number
): void {
  let drop = 0;
  while (drop < items.length && items[drop].atMs < cutoffMs) {
    drop += 1;
  }
  if (drop > 0) items.splice(0, drop);
  if (items.length > maxItems) {
    items.splice(0, items.length - maxItems);
  }
}

function updateServiceTelemetry(
  target: PassiveServiceTelemetry,
  outcome: {
    ok: boolean;
    durationMs?: number;
    errorCode?: string;
    errorMessage?: string;
    nowMs?: number;
  }
): void {
  const nowIso = new Date(outcome.nowMs ?? Date.now()).toISOString();
  target.totalCalls += 1;
  if (outcome.durationMs !== undefined && Number.isFinite(outcome.durationMs)) {
    const cleanDuration = Math.max(0, Math.round(outcome.durationMs));
    target.lastLatencyMs = cleanDuration;
    target.latencySumMs += cleanDuration;
    target.latencySamples += 1;
    target.avgLatencyMs = Math.round(target.latencySumMs / target.latencySamples);
  }

  if (outcome.ok) {
    target.successCount += 1;
    target.consecutiveFailures = 0;
    target.lastSuccessAt = nowIso;
  } else {
    target.failureCount += 1;
    target.consecutiveFailures += 1;
    target.lastErrorAt = nowIso;
    target.lastErrorCode = outcome.errorCode
      ? redactSensitiveString(outcome.errorCode, 80)
      : "unknown_error";
    target.lastErrorMessage = outcome.errorMessage
      ? redactSensitiveString(outcome.errorMessage, 200)
      : null;
  }
}

export function recordApiOutcome(input: {
  route: string;
  status: number;
  durationMs: number;
  requestId: string;
  errorCode?: string;
  nowMs?: number;
}): void {
  const store = getStore();
  const nowMs = input.nowMs ?? Date.now();
  store.apiEvents.push({
    atMs: nowMs,
    status: input.status,
    route: input.route,
    durationMs: Math.max(0, Math.round(input.durationMs)),
    errorCode: input.errorCode,
    requestId: input.requestId,
  });
  pruneWindow(store.apiEvents, nowMs - API_WINDOW_MS, MAX_API_EVENTS);

  if (input.status >= 500) {
    const recent5xx = store.apiEvents.filter(
      (e) => e.atMs >= nowMs - 5 * 60 * 1000 && e.status >= 500
    ).length;
    if (recent5xx >= 5) {
      emitSystemAlert({
        category: "api_error_spike",
        dedupKey: "5xx-burst",
        severity: recent5xx >= 15 ? "critical" : "warning",
        title: "Массовые ошибки API (5xx)",
        message: `Зафиксировано ${recent5xx} серверных ошибок (5xx) за последние 5 минут (последний код: ${input.errorCode ?? input.status}, requestId: ${input.requestId}).`,
        nowMs,
        meta: { recent5xx, route: input.route, requestId: input.requestId },
      });
    }
  }
}

export function recordAuthSecurityEvent(input: {
  ipBucket: string;
  reason: "invalid_password" | "rate_limited" | "unauthorized_admin";
  requestId?: string;
  nowMs?: number;
}): void {
  const store = getStore();
  const nowMs = input.nowMs ?? Date.now();
  store.authFailures.push({
    atMs: nowMs,
    ipBucket: input.ipBucket,
    reason: input.reason,
  });
  pruneWindow(store.authFailures, nowMs - AUTH_WINDOW_MS, MAX_AUTH_EVENTS);

  const recentTotal = store.authFailures.length;
  const recentSameBucket = store.authFailures.filter(
    (e) => e.ipBucket === input.ipBucket
  ).length;

  if (input.reason === "rate_limited" || recentSameBucket >= 5 || recentTotal >= 15) {
    emitSystemAlert({
      category: "auth_suspicious_activity",
      dedupKey: `auth:${input.reason}:${input.ipBucket}`,
      severity: recentSameBucket >= 10 || recentTotal >= 25 ? "critical" : "warning",
      title: "Подозрительная активность авторизации",
      message: `Зафиксировано ${recentSameBucket} неудачных/заблокированных попыток входа (${input.reason}) за 10 минут.`,
      nowMs,
      meta: {
        reason: input.reason,
        recentSameBucket,
        recentTotal,
        ...(input.requestId ? { requestId: input.requestId } : {}),
      },
    });
  }
}

/** Passive telemetry for OpenAI — recorded strictly from real user chat calls (zero synthetic pings). */
export function recordOpenAiCallOutcome(input: {
  ok: boolean;
  model?: string;
  durationMs?: number;
  errorCode?: string;
  errorMessage?: string;
  nowMs?: number;
}): void {
  const store = getStore();
  if (input.model) store.openai.lastModel = input.model;
  updateServiceTelemetry(store.openai, input);
}

export function recordPdfOutcome(input: {
  ok: boolean;
  templateId?: string;
  durationMs?: number;
  errorCode?: string;
  errorMessage?: string;
  isIntegrityFailure?: boolean;
  entityId?: string;
  nowMs?: number;
}): void {
  const store = getStore();
  if (input.templateId) store.pdf.lastTemplateId = input.templateId;
  if (input.isIntegrityFailure) store.pdf.integrityFailures += 1;
  updateServiceTelemetry(store.pdf, input);

  if (!input.ok) {
    if (input.isIntegrityFailure || store.pdf.consecutiveFailures >= 3) {
      emitSystemAlert({
        category: "pdf_generation_failure",
        dedupKey: input.isIntegrityFailure ? "pdf-integrity" : "pdf-render-failure",
        severity: input.isIntegrityFailure ? "critical" : "warning",
        title: input.isIntegrityFailure
          ? "Нарушение целостности PDF выставленного счёта"
          : "Сбой генерации PDF-документов",
        message: input.isIntegrityFailure
          ? `Обнаружено повреждение или отсутствие PDF-файла счёта (${input.errorCode ?? "integrity_failed"}).`
          : `Последовательных сбоев генерации PDF: ${store.pdf.consecutiveFailures} (код: ${input.errorCode ?? "pdf_failed"}).`,
        nowMs: input.nowMs,
        meta: {
          templateId: input.templateId ?? "invoice",
          entityId: input.entityId,
          consecutiveFailures: store.pdf.consecutiveFailures,
        },
      });
    }
  }
}

export function recordWorkerHeartbeat(input: {
  recovered: number;
  nowMs?: number;
}): void {
  const store = getStore();
  store.workerLastTickAt = new Date(input.nowMs ?? Date.now()).toISOString();
  store.workerLastRecovered = input.recovered;
}

export type ApiMetricsSnapshot = {
  windowMinutes: number;
  totalRequests: number;
  errors4xx: number;
  errors5xx: number;
  errorRate5xxPercent: number;
  avgLatencyMs: number | null;
  recentErrors: Array<{
    at: string;
    route: string;
    status: number;
    errorCode: string;
    requestId: string;
  }>;
};

export function getTelemetrySnapshot(nowMs = Date.now()) {
  const store = getStore();
  pruneWindow(store.apiEvents, nowMs - API_WINDOW_MS, MAX_API_EVENTS);
  pruneWindow(store.authFailures, nowMs - AUTH_WINDOW_MS, MAX_AUTH_EVENTS);

  const totalRequests = store.apiEvents.length;
  const errors4xx = store.apiEvents.filter(
    (e) => e.status >= 400 && e.status < 500
  ).length;
  const errors5xx = store.apiEvents.filter((e) => e.status >= 500).length;
  const avgLatencyMs =
    totalRequests > 0
      ? Math.round(
          store.apiEvents.reduce((acc, e) => acc + e.durationMs, 0) / totalRequests
        )
      : null;

  const recentErrors = store.apiEvents
    .filter((e) => e.status >= 400)
    .slice(-15)
    .reverse()
    .map((e) => ({
      at: new Date(e.atMs).toISOString(),
      route: e.route,
      status: e.status,
      errorCode: e.errorCode ?? `http_${e.status}`,
      requestId: e.requestId,
    }));

  const api: ApiMetricsSnapshot = {
    windowMinutes: Math.round(API_WINDOW_MS / 60_000),
    totalRequests,
    errors4xx,
    errors5xx,
    errorRate5xxPercent:
      totalRequests > 0
        ? Math.round((errors5xx / totalRequests) * 10000) / 100
        : 0,
    avgLatencyMs,
    recentErrors,
  };

  return {
    startedAt: store.startedAt,
    api,
    authFailuresLast10m: store.authFailures.length,
    openai: { ...store.openai },
    pdf: { ...store.pdf },
    workerLastTickAt: store.workerLastTickAt,
    workerLastRecovered: store.workerLastRecovered,
  };
}
