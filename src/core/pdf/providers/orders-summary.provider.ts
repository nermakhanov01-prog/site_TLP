import {
  currencySymbol,
  normalizeCurrencyCode,
  type CurrencyBucketTotal,
  type DisplayCurrency,
} from "@/lib/currency";
import { majorToMinor, MINOR_FACTOR } from "@/lib/invoices/money";
import { getOrdersByIds, type OrderStatus } from "@/lib/orders";
import { PdfError } from "../errors";
import { MAX_SUMMARY_ORDERS } from "../limits";
import type { PdfProviderResult } from "../registry";
import type { OrdersSummaryPdfRequest, PdfNormalizedOptions } from "../types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/core/pdf/providers/orders-summary.provider.ts is server-only"
  );
}

const CURRENCY_ORDER: DisplayCurrency[] = ["KZT", "USD", "RUB"];

export type OrdersSummaryPdfRow = {
  index: number;
  id: string;
  createdAt: string;
  customerName?: string;
  servicesSummary: string;
  /** True for historical orders stored without order_items detail rows */
  missingItemDetails: boolean;
  status?: OrderStatus;
  isCancelled: boolean;
  /** Present when options.showPrices && single currency for this order */
  total?: number;
  totalMinor?: number;
  currency?: DisplayCurrency;
  /** Separate currency buckets for this order (used when an order has mixed historical items) */
  totalsByCurrency?: CurrencyBucketTotal[];
};

export type OrdersSummaryPdfData = {
  rows: OrdersSummaryPdfRow[];
  totalOrdersCount: number;
  activeOrdersCount: number;
  cancelledOrdersCount: number;
  /** Populated when showPrices && showTotal && single currency */
  activeTotal?: number;
  activeCurrency?: DisplayCurrency;
  cancelledTotal?: number;
  cancelledCurrency?: DisplayCurrency;
  /** Exact BigInt minor-unit totals grouped separately per currency (never converted) */
  activeTotalsByCurrency: CurrencyBucketTotal[];
  cancelledTotalsByCurrency: CurrencyBucketTotal[];
  mixedCurrencies: boolean;
  hasMissingItemDetails: boolean;
};

function bucketsFromBigIntMap(
  map: Map<DisplayCurrency, bigint>
): CurrencyBucketTotal[] {
  const out: CurrencyBucketTotal[] = [];
  for (const code of CURRENCY_ORDER) {
    const minorBig = map.get(code);
    if (minorBig === undefined) continue;
    const totalMinor = Number(minorBig);
    out.push({
      currency: code,
      symbol: currencySymbol(code),
      totalMinor,
      total: totalMinor / MINOR_FACTOR,
    });
  }
  return out;
}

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

  const missingDetailsLabel =
    options.locale === "kk"
      ? "Позициялар тізімі жоқ (тарихи тапсырыс)"
      : "Детализация позиций отсутствует (исторический заказ)";

  const allCurrencySet = new Set<DisplayCurrency>();
  const activeCurrencyMap = new Map<DisplayCurrency, bigint>();
  const cancelledCurrencyMap = new Map<DisplayCurrency, bigint>();
  let activeOrdersCount = 0;
  let cancelledOrdersCount = 0;
  let hasMissingItemDetails = false;

  const rows: OrdersSummaryPdfRow[] = orders.map((order, idx) => {
    const isCancelled = order.status === "cancelled";
    if (isCancelled) cancelledOrdersCount += 1;
    else activeOrdersCount += 1;

    const missingItemDetails = order.items.length === 0;
    if (missingItemDetails) hasMissingItemDetails = true;

    const orderBucketMap = new Map<DisplayCurrency, bigint>();

    if (missingItemDetails) {
      // Historical order without order_items: preserve stored authoritative total, never fake zero.
      const code = normalizeCurrencyCode(order.currency);
      const totalMinor = BigInt(
        majorToMinor(Number.isFinite(order.total) && order.total >= 0 ? order.total : 0)
      );
      orderBucketMap.set(code, totalMinor);
    } else {
      for (const item of order.items) {
        const code = normalizeCurrencyCode(item.currency);
        const unitMinor = majorToMinor(Number(item.price) || 0);
        const qty = Math.max(0, Math.trunc(Number(item.qty) || 0));
        const lineMinor = BigInt(unitMinor) * BigInt(qty);
        orderBucketMap.set(
          code,
          (orderBucketMap.get(code) ?? BigInt(0)) + lineMinor
        );
      }
    }

    const targetMap = isCancelled ? cancelledCurrencyMap : activeCurrencyMap;
    for (const [code, minorBig] of orderBucketMap) {
      allCurrencySet.add(code);
      targetMap.set(code, (targetMap.get(code) ?? BigInt(0)) + minorBig);
    }

    const orderBuckets = bucketsFromBigIntMap(orderBucketMap);
    const servicesSummary = missingItemDetails
      ? missingDetailsLabel
      : order.items
          .map((item) =>
            item.qty > 1 ? `${item.title} × ${item.qty}` : item.title
          )
          .join("; ");

    const row: OrdersSummaryPdfRow = {
      index: idx + 1,
      id: order.id,
      createdAt: order.createdAt,
      servicesSummary,
      missingItemDetails,
      isCancelled,
    };

    // Note: customerPhone is intentionally NEVER exposed in orders_summary
    if (options.showCustomer) {
      row.customerName = order.customerName;
    }
    if (options.showStatus) {
      row.status = order.status;
    }
    if (options.showPrices) {
      row.totalsByCurrency = orderBuckets;
      if (orderBuckets.length === 1) {
        row.total = orderBuckets[0].total;
        row.totalMinor = orderBuckets[0].totalMinor;
        row.currency = orderBuckets[0].currency;
      }
    }

    return row;
  });

  const activeTotalsByCurrency =
    options.showPrices && options.showTotal
      ? bucketsFromBigIntMap(activeCurrencyMap)
      : [];
  const cancelledTotalsByCurrency =
    options.showPrices && options.showTotal
      ? bucketsFromBigIntMap(cancelledCurrencyMap)
      : [];
  const mixedCurrencies = options.showPrices ? allCurrencySet.size > 1 : false;

  const data: OrdersSummaryPdfData = {
    rows,
    totalOrdersCount: orders.length,
    activeOrdersCount,
    cancelledOrdersCount,
    activeTotalsByCurrency,
    cancelledTotalsByCurrency,
    mixedCurrencies,
    hasMissingItemDetails,
  };

  if (options.showPrices && options.showTotal) {
    if (activeTotalsByCurrency.length === 1) {
      data.activeTotal = activeTotalsByCurrency[0].total;
      data.activeCurrency = activeTotalsByCurrency[0].currency;
    }
    if (cancelledTotalsByCurrency.length === 1) {
      data.cancelledTotal = cancelledTotalsByCurrency[0].total;
      data.cancelledCurrency = cancelledTotalsByCurrency[0].currency;
    }
  }

  return { data };
}
