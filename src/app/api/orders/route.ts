import { NextRequest, NextResponse } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import {
  InvalidJsonError,
  enforceRateLimit,
  invalidJsonResponse,
  readJsonObject,
} from "@/lib/http";
import {
  claimOrderTelegramNotification,
  createOrder,
  getOrders,
  releaseOrderTelegramClaim,
  type OrderChannel,
} from "@/lib/orders";
import { isValidKzPhone } from "@/lib/phone";
import { formatPrice } from "@/lib/product-utils";
import { clientKey, rateLimit } from "@/lib/rate-limit";
import { notifyTelegramOptional } from "@/lib/telegram";

export async function GET(request: NextRequest) {
  const limited = enforceRateLimit(request, "admin-orders-read", 120, 60_000);
  if (limited) return limited;

  const ok = await isAdminAuthenticated(request);
  if (!ok) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return NextResponse.json(await getOrders(), {
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  const limited = rateLimit(clientKey(request, "orders"), 30, 60_000);
  if (!limited.ok) {
    return NextResponse.json(
      { error: "rate_limited" },
      {
        status: 429,
        headers: { "Retry-After": String(limited.retryAfterSec) },
      }
    );
  }

  try {
    const body = await readJsonObject(request, { maxBytes: 65_536 });
    const customerName = String(body.customerName || "").trim();
    const customerPhone = String(body.customerPhone || "").trim();
    const channel: OrderChannel =
      body.channel === "telegram" ? "telegram" : "whatsapp";
    const rawItems = Array.isArray(body.items) ? body.items : [];
    const headerIdempotency = request.headers.get("idempotency-key");
    const idempotencyKey =
      typeof headerIdempotency === "string" && headerIdempotency.trim()
        ? headerIdempotency.trim()
        : typeof body.idempotencyKey === "string"
          ? body.idempotencyKey.trim()
          : undefined;

    const expectedTotal =
      body.expectedTotal !== undefined ? Number(body.expectedTotal) : undefined;
    const expectedCurrency =
      typeof body.expectedCurrency === "string"
        ? body.expectedCurrency
        : undefined;

    if (!customerName || !isValidKzPhone(customerPhone)) {
      return NextResponse.json(
        { error: "invalid_fields" },
        { status: 400 }
      );
    }

    if (rawItems.length === 0) {
      return NextResponse.json({ error: "empty_items" }, { status: 400 });
    }

    const order = await createOrder({
      customerName,
      customerPhone,
      channel,
      idempotencyKey,
      expectedTotal,
      expectedCurrency,
      strictItems: true,
      items: rawItems.map((item: unknown) => {
        const obj =
          item && typeof item === "object"
            ? (item as Record<string, unknown>)
            : {};
        return {
          productId: String(obj.productId || obj.id || ""),
          qty: Number(obj.qty) || 1,
        };
      }),
    });

    // Cross-process atomic deduplication via SQLite `telegram_notified_at`
    if (claimOrderTelegramNotification(order.id)) {
      const sent = await notifyTelegramOptional([
        `Новый заказ #${order.id} с сайта (${order.channel})`,
        `Клиент: ${order.customerName} (${order.customerPhone})`,
        `Состав: ${order.items.map((i) => `${i.title} ×${i.qty}`).join(", ")}`,
        `Сумма: ${formatPrice(order.total, order.currency)}`,
      ]);
      // Keep the claim only after a successful send; otherwise allow a retry.
      if (!sent) releaseOrderTelegramClaim(order.id);
    }

    return NextResponse.json(order, { status: 201 });
  } catch (error) {
    if (error instanceof InvalidJsonError) {
      return invalidJsonResponse();
    }
    const message = error instanceof Error ? error.message : "server_error";
    if (
      message === "empty_items" ||
      message === "invalid_customer" ||
      message === "invalid_fields" ||
      message === "too_many_items" ||
      message === "mixed_currency"
    ) {
      return NextResponse.json({ error: message }, { status: 400 });
    }
    if (message === "unavailable_items" || message === "price_changed") {
      return NextResponse.json({ error: message }, { status: 409 });
    }
    console.error("[api/orders]", error);
    return NextResponse.json({ error: "server_error" }, { status: 500 });
  }
}
