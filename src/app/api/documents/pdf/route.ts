import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import {
  assertSameOriginRequest,
  isPdfError,
  PdfError,
  pdfEngine,
} from "@/core/pdf";
import {
  MAX_REQUEST_BYTES,
  PDF_RATE_LIMIT_MAX,
  PDF_RATE_LIMIT_WINDOW_MS,
} from "@/core/pdf/limits";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function errorJson(error: PdfError) {
  const headers: Record<string, string> = {
    "Cache-Control": "private, no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (error.retryAfterSec) {
    headers["Retry-After"] = String(error.retryAfterSec);
  }
  return NextResponse.json(
    {
      error: error.code,
      message: error.publicMessage,
    },
    { status: error.status, headers }
  );
}

async function readStreamBounded(
  request: NextRequest,
  maxBytes: number
): Promise<string> {
  const stream = request.body;
  if (!stream) return "";

  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new PdfError(
          "payload_too_large",
          413,
          "Размер запроса превышает допустимый лимит"
        );
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    if (isPdfError(error)) throw error;
    throw new PdfError("invalid_json", 400, "Не удалось прочитать тело запроса");
  }

  try {
    // fatal: true -> invalid UTF-8 is rejected instead of being silently replaced
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new PdfError("invalid_json", 400, "Тело запроса должно быть в UTF-8");
  }
}

async function readBoundedJsonObject(
  request: NextRequest,
  maxBytes: number
): Promise<Record<string, unknown>> {
  const contentLength = request.headers.get("content-length");
  if (contentLength) {
    const declared = Number(contentLength);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new PdfError(
        "payload_too_large",
        413,
        "Размер запроса превышает допустимый лимит"
      );
    }
  }

  // Read the stream incrementally and abort as soon as the byte budget is exceeded.
  // (Content-Length can be absent or wrong for chunked requests, so it is not trusted.)
  const rawText = await readStreamBounded(request, maxBytes);

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new PdfError("invalid_json", 400, "Некорректный формат JSON");
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new PdfError("invalid_json", 400, "Тело запроса должно быть JSON-объектом");
  }

  return parsed as Record<string, unknown>;
}

export async function POST(request: NextRequest) {
  try {
    const limited = rateLimit(
      clientKey(request, "pdf-gen"),
      PDF_RATE_LIMIT_MAX,
      PDF_RATE_LIMIT_WINDOW_MS
    );
    if (!limited.ok) {
      return errorJson(
        new PdfError(
          "rate_limited",
          429,
          "Превышен лимит запросов на генерацию PDF. Подождите минуту.",
          { retryAfterSec: limited.retryAfterSec }
        )
      );
    }

    const isAdmin = await isAdminAuthenticated(request);
    if (!isAdmin) {
      return errorJson(
        new PdfError("unauthorized", 401, "Требуется авторизация администратора")
      );
    }

    assertSameOriginRequest(request);

    const body = await readBoundedJsonObject(request, MAX_REQUEST_BYTES);
    const generated = await pdfEngine.generate(body, { isAdmin: true });

    const encodedName = encodeURIComponent(generated.filename);
    const bytes = new Uint8Array(generated.buffer);

    return new NextResponse(bytes, {
      status: 200,
      headers: {
        "Content-Type": generated.contentType,
        "Content-Disposition": `attachment; filename="${generated.filename}"; filename*=UTF-8''${encodedName}`,
        "Content-Length": String(generated.byteLength),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
        "X-Pdf-Filename": generated.filename,
      },
    });
  } catch (error) {
    if (isPdfError(error)) {
      return errorJson(error);
    }
    // Server-side only; do not log request bodies (customer data).
    console.error(
      "[api/documents/pdf] unexpected error:",
      error instanceof Error ? error.name : typeof error
    );
    return errorJson(
      new PdfError("render_failed", 500, "Ошибка формирования документа")
    );
  }
}
