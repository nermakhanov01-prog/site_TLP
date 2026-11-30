import { NextRequest } from "next/server";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { duplicateInvoice } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "write", mutation: true }, async () => {
    const id = parseEntityId((await params).id, "id");
    return jsonOk({ invoice: duplicateInvoice(id) }, 201);
  });
}
