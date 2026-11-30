import { NextRequest, NextResponse } from "next/server";
import { assertSameOriginRequest, isPdfError } from "@/core/pdf";
import {
  INVOICE_ISSUE_RATE_LIMIT_MAX,
  INVOICE_RATE_LIMIT_WINDOW_MS,
  INVOICE_READ_RATE_LIMIT_MAX,
  INVOICE_WRITE_RATE_LIMIT_MAX,
} from "@/core/pdf/limits";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { InvoiceError, isInvoiceError } from "./errors";
import { MoneyError } from "./money";
import { assertInvoiceSchemaReady } from "./schema";
import { INVOICE_REQUEST_MAX_BYTES } from "./types";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/http.ts is server-only");
}

export const NO_STORE_HEADERS: Record<string, string> = {
  "Cache-Control": "private, no-store",
  "X-Content-Type-Options": "nosniff",
};

export function jsonOk(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: NO_STORE_HEADERS });
}

function jsonError(error: InvoiceError): NextResponse {
  const headers: Record<string, string> = { ...NO_STORE_HEADERS };
  if (error.retryAfterSec) headers["Retry-After"] = String(error.retryAfterSec);
  return NextResponse.json(
    { error: error.code, message: error.publicMessage, fields: error.fields },
    { status: error.status, headers }
  );
}

function toInvoiceError(error: unknown): InvoiceError {
  if (isInvoiceError(error)) return error;
  if (isPdfError(error)) {
    const code =
      error.code === "unauthorized"
        ? "unauthorized"
        : error.code === "forbidden"
          ? "forbidden"
          : error.code === "rate_limited"
            ? "rate_limited"
            : error.code === "not_found"
              ? "not_found"
              : "invalid_request";
    return new InvoiceError(code, error.status, error.publicMessage, {
      retryAfterSec: error.retryAfterSec,
    });
  }
  if (error instanceof MoneyError) {
    return new InvoiceError("invalid_request", 400, error.message);
  }
  const message = error instanceof Error ? error.message : "";
  if (
    message.includes("invoice_immutable") ||
    message.includes("payment_immutable") ||
    message.includes("invalid_status_transition") ||
    message.includes("invoice_not_payable")
  ) {
    return new InvoiceError("conflict", 409, "Недопустимая операция со счётом или его статусом.");
  }
  if (message.includes("UNIQUE constraint failed")) {
    return new InvoiceError("conflict", 409, "Конфликт данных. Повторите операцию.");
  }
  return new InvoiceError("internal", 500, "Внутренняя ошибка сервера");
}

async function readBoundedJson(request: NextRequest): Promise<unknown> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > INVOICE_REQUEST_MAX_BYTES) {
    throw new InvoiceError("payload_too_large", 413, "Размер запроса превышает допустимый лимит");
  }
  const stream = request.body;
  if (!stream) {
    throw new InvoiceError("invalid_json", 400, "Пустое тело запроса");
  }
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > INVOICE_REQUEST_MAX_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new InvoiceError("payload_too_large", 413, "Размер запроса превышает допустимый лимит");
      }
      chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
    }
  } catch (error) {
    if (isInvoiceError(error)) throw error;
    throw new InvoiceError("invalid_json", 400, "Не удалось прочитать тело запроса");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new InvoiceError("invalid_json", 400, "Тело запроса должно быть в UTF-8");
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new InvoiceError("invalid_json", 400, "Некорректный формат JSON");
  }
}

export type InvoiceRouteOptions = {
  /** Rate-limit bucket. */
  kind: "read" | "write" | "issue";
  /** Mutations require same-origin and (usually) a JSON body. */
  mutation: boolean;
  body?: boolean;
};

export type InvoiceRouteContext = { body: unknown };

/**
 * Common guard for every invoice endpoint (deny by default):
 * rate limit -> admin session -> same-origin (mutations) -> migrated schema -> bounded JSON body.
 */
export async function runInvoiceRoute(
  request: NextRequest,
  options: InvoiceRouteOptions,
  handler: (ctx: InvoiceRouteContext) => Promise<NextResponse> | NextResponse
): Promise<NextResponse> {
  try {
    const max =
      options.kind === "issue"
        ? INVOICE_ISSUE_RATE_LIMIT_MAX
        : options.kind === "write"
          ? INVOICE_WRITE_RATE_LIMIT_MAX
          : INVOICE_READ_RATE_LIMIT_MAX;
    const limited = rateLimit(
      clientKey(request, `invoice-${options.kind}`),
      max,
      INVOICE_RATE_LIMIT_WINDOW_MS
    );
    if (!limited.ok) {
      throw new InvoiceError(
        "rate_limited",
        429,
        "Слишком много запросов. Подождите минуту.",
        { retryAfterSec: limited.retryAfterSec }
      );
    }

    if (!(await isAdminAuthenticated(request))) {
      throw new InvoiceError("unauthorized", 401, "Требуется авторизация администратора");
    }
    if (options.mutation) assertSameOriginRequest(request);

    assertInvoiceSchemaReady();

    const body = options.body ? await readBoundedJson(request) : undefined;
    return await handler({ body });
  } catch (error) {
    const mapped = toInvoiceError(error);
    if (mapped.code === "internal") {
      // Never log bodies, names, requisites or messages: error class only.
      console.error(
        "[api/invoices] unexpected error:",
        error instanceof Error ? error.name : typeof error
      );
    }
    return jsonError(mapped);
  }
}

export function pdfResponse(
  buffer: Buffer,
  filename: string,
  disposition: "inline" | "attachment"
): NextResponse {
  const encoded = encodeURIComponent(filename);
  return new NextResponse(new Uint8Array(buffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `${disposition}; filename="${filename}"; filename*=UTF-8''${encoded}`,
      "Content-Length": String(buffer.byteLength),
      ...NO_STORE_HEADERS,
    },
  });
}
