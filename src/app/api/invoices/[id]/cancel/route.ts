import { NextRequest } from "next/server";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseCancelInput, parseEntityId } from "@/lib/invoices/input";
import { cancelInvoice } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    async ({ body }) => {
      const id = parseEntityId((await params).id, "id");
      const { ifUpdatedAt, payload } = extractIfUpdatedAt(request, body);
      const { reason } = parseCancelInput(payload);
      return jsonOk({ invoice: cancelInvoice(id, reason, { ifUpdatedAt }) });
    }
  );
}
