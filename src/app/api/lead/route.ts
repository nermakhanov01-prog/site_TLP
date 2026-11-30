import { NextRequest, NextResponse } from "next/server";
import {
  InvalidJsonError,
  invalidJsonResponse,
  readJsonObject,
} from "@/lib/http";
import { submitLead } from "@/lib/leads";
import { isValidKzPhone } from "@/lib/phone";
import { clientKey, rateLimit } from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  const limited = rateLimit(clientKey(request, "lead"), 25, 60_000);
  if (!limited.ok) {
    return NextResponse.json(
      { ok: false, error: "rate_limited" },
      {
        status: 429,
        headers: { "Retry-After": String(limited.retryAfterSec) },
      }
    );
  }

  try {
    const data = await readJsonObject(request, { maxBytes: 65_536 });
    const name = String(data.name || "").trim();
    const phone = String(data.phone || "").trim();
    const message = data.message ? String(data.message).trim() : undefined;
    const locale = String(data.locale || "ru");
    const source = String(data.source || "website");
    const answers =
      data.answers &&
      typeof data.answers === "object" &&
      !Array.isArray(data.answers)
        ? (data.answers as Record<string, string>)
        : undefined;
    const headerIdempotency = request.headers.get("idempotency-key");
    const idempotencyKey =
      typeof headerIdempotency === "string" && headerIdempotency.trim()
        ? headerIdempotency.trim()
        : typeof data.idempotencyKey === "string"
          ? data.idempotencyKey.trim()
          : undefined;

    if (!name || !isValidKzPhone(phone)) {
      return NextResponse.json(
        { ok: false, error: "invalid_fields" },
        { status: 400 }
      );
    }

    const result = await submitLead({
      name,
      phone,
      message,
      locale,
      source,
      answers,
      idempotencyKey,
    });

    return NextResponse.json({
      ok: true,
      id: result.lead.id,
      mode: result.mode,
    });
  } catch (error) {
    if (error instanceof InvalidJsonError) {
      return invalidJsonResponse();
    }
    if (error instanceof Error && error.message === "invalid_fields") {
      return NextResponse.json(
        { ok: false, error: "invalid_fields" },
        { status: 400 }
      );
    }
    console.error("[api/lead]", error);
    return NextResponse.json(
      { ok: false, error: "server_error" },
      { status: 500 }
    );
  }
}
