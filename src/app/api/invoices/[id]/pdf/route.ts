import { NextRequest } from "next/server";
import { pdfResponse, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { getInvoicePdfFile } from "@/lib/invoices/issue";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Issued invoices: the stored original file (SHA-256 verified), never regenerated silently.
 * Drafts: a freshly rendered watermarked preview. Admin-only, never cached.
 */
export async function GET(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, async () => {
    const id = parseEntityId((await params).id, "id");
    const file = await getInvoicePdfFile(id);
    const inline = request.nextUrl.searchParams.get("disposition") === "inline";
    return pdfResponse(file.buffer, file.filename, inline ? "inline" : "attachment");
  });
}
