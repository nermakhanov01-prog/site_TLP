import { NextResponse } from "next/server";
import { isPdfError } from "@/core/pdf/errors";
import { assertSameOriginRequest } from "@/core/pdf/permissions";
import { clientKey, rateLimit } from "@/lib/rate-limit";

export class InvalidJsonError extends Error {
  constructor() {
    super("invalid_json");
    this.name = "InvalidJsonError";
  }
}

/**
 * Safely parses a JSON object body from a Request.
 * Throws `InvalidJsonError` on malformed JSON, non-object payloads, or oversized bodies.
 */
export async function readJsonObject(
  request: Request,
  options?: { maxBytes?: number }
): Promise<Record<string, unknown>> {
  const maxBytes = options?.maxBytes ?? 9_000_000;
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new InvalidJsonError();
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    throw new InvalidJsonError();
  }

  if (Buffer.byteLength(rawText, "utf8") > maxBytes) {
    throw new InvalidJsonError();
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new InvalidJsonError();
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new InvalidJsonError();
  }

  return parsed as Record<string, unknown>;
}

export function invalidJsonResponse() {
  return NextResponse.json({ error: "invalid_json" }, { status: 400 });
}

/** CSRF guard for cookie-authenticated mutations: 403 response for cross-site requests, else `null`. */
export function rejectCrossOrigin(request: Request): NextResponse | null {
  try {
    assertSameOriginRequest(request);
    return null;
  } catch (error) {
    if (isPdfError(error)) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
    throw error;
  }
}

/** Per-client rate limit helper returning 429 JSON with `Retry-After` when exceeded. */
export function enforceRateLimit(
  request: Request,
  prefix: string,
  limit: number,
  windowMs: number
): NextResponse | null {
  const key = clientKey(request, prefix);
  const res = rateLimit(key, limit, windowMs);
  if (!res.ok) {
    console.warn(
      "[security:rate_limit_exceeded]",
      JSON.stringify({
        prefix,
        bucket: key,
        retryAfterSec: res.retryAfterSec,
        at: new Date().toISOString(),
      })
    );
    return NextResponse.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: {
          "Retry-After": String(res.retryAfterSec),
          "Cache-Control": "no-store",
        },
      }
    );
  }
  return null;
}
