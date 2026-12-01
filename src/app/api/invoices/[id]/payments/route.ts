import { NextRequest } from "next/server";
import { InvoiceError } from "@/lib/invoices/errors";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import {
  parseEntityId,
  parseIdempotencyKey,
  parsePaymentInput,
} from "@/lib/invoices/input";
import { recordPayment, requireInvoice } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, async () => {
    const id = parseEntityId((await params).id, "id");
    const invoice = requireInvoice(id);
    return jsonOk({
      payments: invoice.payments,
      adjustments: invoice.adjustments,
      paidMinor: invoice.paidMinor,
      adjustedMinor: invoice.adjustedMinor,
      remainingMinor: invoice.remainingMinor,
    });
  });
}

export async function POST(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    async ({ body }) => {
      const id = parseEntityId((await params).id, "id");
      const { ifUpdatedAt, payload } = extractIfUpdatedAt(request, body);
      const headerRaw = request.headers.get("idempotency-key");
      const headerKey =
        headerRaw !== null ? parseIdempotencyKey(headerRaw) : undefined;

      const parsed = parsePaymentInput(payload);
      if (
        headerKey &&
        parsed.idempotencyKey &&
        headerKey !== parsed.idempotencyKey
      ) {
        throw new InvoiceError(
          "invalid_request",
          400,
          "Заголовок Idempotency-Key не совпадает с полем idempotencyKey в теле запроса",
          { fields: ["idempotencyKey"] }
        );
      }

      const idempotencyKey = headerKey ?? parsed.idempotencyKey;
      const result = recordPayment(
        id,
        {
          ...parsed,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        { ifUpdatedAt }
      );
      return jsonOk(
        { invoice: result.invoice, replayed: result.replayed },
        result.replayed ? 200 : 201
      );
    }
  );
}
