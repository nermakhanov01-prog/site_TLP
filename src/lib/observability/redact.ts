/**
 * Centralized redaction & masking for structured logs and diagnostics.
 * Guarantees passwords, tokens, webhook URLs, cookies, client PII, and document
 * contents are never emitted into logs or monitoring snapshots.
 */

const MAX_STRING_LEN = 300;
const MAX_DEPTH = 4;

const SENSITIVE_KEY_RE =
  /(pass(word|wd)?|secret|token|cookie|authorization|auth_header|webhook|api[_-]?key|private[_-]?key|session|phone|tel|email|mail|bin|iin|iban|bik|customer|client_name|full_name|address|contact|message|document|content|payload|body|buffer|snapshot|pdf_bytes|raw_text|answers|prompt)/i;

const SAFE_KEY_WHITELIST = new Set([
  "requestId",
  "correlationId",
  "entityId",
  "invoiceId",
  "orderId",
  "leadId",
  "outboxId",
  "module",
  "operation",
  "status",
  "httpStatus",
  "errorCode",
  "errorMessage",
  "errorName",
  "duration",
  "durationMs",
  "level",
  "timestamp",
  "route",
  "method",
  "destination",
  "templateId",
  "model",
  "provider",
  "category",
  "severity",
  "occurrences",
  "count",
  "recovered",
  "dispatched",
  "activeCount",
  "signal",
  "retryAfterSec",
  "attemptNumber",
  "kind",
  "currency",
  "locale",
]);

/** Masks sensitive substrings inside any arbitrary log string. */
export function redactSensitiveString(input: string, maxLen = MAX_STRING_LEN): string {
  let out = String(input);

  // Bitrix24 webhook URLs (e.g. https://domain.bitrix24.kz/rest/1/abc123/crm.lead.add.json)
  out = out.replace(
    /https?:\/\/[^\s"'<>]+\/rest\/\d+\/[A-Za-z0-9_-]+\/[^\s"'<>]*/gi,
    "[REDACTED_BITRIX_WEBHOOK]"
  );

  // Telegram Bot API URLs and bot tokens (bot123456:ABC...)
  out = out.replace(
    /https?:\/\/api\.telegram\.org\/bot[0-9]+:[A-Za-z0-9_-]+[^\s"'<>]*/gi,
    "[REDACTED_TELEGRAM_URL]"
  );
  out = out.replace(/\b(?:bot)?\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, "[REDACTED_BOT_TOKEN]");

  // OpenAI / Bearer / generic API keys
  out = out.replace(/\bsk-(?:proj-)?[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]");
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}\b/gi, "Bearer [REDACTED]");
  out = out.replace(/\bBasic\s+[A-Za-z0-9+/=]{8,}\b/gi, "Basic [REDACTED]");

  // Cookies & session tokens
  out = out.replace(
    /\b(turan_admin_session|session_token|set-cookie|cookie)\s*[:=]\s*[^\s;,]+/gi,
    "$1=[REDACTED]"
  );

  // Generic URL query secrets (?token=..., &key=..., &password=..., &auth=...)
  out = out.replace(
    /([?&](?:token|key|api_key|apikey|secret|password|auth|access_token)=)[^&\s"'<>]+/gi,
    "$1[REDACTED]"
  );

  // URL basic auth credentials (https://user:pass@host)
  out = out.replace(/(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi, "$1[REDACTED]@");

  // Email addresses (PII)
  out = out.replace(
    /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,120}\.[A-Za-z]{2,12}\b/g,
    "[REDACTED_EMAIL]"
  );

  // KZ IBAN (KZ + 18 alphanumeric chars)
  out = out.replace(/\bKZ\d{2}[A-Z0-9]{16}\b/gi, "[REDACTED_IBAN]");

  // Phone numbers (+7 7XX ..., 8 7XX ..., international +XX ...)
  out = out.replace(
    /(?<!\w)(?:\+?\d[\d\s()-]{8,16}\d)(?!\w)/g,
    (match) => {
      const digits = match.replace(/\D/g, "");
      if (digits.length >= 10 && digits.length <= 15) {
        return "[REDACTED_PHONE]";
      }
      return match;
    }
  );

  // 12-digit BIN/IIN sequences
  out = out.replace(/\b\d{12}\b/g, "[REDACTED_BIN_IIN]");

  // Strip control characters and collapse newlines for single-line JSON safety
  out = out.replace(/[\r\n\t]+/g, " ").replace(/[\u0000-\u001f\u007f]/g, "");

  if (out.length > maxLen) {
    return `${out.slice(0, maxLen - 1)}…`;
  }
  return out;
}

/** Recursively sanitizes any object/array for safe structured JSON logging. */
export function sanitizeLogValue(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "boolean" || typeof value === "number") {
    return Number.isFinite(value as number) || typeof value === "boolean"
      ? value
      : String(value);
  }
  if (typeof value === "string") {
    return redactSensitiveString(value);
  }
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) {
    return `[REDACTED_BINARY:${value.byteLength}B]`;
  }
  if (value instanceof Error) {
    return {
      errorName: value.name,
      errorMessage: redactSensitiveString(value.message),
    };
  }
  if (depth >= MAX_DEPTH) {
    return "[TRUNCATED]";
  }
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((item) => sanitizeLogValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>).slice(0, 30)) {
      if (!SAFE_KEY_WHITELIST.has(key) && SENSITIVE_KEY_RE.test(key)) {
        out[key] = "[REDACTED]";
      } else {
        out[key] = sanitizeLogValue(val, depth + 1);
      }
    }
    return out;
  }
  return String(value);
}

export function sanitizeLogMeta(
  meta: Record<string, unknown> | undefined
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const sanitized = sanitizeLogValue(meta, 0);
  if (sanitized && typeof sanitized === "object" && !Array.isArray(sanitized)) {
    const obj = sanitized as Record<string, unknown>;
    return Object.keys(obj).length > 0 ? obj : undefined;
  }
  return undefined;
}
