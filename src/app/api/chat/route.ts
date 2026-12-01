import { NextRequest } from "next/server";
import { aiCore } from "@/core/ai";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import {
  type ClientIdentity,
  rateLimit,
  resolveClientIdentity,
} from "@/lib/rate-limit";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function readLimit(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/**
 * Protects paid OpenAI API spend across four independent layers:
 * 1. Hourly per-client burst cap (`AI_HOURLY_LLM_LIMIT_PER_IP`, default 60)
 * 2. Hourly global spend cap (`AI_HOURLY_LLM_LIMIT`, default 300)
 * 3. Daily per-client cap (`AI_DAILY_LLM_LIMIT_PER_IP`, default 300; capped at 100 for unverified IPs)
 * 4. Daily global spend cap (`AI_DAILY_LLM_LIMIT`, default 3000)
 *
 * Once any cap is reached, the chat explicitly switches to `autoresponder_limited`
 * (or `document_analysis_unavailable` when files are attached) instead of masquerading as full AI.
 * `0` disables a specific cap.
 */
function llmBudgetSpent(identity: ClientIdentity): boolean {
  const hourlyPerIp = readLimit("AI_HOURLY_LLM_LIMIT_PER_IP", 60);
  if (
    hourlyPerIp > 0 &&
    !rateLimit(`chat-llm-hour-ip:${identity.key}`, hourlyPerIp, HOUR_MS).ok
  ) {
    console.warn(
      "[security:openai_budget_cap]",
      JSON.stringify({ tier: "hourly_ip", key: identity.key, limit: hourlyPerIp })
    );
    return true;
  }

  const dailyPerIpRaw = readLimit("AI_DAILY_LLM_LIMIT_PER_IP", 300);
  const dailyUnverified = readLimit(
    "AI_DAILY_LLM_LIMIT_UNVERIFIED",
    dailyPerIpRaw > 0 ? Math.min(dailyPerIpRaw, 100) : 0
  );
  const effectiveDailyPerClient =
    identity.source === "unverified" ? dailyUnverified : dailyPerIpRaw;

  if (
    effectiveDailyPerClient > 0 &&
    !rateLimit(
      `chat-llm-day-ip:${identity.key}`,
      effectiveDailyPerClient,
      DAY_MS
    ).ok
  ) {
    console.warn(
      "[security:openai_budget_cap]",
      JSON.stringify({
        tier: "daily_client",
        source: identity.source,
        key: identity.key,
        limit: effectiveDailyPerClient,
      })
    );
    return true;
  }

  const hourlyGlobal = readLimit("AI_HOURLY_LLM_LIMIT", 300);
  if (
    hourlyGlobal > 0 &&
    !rateLimit("chat-llm-hour-global", hourlyGlobal, HOUR_MS).ok
  ) {
    console.warn(
      "[security:openai_budget_cap]",
      JSON.stringify({ tier: "hourly_global", limit: hourlyGlobal })
    );
    return true;
  }

  const dailyGlobal = readLimit("AI_DAILY_LLM_LIMIT", 3000);
  if (
    dailyGlobal > 0 &&
    !rateLimit("chat-llm-day-global", dailyGlobal, DAY_MS).ok
  ) {
    console.warn(
      "[security:openai_budget_cap]",
      JSON.stringify({ tier: "daily_global", limit: dailyGlobal })
    );
    return true;
  }

  return false;
}

function sanitizeClientToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(trimmed)) return null;
  return trimmed;
}

export async function POST(request: NextRequest) {
  const identity = resolveClientIdentity(request);
  const ip = identity.key;

  return runApiRoute(
    request,
    {
      routeName: "api/chat:POST",
      beforeBody: () => {
        // Broad per-client limit (high enough for mobile CGNAT / shared office Wi-Fi)
        const ipLimit = identity.source === "unverified" ? 60 : 90;
        const ipLimited = rateLimit(`chat-ip:${ip}`, ipLimit, 60_000);
        if (!ipLimited.ok) {
          throw new ApiError(
            "rate_limited",
            429,
            "Слишком много сообщений в чат. Подождите немного.",
            { retryAfterSec: ipLimited.retryAfterSec, retryable: true }
          );
        }
      },
      body: { maxBytes: 9_000_000, requireObject: true },
    },
    async ({ body, requestId }) => {
      const payload = body as Record<string, unknown>;

      // Unused administrative AI channel is explicitly disabled (fail-closed)
      if (payload.channel === "admin") {
        throw new ApiError(
          "channel_disabled",
          403,
          "Административный AI-канал не активирован.",
          { retryable: false }
        );
      }

      const clientSid = sanitizeClientToken(payload.sessionId);
      const sessionKey = clientSid ? `chat:${ip}:${clientSid}` : `chat:${ip}`;

      // Per-session rate limit so individual browser tabs stay bounded without blocking neighbors on CGNAT
      const sessionLimited = rateLimit(sessionKey, 25, 60_000);
      if (!sessionLimited.ok) {
        throw new ApiError(
          "rate_limited",
          429,
          "Слишком много сообщений подряд. Подождите минуту.",
          { retryAfterSec: sessionLimited.retryAfterSec, retryable: true }
        );
      }

      const turnId = sanitizeClientToken(payload.turnId) ?? undefined;
      const rawAnchor = Number(payload.turnTimestampMs);
      const turnTimestampMs =
        Number.isFinite(rawAnchor) &&
        rawAnchor > 0 &&
        Math.abs(Date.now() - rawAnchor) < DAY_MS
          ? rawAnchor
          : undefined;

      const fallbackOnly = llmBudgetSpent(identity);

      const result = await aiCore.run({
        channel: "web",
        fallbackOnly,
        sessionId: sessionKey,
        turnId,
        metadata: turnTimestampMs ? { turnTimestampMs } : undefined,
        locale: typeof payload.locale === "string" ? payload.locale : "ru",
        message: typeof payload.message === "string" ? payload.message : "",
        history: Array.isArray(payload.messages) ? payload.messages : [],
        attachments: Array.isArray(payload.attachments)
          ? payload.attachments
          : [],
        signal: request.signal,
      });

      return apiJsonOk(
        {
          reply: result.reply,
          actions: result.actions,
          provider: result.provider,
          mode: result.mode,
          isFallback: result.isFallback,
          ...(result.degradedReason
            ? { degradedReason: result.degradedReason }
            : {}),
          ...(result.notice ? { notice: result.notice } : {}),
          documents: result.attachments ?? [],
        },
        200,
        { requestId }
      );
    }
  );
}
