import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { generateSecureId } from "@/lib/id";
import {
  normalizeIncludes,
  normalizeProductType,
  validateProductImageUrl,
  type Product,
} from "./product-utils";

export type { Product } from "./product-utils";
export { formatPrice } from "./product-utils";

type ProductRow = {
  id: string;
  title: string;
  description: string;
  price: number;
  currency: string;
  type: string;
  image: string;
  cover: string;
  format: string;
  duration: string;
  includes_json: string;
  active: number;
  created_at: string;
  updated_at: string;
};

function rowToProduct(row: ProductRow): Product {
  let includesParsed: unknown = [];
  try {
    includesParsed = JSON.parse(row.includes_json || "[]");
  } catch {
    includesParsed = [];
  }

  return {
    id: row.id,
    title: row.title,
    description: row.description,
    price: Number(row.price) || 0,
    currency: row.currency || "₸",
    type: normalizeProductType(row.type),
    image: row.image || "",
    cover: row.cover || "",
    format: row.format || "",
    duration: row.duration || "",
    includes: normalizeIncludes(includesParsed),
    active: row.active !== 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
  };
}

export async function getProducts(): Promise<Product[]> {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM products ORDER BY created_at DESC")
    .all() as ProductRow[];
  return rows.map(rowToProduct);
}

/**
 * Reads active products directly from SQLite WAL (<0.05ms) so SSR pages,
 * AI tools, sitemap, and checkout always observe real-time catalog prices.
 */
export async function getActiveProducts(): Promise<Product[]> {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM products WHERE active = 1 ORDER BY created_at DESC")
    .all() as ProductRow[];
  return rows.map(rowToProduct);
}

export async function getProductById(id: string): Promise<Product | null> {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM products WHERE id = ?")
    .get(id) as ProductRow | undefined;
  return row ? rowToProduct(row) : null;
}

export async function getActiveProductById(
  id: string
): Promise<Product | null> {
  const db = getDb();
  const row = db
    .prepare("SELECT * FROM products WHERE id = ? AND active = 1")
    .get(id) as ProductRow | undefined;
  return row ? rowToProduct(row) : null;
}

export async function getProductsByIds(
  ids: string[],
  options?: { onlyActive?: boolean }
): Promise<Product[]> {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return [];

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const activeClause = options?.onlyActive ? " AND active = 1" : "";
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT * FROM products WHERE id IN (${placeholders})${activeClause} ORDER BY created_at DESC`
    )
    .all(...uniqueIds) as ProductRow[];
  return rows.map(rowToProduct);
}

export async function createProduct(
  input: Omit<Product, "id" | "createdAt" | "updatedAt">
): Promise<Product> {
  const safeImage = validateProductImageUrl(input.image);
  if (safeImage === null) {
    throw new Error("invalid_image_url");
  }
  const now = new Date().toISOString();
  const product: Product = {
    ...input,
    image: safeImage,
    includes: normalizeIncludes(input.includes),
    id: generateSecureId("p"),
    createdAt: now,
    updatedAt: now,
  };

  withImmediateTransaction((db) => {
    db.prepare(
      `INSERT INTO products (
        id, title, description, price, currency, type, image, cover,
        format, duration, includes_json, active, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      product.id,
      product.title,
      product.description,
      product.price,
      product.currency,
      product.type,
      product.image,
      product.cover,
      product.format,
      product.duration,
      JSON.stringify(product.includes),
      product.active ? 1 : 0,
      product.createdAt,
      product.updatedAt
    );
  });

  return product;
}

export async function updateProduct(
  id: string,
  patch: Partial<Omit<Product, "id" | "createdAt" | "updatedAt">>,
  options?: { ifUpdatedAt?: string }
): Promise<Product | null> {
  let updated: Product | null = null;
  let conflict = false;

  const cleanPatch: Partial<Omit<Product, "id" | "createdAt" | "updatedAt">> = {};
  if (patch.title !== undefined) cleanPatch.title = String(patch.title).trim();
  if (patch.description !== undefined)
    cleanPatch.description = String(patch.description).trim();
  if (patch.price !== undefined) cleanPatch.price = Number(patch.price);
  if (patch.currency !== undefined)
    cleanPatch.currency = String(patch.currency).trim() || "₸";
  if (patch.type !== undefined)
    cleanPatch.type = normalizeProductType(patch.type);
  if (patch.image !== undefined) {
    const safeImage = validateProductImageUrl(patch.image);
    if (safeImage === null) {
      throw new Error("invalid_image_url");
    }
    cleanPatch.image = safeImage;
  }
  if (patch.cover !== undefined) cleanPatch.cover = String(patch.cover).trim();
  if (patch.format !== undefined)
    cleanPatch.format = String(patch.format).trim();
  if (patch.duration !== undefined)
    cleanPatch.duration = String(patch.duration).trim();
  if (patch.includes !== undefined)
    cleanPatch.includes = normalizeIncludes(patch.includes);
  if (patch.active !== undefined) cleanPatch.active = Boolean(patch.active);

  if (cleanPatch.title !== undefined && !cleanPatch.title) {
    throw new Error("invalid_fields");
  }
  if (
    cleanPatch.price !== undefined &&
    (!Number.isFinite(cleanPatch.price) || cleanPatch.price < 0)
  ) {
    throw new Error("invalid_price");
  }

  withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT * FROM products WHERE id = ?")
      .get(id) as ProductRow | undefined;
    if (!row) return;

    const current = rowToProduct(row);
    if (
      options?.ifUpdatedAt &&
      current.updatedAt &&
      current.updatedAt !== options.ifUpdatedAt
    ) {
      conflict = true;
      return;
    }

    const next: Product = {
      ...current,
      ...cleanPatch,
      updatedAt: nextMonotonicIso(current.updatedAt),
    };

    const info = db
      .prepare(
        `UPDATE products
         SET title = ?, description = ?, price = ?, currency = ?, type = ?,
             image = ?, cover = ?, format = ?, duration = ?, includes_json = ?,
             active = ?, updated_at = ?
         WHERE id = ? AND updated_at = ?`
      )
      .run(
        next.title,
        next.description,
        next.price,
        next.currency,
        next.type,
        next.image,
        next.cover,
        next.format,
        next.duration,
        JSON.stringify(next.includes),
        next.active ? 1 : 0,
        next.updatedAt,
        id,
        current.updatedAt
      );

    if (info.changes === 0) {
      conflict = true;
      return;
    }
    updated = next;
  });

  if (conflict) {
    throw new Error("conflict");
  }

  return updated;
}

export async function deleteProduct(id: string): Promise<boolean> {
  return withImmediateTransaction((db) => {
    const info = db.prepare("DELETE FROM products WHERE id = ?").run(id);
    return info.changes > 0;
  });
}
