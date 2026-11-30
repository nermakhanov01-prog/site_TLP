import { NextRequest, NextResponse } from "next/server";
import { aiCore, AIValidationError } from "@/core/ai";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import {
  InvalidJsonError,
  invalidJsonResponse,
  readJsonObject,
  rejectCrossOrigin,
} from "@/lib/http";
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
 * Once any cap is reached, the chat gracefully falls back to rule-based replies instead of failing.
 * `0` disables a specific cap.
 */
function llmBudgetSpent(identity: ClientIdentity, isAdmin: boolean): boolean {
  if (!isAdmin) {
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

function sanitizeClientSessionId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^[a-zA-Z0-9_-]{8,64}$/.test(trimmed)) return null;
  return trimmed;
}

export async function POST(request: NextRequest) {
  const identity = resolveClientIdentity(request);
  const ip = identity.key;

  // Broad per-client limit (high enough for mobile CGNAT / shared office Wi-Fi)
  const ipLimit = identity.source === "unverified" ? 60 : 90;
  const ipLimited = rateLimit(`chat-ip:${ip}`, ipLimit, 60_000);
  if (!ipLimited.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { "Retry-After": String(ipLimited.retryAfterSec) },
      }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(request);
  } catch (err) {
    if (err instanceof InvalidJsonError) return invalidJsonResponse();
    return NextResponse.json({ error: "invalid_payload" }, { status: 400 });
  }

  const clientSid = sanitizeClientSessionId(body.sessionId);
  const sessionKey = clientSid ? `chat:${ip}:${clientSid}` : `chat:${ip}`;

  // Per-session rate limit so individual browser tabs stay bounded without blocking neighbors on CGNAT
  const sessionLimited = rateLimit(sessionKey, 25, 60_000);
  if (!sessionLimited.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { "Retry-After": String(sessionLimited.retryAfterSec) },
      }
    );
  }

  try {
    // Never trust unauthenticated or cross-origin requests to escalate into privileged admin channel
    const wantsAdmin = body.channel === "admin";
    const isAdmin =
      wantsAdmin && rejectCrossOrigin(request) === null
        ? await isAdminAuthenticated(request).catch(() => false)
        : false;
    const channel = isAdmin ? "admin" : "web";
    const fallbackOnly = llmBudgetSpent(identity, isAdmin);

    const result = await aiCore.run({
      channel,
      fallbackOnly,
      sessionId: sessionKey,
      locale: typeof body.locale === "string" ? body.locale : "ru",
      message: typeof body.message === "string" ? body.message : "",
      history: Array.isArray(body.messages) ? body.messages : [],
      attachments: Array.isArray(body.attachments) ? body.attachments : [],
      signal: request.signal,
    });

    return NextResponse.json({
      reply: result.reply,
      actions: result.actions,
      provider: result.provider,
      // Extracted document text: the widget sends it back in history so follow-up
      // questions keep the context of the uploaded PDF/DOCX.
      documents: result.attachments ?? [],
    });
  } catch (error) {
    if (error instanceof AIValidationError) {
      return NextResponse.json({ error: "invalid_message" }, { status: 400 });
    }
    console.error("[api/chat]", error);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
