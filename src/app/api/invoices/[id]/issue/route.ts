import { NextRequest } from "next/server";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { issueInvoice } from "@/lib/invoices/issue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Issues a draft (number + frozen snapshot + stored PDF). Idempotent: repeating the call
 * for an already issued invoice returns it (and checks PDF integrity without duplicate rendering).
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "issue", mutation: true }, async () => {
    const id = parseEntityId((await params).id, "id");
    const { ifUpdatedAt } = extractIfUpdatedAt(request);
    const result = await issueInvoice(id, new Date(), { ifUpdatedAt });
    return jsonOk(
      {
        invoice: result.invoice,
        alreadyIssued: result.alreadyIssued,
        pdfOk: result.pdfOk,
        ...(result.integrityError ? { integrityError: result.integrityError } : {}),
      },
      result.alreadyIssued ? 200 : 201
    );
  });
}
