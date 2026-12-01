import { NextRequest, NextResponse } from "next/server";
import {
  INVOICE_ISSUE_RATE_LIMIT_MAX,
  INVOICE_RATE_LIMIT_WINDOW_MS,
  INVOICE_READ_RATE_LIMIT_MAX,
  INVOICE_WRITE_RATE_LIMIT_MAX,
} from "@/core/pdf/limits";
import {
  API_NO_STORE_HEADERS,
  apiJsonOk,
  runApiRoute,
} from "@/lib/api/handler";
import { assertInvoiceSchemaReady } from "./schema";
import { INVOICE_REQUEST_MAX_BYTES } from "./types";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/http.ts is server-only");
}

export const NO_STORE_HEADERS: Record<string, string> = API_NO_STORE_HEADERS;

export function jsonOk(data: unknown, status = 200): NextResponse {
  return apiJsonOk(data, status);
}

/**
 * Extracts optimistic-lock guard (`ifUpdatedAt` body field or `If-Match` header)
 * and returns the remaining body payload without `ifUpdatedAt`.
 */
export function extractIfUpdatedAt(
  request: NextRequest,
  body?: unknown
): { ifUpdatedAt?: string; payload: unknown } {
  const headerRaw = request.headers.get("if-match")?.trim();
  const headerGuard = headerRaw
    ? headerRaw.replace(/^W\//, "").replace(/^"(.*)"$/, "$1").trim() || undefined
    : undefined;

  if (body && typeof body === "object" && !Array.isArray(body)) {
    const { ifUpdatedAt: bodyGuard, ...rest } = body as Record<string, unknown>;
    const normalizedBodyGuard =
      typeof bodyGuard === "string" && bodyGuard.trim() ? bodyGuard.trim() : undefined;
    return {
      ifUpdatedAt: normalizedBodyGuard ?? headerGuard,
      payload: rest,
    };
  }
  return { ifUpdatedAt: headerGuard, payload: body };
}

export type InvoiceRouteOptions = {
  /** Rate-limit bucket. */
  kind: "read" | "write" | "issue";
  /** Mutations require same-origin and (usually) a JSON body. */
  mutation: boolean;
  body?: boolean;
};

export type InvoiceRouteContext = { body: unknown; requestId: string };

/**
 * Common guard for every invoice endpoint (deny by default):
 * rate limit -> admin session -> same-origin (mutations) -> migrated schema -> bounded JSON body.
 * Built directly on the platform's unified `runApiRoute` error architecture.
 */
export async function runInvoiceRoute(
  request: NextRequest,
  options: InvoiceRouteOptions,
  handler: (ctx: InvoiceRouteContext) => Promise<NextResponse> | NextResponse
): Promise<NextResponse> {
  const max =
    options.kind === "issue"
      ? INVOICE_ISSUE_RATE_LIMIT_MAX
      : options.kind === "write"
        ? INVOICE_WRITE_RATE_LIMIT_MAX
        : INVOICE_READ_RATE_LIMIT_MAX;

  return runApiRoute(
    request,
    {
      routeName: `api/invoices:${options.kind}`,
      rateLimit: {
        prefix: `invoice-${options.kind}`,
        limit: max,
        windowMs: INVOICE_RATE_LIMIT_WINDOW_MS,
        message: "Слишком много запросов. Подождите минуту.",
      },
      requireAdmin: true,
      mutation: options.mutation,
      beforeBody: () => assertInvoiceSchemaReady(),
      body: options.body
        ? { maxBytes: INVOICE_REQUEST_MAX_BYTES, requireObject: false }
        : false,
    },
    async ({ body, requestId }) => handler({ body, requestId })
  );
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
