import type { ChannelConfigStatus } from "./types";

const MAX_SAFE_ERROR_CHARS = 280;
const MAX_RETRY_AFTER_MS = 60 * 60 * 1000; // cap Retry-After at 1 hour

/**
 * Scrubs secret tokens, webhook URLs, API credentials, control characters, and phone numbers
 * from raw external error messages before persisting in SQLite or returning to Admin UI.
 */
export function sanitizeIntegrationError(
  raw: unknown,
  maxLen = MAX_SAFE_ERROR_CHARS
): string {
  const text =
    raw instanceof Error
      ? `${raw.name !== "Error" ? `${raw.name}: ` : ""}${raw.message}`
      : typeof raw === "string"
        ? raw
        : "Ошибка внешней интеграции";

  const cleaned = text
    // Strip Telegram bot tokens: bot123456789:ABC-DEF...
    .replace(/bot\d{6,14}:[A-Za-z0-9_-]{15,}/gi, "bot[REDACTED]")
    // Strip Bitrix24 webhook secret path segments: /rest/<user>/<secret>/
    .replace(/\/rest\/\d+\/[^/\s"']+/gi, "/rest/[REDACTED]")
    // Strip full URLs with query/path secrets, keeping only scheme+host
    .replace(/https?:\/\/([^/\s"']+)[^\s"']*/gi, "https://$1/[REDACTED]")
    // Strip Bearer / sk- tokens if any gateway echoes headers
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/\bsk-[A-Za-z0-9_-]{12,}\b/g, "[REDACTED]")
    // Mask KZ phone numbers in error strings to prevent PII duplication
    .replace(/(?:\+7|8)[\s(-]*7\d{2}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g, "[PHONE]")
    // Strip control chars and collapse whitespace
    .replace(/[\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (!cleaned) return "Ошибка внешней интеграции";
  return cleaned.length > maxLen
    ? `${cleaned.slice(0, maxLen - 1).trimEnd()}…`
    : cleaned;
}

/**
 * Parses HTTP `Retry-After` header (seconds or HTTP-date) or JSON `retry_after` seconds.
 */
export function parseRetryAfterMs(
  retryAfterHeader: string | null | undefined,
  bodyRetryAfterSec?: unknown,
  nowMs = Date.now()
): number | undefined {
  if (typeof bodyRetryAfterSec === "number" && Number.isFinite(bodyRetryAfterSec) && bodyRetryAfterSec > 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(bodyRetryAfterSec * 1000));
  }
  if (typeof bodyRetryAfterSec === "string" && /^\d+(\.\d+)?$/.test(bodyRetryAfterSec.trim())) {
    const sec = Number(bodyRetryAfterSec.trim());
    if (sec > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(sec * 1000));
  }

  const header = retryAfterHeader?.trim();
  if (!header) return undefined;

  if (/^\d+(\.\d+)?$/.test(header)) {
    const sec = Number(header);
    if (sec > 0) return Math.min(MAX_RETRY_AFTER_MS, Math.ceil(sec * 1000));
    return undefined;
  }

  const parsedDateMs = Date.parse(header);
  if (Number.isFinite(parsedDateMs) && parsedDateMs > nowMs) {
    return Math.min(MAX_RETRY_AFTER_MS, parsedDateMs - nowMs);
  }
  return undefined;
}

function isAllowedWebhookProtocol(parsed: URL): boolean {
  if (parsed.protocol === "https:") return true;
  if (
    parsed.protocol === "http:" &&
    process.env.NODE_ENV !== "production" &&
    (parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "[::1]")
  ) {
    return true;
  }
  return false;
}

/**
 * Validates and parses `BITRIX24_WEBHOOK_URL`, deriving both `addUrl` (`crm.lead.add.json`)
 * and `listUrl` (`crm.lead.list.json`) when the webhook follows Bitrix24 REST conventions.
 */
export function parseBitrixWebhookUrls(rawUrl?: string):
  | {
      ok: true;
      host: string;
      addUrl: string;
      listUrl: string | null;
    }
  | {
      ok: false;
      errorCode: string;
      errorMessage: string;
    } {
  const raw = (rawUrl ?? process.env.BITRIX24_WEBHOOK_URL ?? "").trim();
  if (!raw) {
    return {
      ok: false,
      errorCode: "bitrix_webhook_missing",
      errorMessage:
        "Интеграция Bitrix24 не настроена: переменная BITRIX24_WEBHOOK_URL не задана.",
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      errorCode: "bitrix_webhook_invalid",
      errorMessage:
        "Некорректный формат BITRIX24_WEBHOOK_URL (ожидается валидный HTTPS URL входящего вебхука).",
    };
  }

  if (!isAllowedWebhookProtocol(parsed) || parsed.username || parsed.password) {
    return {
      ok: false,
      errorCode: "bitrix_webhook_insecure",
      errorMessage:
        "BITRIX24_WEBHOOK_URL должен использовать протокол https:// без встроенных учётных данных.",
    };
  }

  const pathname = parsed.pathname.replace(/\/+$/, "");
  let addUrl: string;
  let listUrl: string | null = null;

  if (/\/crm\.lead\.add(?:\.json)?$/i.test(pathname)) {
    addUrl = parsed.toString();
    const basePath = pathname.replace(/\/crm\.lead\.add(?:\.json)?$/i, "");
    const sibling = new URL(parsed.toString());
    sibling.pathname = `${basePath}/crm.lead.list.json`;
    sibling.search = "";
    listUrl = sibling.toString();
  } else if (/\/rest\/\d+\/[^/]+$/i.test(pathname)) {
    const addTarget = new URL(parsed.toString());
    addTarget.pathname = `${pathname}/crm.lead.add.json`;
    addUrl = addTarget.toString();

    const listTarget = new URL(parsed.toString());
    listTarget.pathname = `${pathname}/crm.lead.list.json`;
    listTarget.search = "";
    listUrl = listTarget.toString();
  } else {
    // Custom gateway URL: use as-is for add; list reconciliation may not be supported
    addUrl = parsed.toString();
    listUrl = null;
  }

  return {
    ok: true,
    host: parsed.host,
    addUrl,
    listUrl,
  };
}

/**
 * Returns non-secret configuration diagnostics for the Admin «Интеграции» panel.
 */
export function inspectIntegrationsConfig(): ChannelConfigStatus {
  const bitrix = parseBitrixWebhookUrls();
  const botToken = (process.env.TELEGRAM_BOT_TOKEN || "").trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || "").trim();

  const tgConfigured = Boolean(botToken && chatId);
  let tgStatusMessage = "Подключён (TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID заданы)";
  if (!botToken && !chatId) {
    tgStatusMessage =
      "Не настроен: отсутствуют TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID";
  } else if (!botToken) {
    tgStatusMessage = "Не настроен: отсутствует TELEGRAM_BOT_TOKEN";
  } else if (!chatId) {
    tgStatusMessage = "Не настроен: отсутствует TELEGRAM_CHAT_ID";
  }

  return {
    bitrix24: bitrix.ok
      ? {
          configured: true,
          host: bitrix.host,
          reconcileSupportedHint: Boolean(bitrix.listUrl),
          statusMessage: `Подключён (${bitrix.host})`,
        }
      : {
          configured: false,
          host: null,
          reconcileSupportedHint: false,
          statusMessage: bitrix.errorMessage,
        },
    telegram: {
      configured: tgConfigured,
      statusMessage: tgStatusMessage,
    },
  };
}
