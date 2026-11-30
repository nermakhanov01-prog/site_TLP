import { formatPrice, getActiveProducts, getProducts, type Product } from "@/lib/products";
import { defineTool } from "../registry";
import type { AIAction } from "../types";

/**
 * Loads active products directly from SQLite WAL (`products` table)
 * for both Next.js requests and standalone AI tools / workers.
 */
export async function loadActiveCatalog(): Promise<Product[]> {
  try {
    return await getActiveProducts();
  } catch {
    const all = await getProducts();
    return all.filter((p) => p.active);
  }
}

type CatalogToolArgs = {
  query?: string;
  productId?: string;
  type?: "service" | "product" | "all";
};

export const catalogTool = defineTool<CatalogToolArgs>({
  name: "get_service_packages",
  description:
    "Возвращает актуальные юридические пакеты услуг и цифровые продукты Turan Law Partners с ценами, сроками и составом работ.",
  promptHint: {
    ru: "когда клиент спрашивает цены, пакеты услуг, что входит в сопровождение или просит подобрать услугу.",
    kk: "клиент баға, тариф немесе қызмет құрамын сұрағанда шақыр.",
  },
  parameters: {
    type: "object",
    properties: {
      query: {
        type: "string",
        description:
          "Поисковый запрос по названию или описанию услуги (например: банкротство, реструктуризация, консультация)",
      },
      productId: {
        type: "string",
        description: "Точный ID пакета услуг, если известен (например: p1, p5)",
      },
      type: {
        type: "string",
        enum: ["service", "product", "all"],
        description: "Фильтр по типу: юридическая услуга или цифровой продукт",
      },
    },
  },
  async execute(args, context) {
    const allProducts = await loadActiveCatalog();
    const ru = context.locale !== "kk";

    let matched = allProducts;

    if (args.productId) {
      const exact = allProducts.filter((p) => p.id === args.productId);
      if (exact.length > 0) matched = exact;
    } else {
      if (args.type && args.type !== "all") {
        matched = matched.filter((p) => p.type === args.type);
      }
      if (args.query && args.query.trim()) {
        const q = args.query.trim().toLowerCase();
        const filtered = matched.filter(
          (p) =>
            p.title.toLowerCase().includes(q) ||
            p.description.toLowerCase().includes(q) ||
            p.includes.some((inc) => inc.toLowerCase().includes(q))
        );
        if (filtered.length > 0) matched = filtered;
      }
    }

    const items = matched.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      price: p.price,
      currency: p.currency,
      formattedPrice: formatPrice(p.price, p.currency),
      type: p.type,
      format: p.format,
      duration: p.duration,
      includes: p.includes,
      url: `/${context.locale}/shop/${p.id}`,
    }));

    const actions: AIAction[] = matched.slice(0, 2).map((p) => ({
      id: `pkg-${p.id}`,
      label: `${p.title} (${formatPrice(p.price, p.currency)})`,
      href: `/${context.locale}/shop/${p.id}`,
      variant: "primary",
    }));

    actions.push({
      id: "all-packages",
      label: ru ? "Все пакеты услуг" : "Барлық пакеттер",
      href: `/${context.locale}/shop`,
      variant: "outline",
    });

    return {
      data: {
        count: items.length,
        items,
      },
      actions,
    };
  },
});
