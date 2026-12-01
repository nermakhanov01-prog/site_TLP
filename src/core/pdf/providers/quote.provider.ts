import {
  groupMonetaryLinesByCurrency,
  normalizeCurrencyCode,
  type CurrencyBucketTotal,
  type DisplayCurrency,
} from "@/lib/currency";
import { majorToMinor, MINOR_FACTOR } from "@/lib/invoices/money";
import { getProductsByIds } from "@/lib/products";
import type { ProductType } from "@/lib/product-utils";
import { PdfError } from "../errors";
import { hasMixedCurrencies } from "../formatters";
import { MAX_QUOTE_ITEMS, MAX_QUOTE_QTY_PER_ITEM } from "../limits";
import type { PdfProviderResult } from "../registry";
import type { PdfNormalizedOptions, QuotePdfRequest } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/providers/quote.provider.ts is server-only");
}

export type QuotePdfLine = {
  index: number;
  productId: string;
  title: string;
  type: ProductType;
  description?: string;
  format?: string;
  duration?: string;
  includes?: string[];
  qty: number;
  unitPrice?: number;
  unitPriceMinor?: number;
  lineTotal?: number;
  lineTotalMinor?: number;
  currency?: DisplayCurrency;
};

export type QuotePdfData = {
  items: QuotePdfLine[];
  itemsTotalQty: number;
  customerName?: string;
  /** Populated when showPrices && showTotal && single currency */
  total?: number;
  totalMinor?: number;
  currency?: DisplayCurrency;
  /** Exact BigInt minor-unit totals grouped separately per currency (never converted) */
  totalsByCurrency: CurrencyBucketTotal[];
  mixedCurrencies: boolean;
};

export async function loadQuotePdfData(
  request: QuotePdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<QuotePdfData>> {
  if (request.source.items.length === 0) {
    throw new PdfError(
      "invalid_request",
      400,
      "Выберите хотя бы одну услугу для коммерческого предложения"
    );
  }
  if (request.source.items.length > MAX_QUOTE_ITEMS) {
    throw new PdfError(
      "limit_exceeded",
      400,
      `Коммерческое предложение поддерживает не более ${MAX_QUOTE_ITEMS} позиций`
    );
  }

  // Merge duplicate productIds while preserving first-seen order
  const mergedOrder: string[] = [];
  const qtyById = new Map<string, number>();
  for (const item of request.source.items) {
    if (
      typeof item.qty !== "number" ||
      !Number.isInteger(item.qty) ||
      item.qty <= 0
    ) {
      throw new PdfError(
        "invalid_request",
        400,
        "Количество по каждой позиции должно быть положительным целым числом"
      );
    }
    const nextQty = (qtyById.get(item.productId) ?? 0) + item.qty;
    if (nextQty > MAX_QUOTE_QTY_PER_ITEM) {
      throw new PdfError(
        "limit_exceeded",
        400,
        `Суммарное количество по одной позиции не должно превышать ${MAX_QUOTE_QTY_PER_ITEM}`
      );
    }
    if (!qtyById.has(item.productId)) {
      mergedOrder.push(item.productId);
    }
    qtyById.set(item.productId, nextQty);
  }

  const products = await getProductsByIds(mergedOrder, { onlyActive: true });
  const productMap = new Map(products.map((p) => [p.id, p]));

  const missingIds = mergedOrder.filter((id) => !productMap.has(id));
  if (missingIds.length > 0) {
    throw new PdfError(
      "not_found",
      404,
      "Некоторые выбранные услуги не найдены или скрыты в каталоге"
    );
  }

  const orderedProducts = mergedOrder.map((id) => productMap.get(id)!);
  const mixedCurrencies = hasMixedCurrencies(orderedProducts);

  const lines: QuotePdfLine[] = orderedProducts.map((product, idx) => {
    const qty = qtyById.get(product.id) ?? 1;
    const base: QuotePdfLine = {
      index: idx + 1,
      productId: product.id,
      title: product.title,
      type: product.type,
      qty,
    };

    if (options.showDescriptions && product.description.trim()) {
      base.description = product.description.trim();
    }
    if (product.format.trim()) {
      base.format = product.format.trim();
    }
    if (product.duration.trim()) {
      base.duration = product.duration.trim();
    }
    if (options.showIncludes && product.includes.length > 0) {
      base.includes = [...product.includes];
    }

    if (options.showPrices) {
      const currency = normalizeCurrencyCode(product.currency);
      const unitPriceMinor = majorToMinor(Number(product.price) || 0);
      const lineTotalMinor = Number(BigInt(unitPriceMinor) * BigInt(qty));
      base.unitPriceMinor = unitPriceMinor;
      base.unitPrice = unitPriceMinor / MINOR_FACTOR;
      base.lineTotalMinor = lineTotalMinor;
      base.lineTotal = lineTotalMinor / MINOR_FACTOR;
      base.currency = currency;
    }

    return base;
  });

  const totalsByCurrency =
    options.showPrices && options.showTotal
      ? groupMonetaryLinesByCurrency(
          orderedProducts.map((p) => ({
            price: p.price,
            qty: qtyById.get(p.id) ?? 1,
            currency: p.currency,
          }))
        )
      : [];

  const data: QuotePdfData = {
    items: lines,
    itemsTotalQty: lines.reduce((acc, item) => acc + item.qty, 0),
    totalsByCurrency,
    mixedCurrencies: options.showPrices ? mixedCurrencies : false,
  };

  if (options.customerName) {
    data.customerName = options.customerName;
  }

  if (options.showPrices && options.showTotal && totalsByCurrency.length === 1) {
    data.total = totalsByCurrency[0].total;
    data.totalMinor = totalsByCurrency[0].totalMinor;
    data.currency = totalsByCurrency[0].currency;
  }

  return { data };
}
