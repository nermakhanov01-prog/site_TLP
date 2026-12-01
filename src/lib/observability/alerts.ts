import { logger } from "./logger";
import { redactSensitiveString } from "./redact";

export type AlertCategory =
  | "outbox_backlog"
  | "api_error_spike"
  | "db_unavailable"
  | "pdf_generation_failure"
  | "backup_failure"
  | "worker_stopped"
  | "auth_suspicious_activity";

export type AlertSeverity = "warning" | "critical";

export type SystemAlertRecord = {
  id: string;
  category: AlertCategory;
  dedupKey: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  firstSeenAt: string;
  lastSeenAt: string;
  lastDispatchedAt: string;
  occurrences: number;
  suppressedCount: number;
  channels: string[];
  resolvedAt: string | null;
};

export type AlertDispatchInput = {
  category: AlertCategory;
  dedupKey: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  /** True when the alert itself involves Telegram outage (forces Telegram channel bypass). */
  isTelegramRelated?: boolean;
  /** Optional override for deterministic tests. */
  nowMs?: number;
  cooldownMs?: number;
  meta?: Record<string, unknown>;
};

export type AlertDispatchResult = {
  alert: SystemAlertRecord;
  dispatched: boolean;
  suppressed: boolean;
  channelsAttempted: string[];
};

type AlertTransport = {
  sendWebhook?: (url: string, payload: Record<string, unknown>) => Promise<boolean>;
  sendTelegram?: (text: string) => Promise<boolean>;
};

type AlertStoreState = {
  alerts: Map<string, SystemAlertRecord>;
  transport: AlertTransport;
  telegramDegraded: boolean;
};

const MAX_STORED_ALERTS = 100;
const DEFAULT_COOLDOWN_MS = 15 * 60 * 1000;

const globalAlerts = globalThis as unknown as {
  __turanAlertStore?: AlertStoreState;
};

function getAlertStore(): AlertStoreState {
  if (!globalAlerts.__turanAlertStore) {
    globalAlerts.__turanAlertStore = {
      alerts: new Map(),
      transport: {},
      telegramDegraded: false,
    };
  }
  return globalAlerts.__turanAlertStore;
}

function getDefaultCooldownMs(): number {
  const raw = Number(process.env.ALERT_COOLDOWN_MS);
  if (Number.isFinite(raw) && raw >= 1_000) {
    return Math.min(24 * 60 * 60 * 1000, Math.floor(raw));
  }
  return DEFAULT_COOLDOWN_MS;
}

/** Test / runtime hook to inject custom alert transports (webhook/telegram). */
export function configureAlertTransport(transport: AlertTransport): void {
  getAlertStore().transport = transport;
}

export function setAlertTelegramDegraded(degraded: boolean): void {
  getAlertStore().telegramDegraded = degraded;
}

export function resetAlertsStore(): void {
  const store = getAlertStore();
  store.alerts.clear();
  store.telegramDegraded = false;
  store.transport = {};
}

async function defaultWebhookSend(
  url: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  if (process.env.NODE_ENV === "test") return false;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

async function defaultTelegramAlertSend(text: string): Promise<boolean> {
  if (process.env.NODE_ENV === "test") return false;
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim();
  if (!token || !chatId) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Emits a deduplicated, rate-limited operational alert across resilient channels:
 * 1. Always logged as structured JSON (`module: "alerts"`).
 * 2. Stored in the Admin Panel alert feed.
 * 3. Sent to `ALERT_WEBHOOK_URL` if configured (independent of Telegram).
 * 4. Sent to Telegram ONLY if configured, healthy, and the alert is NOT Telegram-related.
 */
export function emitSystemAlert(input: AlertDispatchInput): AlertDispatchResult {
  const store = getAlertStore();
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const cooldownMs = input.cooldownMs ?? getDefaultCooldownMs();
  const key = `${input.category}:${input.dedupKey}`;

  const safeTitle = redactSensitiveString(input.title, 120);
  const safeMessage = redactSensitiveString(input.message, 240);

  const existing = store.alerts.get(key);
  if (existing && !existing.resolvedAt) {
    const elapsedMs = nowMs - new Date(existing.lastDispatchedAt).getTime();
    existing.occurrences += 1;
    existing.lastSeenAt = nowIso;
    existing.severity =
      existing.severity === "critical" || input.severity === "critical"
        ? "critical"
        : "warning";
    existing.title = safeTitle;
    existing.message = safeMessage;

    if (elapsedMs < cooldownMs) {
      existing.suppressedCount += 1;
      return {
        alert: { ...existing },
        dispatched: false,
        suppressed: true,
        channelsAttempted: [],
      };
    }

    existing.lastDispatchedAt = nowIso;
  }

  const channelsAttempted: string[] = ["json_log", "admin_panel"];

  const record: SystemAlertRecord =
    existing && !existing.resolvedAt
      ? existing
      : {
          id: `${input.category}-${nowMs.toString(36)}`,
          category: input.category,
          dedupKey: input.dedupKey,
          severity: input.severity,
          title: safeTitle,
          message: safeMessage,
          firstSeenAt: nowIso,
          lastSeenAt: nowIso,
          lastDispatchedAt: nowIso,
          occurrences: 1,
          suppressedCount: 0,
          channels: channelsAttempted,
          resolvedAt: null,
        };

  store.alerts.set(key, record);
  if (store.alerts.size > MAX_STORED_ALERTS) {
    const oldestKey = store.alerts.keys().next().value;
    if (oldestKey) store.alerts.delete(oldestKey);
  }

  // Channel 1: Always emit structured JSON log (independent of external services)
  logger[input.severity === "critical" ? "error" : "warn"]({
    module: "alerts",
    operation: `alert.${input.category}`,
    status: input.severity,
    errorCode: input.category,
    errorMessage: safeMessage,
    meta: {
      dedupKey: input.dedupKey,
      occurrences: record.occurrences,
      suppressedCount: record.suppressedCount,
      ...(input.meta ?? {}),
    },
  });

  // Channel 3: Independent alert webhook (works even when Telegram is down)
  const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
  if (webhookUrl) {
    channelsAttempted.push("webhook");
    const sendHook = store.transport.sendWebhook ?? defaultWebhookSend;
    void sendHook(webhookUrl, {
      id: record.id,
      category: record.category,
      severity: record.severity,
      title: safeTitle,
      message: safeMessage,
      occurrences: record.occurrences,
      timestamp: nowIso,
    }).catch(() => undefined);
  }

  // Channel 4: Optional Telegram — NEVER relied on exclusively and NEVER used for Telegram outages
  const tgConfigured = Boolean(
    process.env.TELEGRAM_BOT_TOKEN?.trim() && process.env.TELEGRAM_CHAT_ID?.trim()
  );
  const canUseTelegram =
    !input.isTelegramRelated &&
    !store.telegramDegraded &&
    (tgConfigured || Boolean(store.transport.sendTelegram));

  if (canUseTelegram) {
    channelsAttempted.push("telegram");
    const sendTg = store.transport.sendTelegram ?? defaultTelegramAlertSend;
    const text = `[${input.severity.toUpperCase()}] ${safeTitle}\n${safeMessage}\nКатегория: ${input.category} (повторов: ${record.occurrences})`;
    void sendTg(text).catch(() => undefined);
  }

  record.channels = [...channelsAttempted];

  return {
    alert: { ...record },
    dispatched: true,
    suppressed: false,
    channelsAttempted,
  };
}

export function resolveSystemAlert(category: AlertCategory, dedupKey: string): void {
  const store = getAlertStore();
  const key = `${category}:${dedupKey}`;
  const existing = store.alerts.get(key);
  if (existing && !existing.resolvedAt) {
    existing.resolvedAt = new Date().toISOString();
  }
}

export function listSystemAlerts(options?: { includeResolved?: boolean }): SystemAlertRecord[] {
  const store = getAlertStore();
  const all = Array.from(store.alerts.values());
  const filtered = options?.includeResolved
    ? all
    : all.filter((a) => a.resolvedAt === null);
  return filtered
    .sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
    .map((a) => ({ ...a }));
}
