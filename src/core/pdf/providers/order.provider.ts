import { sumMonetaryLines } from "@/lib/currency";
import { getOrderById, type OrderChannel, type OrderStatus } from "@/lib/orders";
import { PdfError } from "../errors";
import { hasMixedCurrencies } from "../formatters";
import type { PdfProviderResult } from "../registry";
import type { OrderPdfRequest, PdfNormalizedOptions } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/providers/order.provider.ts is server-only");
}

export type OrderPdfItemDto = {
  index: number;
  title: string;
  qty: number;
  /** Present ONLY when `options.showPrices === true`. */
  unitPrice?: number;
  lineTotal?: number;
  currency?: string;
};

/**
 * Explicit allowlist DTO for the "Бланк заказа" template.
 * Technical fields (idempotencyKey, phone_key, telegram_notified_at) are never included.
 * Hidden customer fields and prices are stripped before reaching the template/renderer.
 */
export type OrderPdfData = {
  id: string;
  createdAt: string;
  channel: OrderChannel;
  status?: OrderStatus;
  customerName?: string;
  customerPhone?: string;
  items: OrderPdfItemDto[];
  itemsTotalQty: number;
  /** Present ONLY when `options.showPrices && options.showTotal`. */
  total?: number;
  currency?: string;
  mixedCurrencies?: boolean;
};

export async function loadOrderPdfData(
  request: OrderPdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<OrderPdfData>> {
  const order = await getOrderById(request.source.id);
  if (!order) {
    throw new PdfError("not_found", 404, "Заказ не найден");
  }

  // Strictly use historical snapshots from `order_items` — never re-fetch prices from `products`.
  const items: OrderPdfItemDto[] = order.items.map((item, idx) => {
    const base: OrderPdfItemDto = {
      index: idx + 1,
      title: item.title,
      qty: item.qty,
    };

    if (options.showPrices) {
      base.unitPrice = item.price;
      base.lineTotal = item.price * item.qty;
      base.currency = item.currency;
    }

    return base;
  });

  const itemsTotalQty = order.items.reduce((sum, i) => sum + i.qty, 0);
  const data: OrderPdfData = {
    id: order.id,
    createdAt: order.createdAt,
    channel: order.channel,
    items,
    itemsTotalQty,
  };

  if (options.showStatus) {
    data.status = order.status;
  }
  if (options.showCustomer) {
    data.customerName = order.customerName;
  }
  if (options.showCustomerPhone) {
    data.customerPhone = order.customerPhone;
  }

  if (options.showPrices && options.showTotal) {
    const summary = sumMonetaryLines(order.items);
    data.total = order.items.length > 0 ? summary.total : order.total;
    data.currency = order.items.length > 0 ? summary.currency : order.currency;
    data.mixedCurrencies = hasMixedCurrencies(order.items);
  }

  return {
    data,
    filenameEntityId: order.id,
  };
}
