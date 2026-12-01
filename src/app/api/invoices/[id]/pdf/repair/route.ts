import { NextRequest } from "next/server";
import { resolveAdminActor } from "@/lib/admin-auth";
import { InvoiceError } from "@/lib/invoices/errors";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { repairInvoicePdf } from "@/lib/invoices/issue";
import { safeText } from "@/lib/invoices/text";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Explicit audited recovery of a missing or corrupted issued invoice PDF.
 * Re-renders strictly from the immutable snapshot without altering any legal invoice data.
 */
export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(
    request,
    { kind: "issue", mutation: true, body: true },
    async ({ body }) => {
      const id = parseEntityId((await params).id, "id");
      const { ifUpdatedAt, payload } = extractIfUpdatedAt(request, body);
      if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
        throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
      }
      const obj = payload as Record<string, unknown>;
      for (const key of Object.keys(obj)) {
        if (key !== "reason") {
          throw new InvoiceError(
            "invalid_request",
            400,
            `Недопустимое поле «${key}» в восстановлении PDF`,
            { fields: [key] }
          );
        }
      }
      const reason = safeText(obj.reason, "reason", 200, { required: true });
      const adminActor = resolveAdminActor(request);
      const result = await repairInvoicePdf(id, { reason, adminActor, ifUpdatedAt });
      return jsonOk(result, 200);
    }
  );
}
