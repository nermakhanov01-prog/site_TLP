import { NextRequest } from "next/server";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseDraftInput, parseEntityId } from "@/lib/invoices/input";
import {
  deleteDraft,
  listInvoiceEvents,
  requireInvoice,
  updateDraft,
} from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, async () => {
    const id = parseEntityId((await params).id, "id");
    return jsonOk({
      invoice: requireInvoice(id),
      events: listInvoiceEvents(id),
    });
  });
}

export async function PUT(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    async ({ body }) => {
      const id = parseEntityId((await params).id, "id");
      const { ifUpdatedAt, payload } = extractIfUpdatedAt(request, body);
      const invoice = updateDraft(id, parseDraftInput(payload), { ifUpdatedAt });
      return jsonOk({ invoice });
    }
  );
}

export async function DELETE(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "write", mutation: true }, async () => {
    const id = parseEntityId((await params).id, "id");
    deleteDraft(id);
    return jsonOk({ ok: true });
  });
}
