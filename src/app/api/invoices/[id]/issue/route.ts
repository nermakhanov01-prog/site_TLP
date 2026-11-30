import { NextRequest } from "next/server";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { ensureInvoicePdf, issueInvoice } from "@/lib/invoices/issue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Issues a draft (number + frozen snapshot + stored PDF). Idempotent: repeating the call
 * for an already issued invoice returns it (and retries the PDF if it had failed).
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "issue", mutation: true }, async () => {
    const id = parseEntityId((await params).id, "id");
    const result = await issueInvoice(id);
    if (result.alreadyIssued && !result.pdfOk) {
      const retry = await ensureInvoicePdf(id);
      return jsonOk({
        invoice: retry.invoice,
        alreadyIssued: true,
        pdfOk: retry.pdfOk,
      });
    }
    return jsonOk(
      {
        invoice: result.invoice,
        alreadyIssued: result.alreadyIssued,
        pdfOk: result.pdfOk,
      },
      result.alreadyIssued ? 200 : 201
    );
  });
}
