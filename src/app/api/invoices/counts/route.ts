import { NextRequest } from "next/server";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { countInvoicesByOrder } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/invoices/counts?orderIds=a,b,c -> { counts: { a: 1 } } (non-cancelled invoices per order). */
export async function GET(request: NextRequest) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, () => {
    const raw = request.nextUrl.searchParams.get("orderIds") ?? "";
    const ids = raw
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[a-zA-Z0-9_-]{1,128}$/.test(value))
      .slice(0, 200);
    return jsonOk({ counts: countInvoicesByOrder(ids) });
  });
}
