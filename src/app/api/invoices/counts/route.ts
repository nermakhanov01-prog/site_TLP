import { NextRequest } from "next/server";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { countInvoicesDetailedByOrder } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/invoices/counts?orderIds=a,b,c
 * Returns `{ counts, activeCounts, cancelledCounts }` where `counts` includes ALL
 * linked invoices (matching `deleteOrder`'s actual deletion constraint).
 */
export async function GET(request: NextRequest) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, () => {
    const raw = request.nextUrl.searchParams.get("orderIds") ?? "";
    const ids = raw
      .split(",")
      .map((value) => value.trim())
      .filter((value) => /^[a-zA-Z0-9_-]{1,128}$/.test(value))
      .slice(0, 200);
    return jsonOk(countInvoicesDetailedByOrder(ids));
  });
}
