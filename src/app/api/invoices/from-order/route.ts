import { NextRequest } from "next/server";
import { InvoiceError } from "@/lib/invoices/errors";
import { jsonOk, runInvoiceRoute } from "@/lib/invoices/http";
import { parseEntityId } from "@/lib/invoices/input";
import { createDraftsFromOrder } from "@/lib/invoices/repository";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Creates draft invoice(s) from an order snapshot. Mixed-currency orders yield one draft per currency. */
export async function POST(request: NextRequest) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    async ({ body }) => {
      if (!body || typeof body !== "object" || Array.isArray(body)) {
        throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
      }
      const raw = body as Record<string, unknown>;
      for (const key of Object.keys(raw)) {
        if (key !== "orderId" && key !== "locale") {
          throw new InvoiceError("invalid_request", 400, `Недопустимое поле «${key}»`);
        }
      }
      const orderId = parseEntityId(raw.orderId, "orderId");
      const locale = raw.locale === "kk" ? "kk" : "ru";
      const invoices = await createDraftsFromOrder(orderId, locale);
      return jsonOk({ invoices }, 201);
    }
  );
}
