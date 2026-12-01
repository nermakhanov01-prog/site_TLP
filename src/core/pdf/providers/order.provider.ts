import {
  groupMonetaryLinesByCurrency,
  type CurrencyBucketTotal,
} from "@/lib/currency";
import { majorToMinor, MINOR_FACTOR } from "@/lib/invoices/money";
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
  totalsByCurrency?: CurrencyBucketTotal[];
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
      const unitMinor = majorToMinor(Number(item.price) || 0);
      const lineMinor = Number(BigInt(unitMinor) * BigInt(item.qty));
      base.unitPrice = unitMinor / MINOR_FACTOR;
      base.lineTotal = lineMinor / MINOR_FACTOR;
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
    if (order.items.length === 0) {
      data.total = order.total;
      data.currency = order.currency;
      data.mixedCurrencies = false;
    } else {
      const buckets = groupMonetaryLinesByCurrency(order.items);
      data.totalsByCurrency = buckets;
      data.mixedCurrencies = hasMixedCurrencies(order.items);
      if (buckets.length === 1) {
        data.total = buckets[0].total;
        data.currency = order.items[0].currency || buckets[0].symbol;
      } else {
        data.total = order.total;
        data.currency = order.currency;
      }
    }
  }

  return {
    data,
    filenameEntityId: order.id,
  };
}
