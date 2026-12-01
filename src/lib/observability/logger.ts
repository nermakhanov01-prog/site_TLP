import { getRequestContext } from "./context";
import { redactSensitiveString, sanitizeLogMeta } from "./redact";

export type LogLevel = "debug" | "info" | "warn" | "error";

export type StructuredLogInput = {
  level?: LogLevel;
  module: string;
  operation: string;
  status?: string | number;
  duration?: number;
  requestId?: string;
  correlationId?: string;
  errorCode?: string;
  errorMessage?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
};

export type StructuredLogEntry = {
  timestamp: string;
  level: LogLevel;
  requestId?: string;
  correlationId?: string;
  module: string;
  operation: string;
  duration?: number;
  status?: string | number;
  errorCode?: string;
  errorMessage?: string;
  entityId?: string;
  meta?: Record<string, unknown>;
};

export type LogSink = (entry: StructuredLogEntry, serialized: string) => void;

const globalLogger = globalThis as unknown as {
  __turanLogSink?: LogSink | null;
};

/** Optional test hook to capture emitted JSON log lines deterministically. */
export function setLogSink(sink: LogSink | null): void {
  globalLogger.__turanLogSink = sink;
}

function defaultEmit(entry: StructuredLogEntry, serialized: string): void {
  if (entry.level === "error") {
    console.error(serialized);
  } else if (entry.level === "warn") {
    console.warn(serialized);
  } else {
    console.log(serialized);
  }
}

export function writeStructuredLog(input: StructuredLogInput): StructuredLogEntry {
  const ctx = getRequestContext();
  const level: LogLevel = input.level ?? "info";
  const requestId = input.requestId ?? ctx?.requestId;
  const correlationId = input.correlationId ?? ctx?.correlationId;

  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    ...(requestId ? { requestId } : {}),
    ...(correlationId ? { correlationId } : {}),
    module: redactSensitiveString(input.module, 64),
    operation: redactSensitiveString(input.operation, 120),
    ...(input.duration !== undefined && Number.isFinite(input.duration)
      ? { duration: Math.max(0, Math.round(input.duration)) }
      : {}),
    ...(input.status !== undefined ? { status: input.status } : {}),
    ...(input.errorCode
      ? { errorCode: redactSensitiveString(input.errorCode, 80) }
      : {}),
    ...(input.errorMessage
      ? { errorMessage: redactSensitiveString(input.errorMessage, 240) }
      : {}),
    ...(input.entityId
      ? { entityId: redactSensitiveString(input.entityId, 128) }
      : {}),
  };

  const cleanMeta = sanitizeLogMeta(input.meta);
  if (cleanMeta) {
    entry.meta = cleanMeta;
  }

  const serialized = JSON.stringify(entry);
  const sink = globalLogger.__turanLogSink;
  if (sink) {
    sink(entry, serialized);
  } else {
    defaultEmit(entry, serialized);
  }
  return entry;
}

export const logger = {
  debug(input: Omit<StructuredLogInput, "level">) {
    if (process.env.LOG_LEVEL !== "debug" && process.env.AI_DEBUG !== "1") {
      return null;
    }
    return writeStructuredLog({ ...input, level: "debug" });
  },
  info(input: Omit<StructuredLogInput, "level">) {
    return writeStructuredLog({ ...input, level: "info" });
  },
  warn(input: Omit<StructuredLogInput, "level">) {
    return writeStructuredLog({ ...input, level: "warn" });
  },
  error(input: Omit<StructuredLogInput, "level">) {
    return writeStructuredLog({ ...input, level: "error" });
  },
};
