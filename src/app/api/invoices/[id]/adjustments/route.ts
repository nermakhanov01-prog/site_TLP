import { NextRequest } from "next/server";
import { resolveAdminActor } from "@/lib/admin-auth";
import { InvoiceError } from "@/lib/invoices/errors";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import {
  parseEntityId,
  parseIdempotencyKey,
  parsePaymentAdjustmentInput,
} from "@/lib/invoices/input";
import {
  ACCOUNTING_ADJUSTMENT_NOTICE,
  recordPaymentAdjustment,
  requireInvoice,
} from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: NextRequest, { params }: Ctx) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, async () => {
    const id = parseEntityId((await params).id, "id");
    const invoice = requireInvoice(id);
    return jsonOk({
      adjustments: invoice.adjustments,
      adjustedMinor: invoice.adjustedMinor,
      paidMinor: invoice.paidMinor,
      remainingMinor: invoice.remainingMinor,
      accountingOnly: true,
      notice: ACCOUNTING_ADJUSTMENT_NOTICE,
    });
  });
}

/**
 * Registers an append-only accounting refund or storno linked to an original payment.
 * Does not delete or modify original payments; does not execute an actual bank transfer.
 */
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

      const parsed = parsePaymentAdjustmentInput(payload);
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
      const adminActor = resolveAdminActor(request);
      const result = recordPaymentAdjustment(
        id,
        {
          ...parsed,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        { adminActor, ifUpdatedAt }
      );

      return jsonOk(
        {
          invoice: result.invoice,
          adjustment: result.adjustment,
          replayed: result.replayed,
          accountingOnly: result.accountingOnly,
          notice: result.notice,
        },
        result.replayed ? 200 : 201
      );
    }
  );
}
