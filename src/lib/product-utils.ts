export type ProductType = "product" | "service";

export type Product = {
  id: string;
  title: string;
  description: string;
  price: number;
  currency: string;
  type: ProductType;
  image: string;
  /** Short visual theme key for cover art when image is empty */
  cover: string;
  format: string;
  duration: string;
  includes: string[];
  active: boolean;
  createdAt: string;
  updatedAt?: string;
};

const MAX_IMAGE_URL_CHARS = 500;
const SAFE_LOCAL_PATH_RE = /^\/(?!\/)[a-zA-Z0-9._~!$&'()*+,;=:@/%-]*$/;

/**
 * Validates and normalizes `product.image`.
 * Accepts ONLY empty string, safe root-relative `/...` path (no `//`, `..`, backslash, control chars),
 * or a valid `https://` URL without embedded credentials.
 * Returns normalized string on success, or `null` when invalid/unsafe.
 */
export function validateProductImageUrl(raw: unknown): string | null {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") return null;

  const trimmed = raw.trim();
  if (trimmed === "") return "";
  if (trimmed.length > MAX_IMAGE_URL_CHARS) return null;
  if (/[\x00-\x1f\x7f\s\\]/.test(trimmed)) return null;

  if (trimmed.startsWith("/")) {
    if (!SAFE_LOCAL_PATH_RE.test(trimmed)) return null;
    const segments = trimmed.split("/");
    if (segments.some((seg) => seg === "..")) return null;
    return trimmed;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  if (parsed.username || parsed.password) return null;
  return parsed.toString();
}

export function isSafeProductImageUrl(raw: unknown): boolean {
  const validated = validateProductImageUrl(raw);
  return validated !== null && validated !== "";
}

export function normalizeProductType(value: unknown): ProductType {
  return value === "product" ? "product" : "service";
}

export function normalizeIncludes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => String(item || "").trim())
    .filter(Boolean)
    .slice(0, 12);
}

export function formatPrice(price: number, currency = "₸") {
  return `${price.toLocaleString("ru-RU")} ${currency}`;
}

export function coverKeyForProduct(product: Pick<Product, "id" | "cover" | "type">) {
  if (product.cover) return product.cover;
  const map: Record<string, string> = {
    p1: "consult",
    p2: "negotiate",
    p3: "restructure",
    p4: "docs",
    p5: "bankruptcy",
    p6: "guide",
  };
  return map[product.id] || (product.type === "product" ? "docs" : "consult");
}
