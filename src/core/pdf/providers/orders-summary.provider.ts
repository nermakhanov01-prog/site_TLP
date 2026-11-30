import {
  normalizeCurrencyCode,
  sumMonetaryLines,
  type DisplayCurrency,
} from "@/lib/currency";
import { getOrdersByIds, type OrderStatus } from "@/lib/orders";
import { PdfError } from "../errors";
import { hasMixedCurrencies } from "../formatters";
import { MAX_SUMMARY_ORDERS } from "../limits";
import type { PdfProviderResult } from "../registry";
import type { OrdersSummaryPdfRequest, PdfNormalizedOptions } from "../types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/core/pdf/providers/orders-summary.provider.ts is server-only"
  );
}

export type OrdersSummaryPdfRow = {
  index: number;
  id: string;
  createdAt: string;
  customerName?: string;
  servicesSummary: string;
  status?: OrderStatus;
  isCancelled: boolean;
  total?: number;
  currency?: DisplayCurrency;
};

export type OrdersSummaryPdfData = {
  rows: OrdersSummaryPdfRow[];
  totalOrdersCount: number;
  activeOrdersCount: number;
  cancelledOrdersCount: number;
  activeTotal?: number;
  activeCurrency?: DisplayCurrency;
  cancelledTotal?: number;
  cancelledCurrency?: DisplayCurrency;
  mixedCurrencies: boolean;
};

export async function loadOrdersSummaryPdfData(
  request: OrdersSummaryPdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<OrdersSummaryPdfData>> {
  const uniqueIds = Array.from(new Set(request.source.ids));
  if (uniqueIds.length === 0) {
    throw new PdfError(
      "invalid_request",
      400,
      "Выберите хотя бы один заказ для формирования сводки"
    );
  }
  if (uniqueIds.length > MAX_SUMMARY_ORDERS) {
    throw new PdfError(
      "limit_exceeded",
      400,
      `Сводный реестр поддерживает не более ${MAX_SUMMARY_ORDERS} заказов`
    );
  }

  const orders = await getOrdersByIds(uniqueIds);
  if (orders.length === 0) {
    throw new PdfError("not_found", 404, "Выбранные заказы не найдены");
  }
  if (orders.length !== uniqueIds.length) {
    throw new PdfError(
      "not_found",
      404,
      "Некоторые выбранные заказы не найдены или были удалены"
    );
  }

  // Chronological newest-first order
  orders.sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
  );

  // Recompute per-order totals from frozen order_items snapshots
  const computedOrders = orders.map((order) => {
    const computed = sumMonetaryLines(
      order.items.map((item) => ({
        price: item.price,
        qty: item.qty,
        currency: item.currency,
      }))
    );
    return {
      order,
      total: computed.total,
      currency: normalizeCurrencyCode(computed.currency),
      itemCurrencies: order.items.map((i) => i.currency),
    };
  });

  const allCurrencyItems = computedOrders.flatMap((o) => [
    { currency: o.currency },
    ...o.itemCurrencies.map((currency) => ({ currency })),
  ]);
  const mixedCurrencies = hasMixedCurrencies(allCurrencyItems);

  const activeOrders = computedOrders.filter(
    (o) => o.order.status !== "cancelled"
  );
  const cancelledOrders = computedOrders.filter(
    (o) => o.order.status === "cancelled"
  );

  const rows: OrdersSummaryPdfRow[] = computedOrders.map((entry, idx) => {
    const { order, total, currency } = entry;
    const servicesSummary = order.items
      .map((item) =>
        item.qty > 1 ? `${item.title} × ${item.qty}` : item.title
      )
      .join("; ");

    const row: OrdersSummaryPdfRow = {
      index: idx + 1,
      id: order.id,
      createdAt: order.createdAt,
      servicesSummary,
      isCancelled: order.status === "cancelled",
    };

    // Note: customerPhone is intentionally NEVER exposed in orders_summary
    if (options.showCustomer) {
      row.customerName = order.customerName;
    }
    if (options.showStatus) {
      row.status = order.status;
    }
    if (options.showPrices) {
      row.total = total;
      row.currency = currency;
    }

    return row;
  });

  const data: OrdersSummaryPdfData = {
    rows,
    totalOrdersCount: computedOrders.length,
    activeOrdersCount: activeOrders.length,
    cancelledOrdersCount: cancelledOrders.length,
    mixedCurrencies: options.showPrices ? mixedCurrencies : false,
  };

  if (options.showPrices && options.showTotal) {
    const activeSum = sumMonetaryLines(
      activeOrders.map((o) => ({
        price: o.total,
        qty: 1,
        currency: o.currency,
      }))
    );
    data.activeTotal = activeSum.total;
    data.activeCurrency = normalizeCurrencyCode(activeSum.currency);

    if (cancelledOrders.length > 0) {
      const cancelledSum = sumMonetaryLines(
        cancelledOrders.map((o) => ({
          price: o.total,
          qty: 1,
          currency: o.currency,
        }))
      );
      data.cancelledTotal = cancelledSum.total;
      data.cancelledCurrency = normalizeCurrencyCode(cancelledSum.currency);
    }
  }

  return { data };
}
