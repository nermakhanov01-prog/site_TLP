import type { AIDegradedReason } from "./types";

export class AIValidationError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message || code);
    this.name = "AIValidationError";
    this.code = code;
  }
}

export class AIAbortError extends Error {
  readonly code = "client_aborted";

  constructor(message = "ai_request_aborted") {
    super(message);
    this.name = "AbortError";
  }
}

export class AIGuardrailError extends Error {
  readonly code: string;
  readonly moduleName: string;
  readonly status: number;

  constructor(
    moduleName: string,
    code = "guardrail_failed",
    status = 503,
    message?: string
  ) {
    super(message || `${code}:${moduleName}`);
    this.name = "AIGuardrailError";
    this.moduleName = moduleName;
    this.code = code;
    this.status = status;
  }
}

export class AIChannelDisabledError extends AIGuardrailError {
  readonly channel: string;

  constructor(channel: string) {
    super(
      "channel-access",
      "channel_disabled",
      403,
      `AI channel "${channel}" is disabled`
    );
    this.name = "AIChannelDisabledError";
    this.channel = channel;
  }
}

export type AIProviderErrorCode = Extract<
  AIDegradedReason,
  | "api_key_missing"
  | "budget_exceeded"
  | "provider_timeout"
  | "provider_rate_limited"
  | "provider_error"
  | "invalid_provider_response"
>;

export class AIProviderError extends Error {
  readonly code: AIProviderErrorCode;
  readonly provider: string;
  readonly status?: number;
  readonly retryable: boolean;
  readonly retryAfterSec?: number;

  constructor(
    code: AIProviderErrorCode,
    options: {
      provider?: string;
      status?: number;
      retryable?: boolean;
      retryAfterSec?: number;
      message?: string;
    } = {}
  ) {
    super(options.message || code);
    this.name = "AIProviderError";
    this.code = code;
    this.provider = options.provider || "unknown";
    this.status = options.status;
    this.retryable = options.retryable ?? false;
    this.retryAfterSec = options.retryAfterSec;
  }
}

export function isAbortError(error: unknown): boolean {
  if (error instanceof AIAbortError) return true;
  if (error instanceof Error) {
    return (
      error.name === "AbortError" ||
      error.message === "openai_client_aborted" ||
      error.message === "ai_request_aborted"
    );
  }
  return false;
}

/**
 * Logs only safe structured diagnostic metadata — never logs client messages,
 * document contents, tool arguments, or API keys.
 */
export function logSafeAIDiagnostic(
  scope: string,
  error: unknown,
  meta?: Record<string, unknown>
): void {
  const errName = error instanceof Error ? error.name : typeof error;
  const errCode =
    error instanceof AIProviderError ||
    error instanceof AIGuardrailError ||
    error instanceof AIValidationError
      ? error.code
      : typeof (error as { code?: unknown })?.code === "string"
        ? (error as { code: string }).code
        : undefined;
  const status =
    error instanceof AIProviderError || error instanceof AIGuardrailError
      ? error.status
      : undefined;

  console.error(
    `[ai-core:${scope}]`,
    JSON.stringify({
      errorName: errName,
      ...(errCode ? { code: errCode } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(meta || {}),
    })
  );
}
