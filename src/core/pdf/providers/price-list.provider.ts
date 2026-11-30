import { normalizeCurrencyCode, type DisplayCurrency } from "@/lib/currency";
import { getActiveProducts, getProductsByIds } from "@/lib/products";
import type { Product, ProductType } from "@/lib/product-utils";
import { PdfError } from "../errors";
import { MAX_PRICE_LIST_ITEMS } from "../limits";
import type { PdfProviderResult } from "../registry";
import type { PdfNormalizedOptions, PriceListPdfRequest } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/providers/price-list.provider.ts is server-only");
}

export type PriceListPdfItem = {
  index: number;
  id: string;
  title: string;
  type: ProductType;
  description?: string;
  format?: string;
  duration?: string;
  price?: number;
  currency?: DisplayCurrency;
};

export type PriceListPdfGroup = {
  type: ProductType;
  items: PriceListPdfItem[];
};

export type PriceListPdfData = {
  mode: PriceListPdfRequest["source"]["mode"];
  totalCount: number;
  grouped: boolean;
  groups: PriceListPdfGroup[];
  flatItems: PriceListPdfItem[];
};

function toItem(
  product: Product,
  index: number,
  options: PdfNormalizedOptions
): PriceListPdfItem {
  const item: PriceListPdfItem = {
    index,
    id: product.id,
    title: product.title,
    type: product.type,
  };

  if (options.showDescriptions && product.description.trim()) {
    item.description = product.description.trim();
  }
  if (product.format.trim()) {
    item.format = product.format.trim();
  }
  if (product.duration.trim()) {
    item.duration = product.duration.trim();
  }
  if (options.showPrices) {
    item.price = Number(product.price) || 0;
    item.currency = normalizeCurrencyCode(product.currency);
  }

  return item;
}

export async function loadPriceListPdfData(
  request: PriceListPdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<PriceListPdfData>> {
  let products: Product[];

  if (request.source.mode === "all_active") {
    products = await getActiveProducts();
  } else {
    // Deduplicate while preserving the caller's order so ["p1", "p1"] does not print twice.
    const requestedIds = Array.from(new Set(request.source.productIds));
    if (requestedIds.length > MAX_PRICE_LIST_ITEMS) {
      throw new PdfError(
        "limit_exceeded",
        400,
        `Прайс-лист поддерживает не более ${MAX_PRICE_LIST_ITEMS} позиций`
      );
    }
    const found = await getProductsByIds(requestedIds, { onlyActive: true });
    const byId = new Map(found.map((p) => [p.id, p]));
    const missing = requestedIds.filter((id) => !byId.has(id));
    if (missing.length > 0) {
      throw new PdfError(
        "not_found",
        404,
        "Некоторые выбранные позиции прайс-листа не найдены или скрыты"
      );
    }
    products = requestedIds.map((id) => byId.get(id)!);
  }

  if (products.length === 0) {
    throw new PdfError(
      "not_found",
      404,
      "В каталоге нет активных позиций для формирования прайс-листа"
    );
  }

  if (products.length > MAX_PRICE_LIST_ITEMS) {
    throw new PdfError(
      "limit_exceeded",
      400,
      `В прайс-листе ${products.length} позиций (допустимый лимит — ${MAX_PRICE_LIST_ITEMS}). Выберите подмножество услуг.`
    );
  }

  const flatItems = products.map((p, idx) => toItem(p, idx + 1, options));

  const groups: PriceListPdfGroup[] = [];
  if (options.groupByType) {
    const services = products
      .filter((p) => p.type === "service")
      .map((p, idx) => toItem(p, idx + 1, options));
    const digitalProducts = products
      .filter((p) => p.type === "product")
      .map((p, idx) => toItem(p, idx + 1, options));

    if (services.length > 0) {
      groups.push({ type: "service", items: services });
    }
    if (digitalProducts.length > 0) {
      groups.push({ type: "product", items: digitalProducts });
    }
  }

  return {
    data: {
      mode: request.source.mode,
      totalCount: products.length,
      grouped: options.groupByType && groups.length > 0,
      groups,
      flatItems,
    },
  };
}
