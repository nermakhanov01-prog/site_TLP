import type { MetadataRoute } from "next";
import { getActiveProducts } from "@/lib/products";
import { locales, site } from "@/lib/site";

const paths = ["", "/shop", "/cart", "/services", "/about", "/quiz", "/contacts"];

export const dynamic = "force-dynamic";

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const entries: MetadataRoute.Sitemap = [];
  const products = await getActiveProducts();

  for (const locale of locales) {
    for (const path of paths) {
      entries.push({
        url: `${site.domain}/${locale}${path}`,
        lastModified: new Date(),
        changeFrequency: path === "" ? "weekly" : "monthly",
        priority: path === "" ? 1 : path === "/shop" ? 0.8 : 0.7,
      });
    }

    for (const product of products) {
      entries.push({
        url: `${site.domain}/${locale}/shop/${product.id}`,
        lastModified: new Date(product.createdAt),
        changeFrequency: "weekly",
        priority: 0.6,
      });
    }
  }

  return entries;
}
