import { NextRequest } from "next/server";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseDraftInput } from "@/lib/invoices/input";
import { createDraft, listInvoices } from "@/lib/invoices/repository";
import type { InvoiceStatus } from "@/lib/invoices/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const LIST_STATUSES = new Set([
  "draft",
  "issued",
  "partially_paid",
  "paid",
  "cancelled",
  "overdue",
]);

export async function GET(request: NextRequest) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, () => {
    const params = request.nextUrl.searchParams;
    const status = params.get("status") ?? undefined;
    const orderId = params.get("orderId") ?? undefined;
    const limit = Number(params.get("limit") ?? 50);
    const offset = Number(params.get("offset") ?? 0);
    const result = listInvoices({
      q: params.get("q") ?? undefined,
      status:
        status && LIST_STATUSES.has(status)
          ? (status as InvoiceStatus | "overdue")
          : undefined,
      orderId: orderId && /^[a-zA-Z0-9_-]{1,128}$/.test(orderId) ? orderId : undefined,
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return jsonOk(result);
  });
}

export async function POST(request: NextRequest) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    ({ body }) => {
      const invoice = createDraft(parseDraftInput(body));
      return jsonOk({ invoice }, 201);
    }
  );
}
