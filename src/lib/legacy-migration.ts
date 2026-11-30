import fs from "fs";
import path from "path";
import type Database from "better-sqlite3";
import { sumMonetaryLines } from "@/lib/currency";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { normalizeIncludes, normalizeProductType } from "@/lib/product-utils";

export type LegacyMigrationReport = {
  skipped: boolean;
  productsImported: number;
  clientsImported: number;
  ordersImported: number;
  orderItemsImported: number;
  leadsImported: number;
  totals: {
    products: number;
    clients: number;
    orders: number;
    orderItems: number;
    leads: number;
  };
};

function readJsonArraySafe(filePath: string): Record<string, unknown>[] {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === "object" && !Array.isArray(item)
        )
      : [];
  } catch (error) {
    console.error(`[sqlite:legacy-import] Failed reading ${filePath}:`, error);
    return [];
  }
}

function legacyClientPhoneKey(phone: string, explicitKey?: unknown): string {
  const explicit = typeof explicitKey === "string" ? explicitKey.trim() : "";
  if (/^7\d{10}$/.test(explicit)) return explicit;

  const normalized = normalizePhoneKey(phone);
  if (isValidKzPhone(normalized)) return normalized;

  // Preserve historical pre-fix records such as "+7888888888" (10 digits after +7)
  const digits = phone.replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("7")) {
    return `7${digits}`;
  }
  return digits;
}

/**
 * Idempotently imports legacy JSON files (`products.json`, `clients.json`,
 * `orders.json`, `leads.json`) inside an already-open SQLite write transaction.
 */
export function importLegacyJsonInTx(
  db: Database.Database,
  jsonDir: string,
  options?: { force?: boolean }
): LegacyMigrationReport {
  const alreadyApplied = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get("legacy_json_v1");

  const getCounts = () => ({
    products: (
      db.prepare("SELECT COUNT(*) AS c FROM products").get() as { c: number }
    ).c,
    clients: (
      db.prepare("SELECT COUNT(*) AS c FROM clients").get() as { c: number }
    ).c,
    orders: (
      db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }
    ).c,
    orderItems: (
      db.prepare("SELECT COUNT(*) AS c FROM order_items").get() as { c: number }
    ).c,
    leads: (db.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number })
      .c,
  });

  if (alreadyApplied && !options?.force) {
    return {
      skipped: true,
      productsImported: 0,
      clientsImported: 0,
      ordersImported: 0,
      orderItemsImported: 0,
      leadsImported: 0,
      totals: getCounts(),
    };
  }

  let productsImported = 0;
  let clientsImported = 0;
  let ordersImported = 0;
  let orderItemsImported = 0;
  let leadsImported = 0;

  // 1. Products
  const insertProduct = db.prepare(`
    INSERT OR IGNORE INTO products (
      id, title, description, price, currency, type, image, cover,
      format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const raw of readJsonArraySafe(path.join(jsonDir, "products.json"))) {
    const id = String(raw.id || "").trim();
    const title = String(raw.title || "").trim();
    if (!id || !title) continue;
    const createdAt = String(raw.createdAt || new Date().toISOString());
    const updatedAt = String(raw.updatedAt || createdAt);
    const info = insertProduct.run(
      id,
      title,
      String(raw.description || ""),
      Number(raw.price) || 0,
      String(raw.currency || "₸"),
      normalizeProductType(raw.type),
      String(raw.image || ""),
      String(raw.cover || ""),
      String(raw.format || ""),
      String(raw.duration || ""),
      JSON.stringify(normalizeIncludes(raw.includes)),
      raw.active === false ? 0 : 1,
      createdAt,
      updatedAt
    );
    productsImported += info.changes;
  }

  // 2. Clients
  const insertClient = db.prepare(`
    INSERT INTO clients (
      id, name, phone, phone_key, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(phone_key) DO NOTHING
  `);

  for (const raw of readJsonArraySafe(path.join(jsonDir, "clients.json"))) {
    const name = String(raw.name || "").trim();
    const phone = String(raw.phone || "").trim();
    const phoneKey = legacyClientPhoneKey(phone, raw.phoneKey);
    if (!name || !/^7\d{10}$/.test(phoneKey)) continue;
    const id = String(raw.id || `c${phoneKey}`).trim();
    const createdAt = String(raw.createdAt || new Date().toISOString());
    const updatedAt = String(raw.updatedAt || createdAt);
    const deletedAt = raw.deletedAt ? String(raw.deletedAt) : null;
    const info = insertClient.run(
      id,
      name,
      phone || `+${phoneKey}`,
      phoneKey,
      createdAt,
      updatedAt,
      deletedAt
    );
    clientsImported += info.changes;
  }

  // 3. Orders + order_items
  const insertOrder = db.prepare(`
    INSERT OR IGNORE INTO orders (
      id, customer_name, customer_phone, customer_phone_key,
      total, currency, channel, status, idempotency_key,
      telegram_notified_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertOrderItem = db.prepare(`
    INSERT INTO order_items (
      order_id, product_id, title, price, currency, qty
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);

  const validStatuses = new Set(["new", "processing", "done", "cancelled"]);
  for (const raw of readJsonArraySafe(path.join(jsonDir, "orders.json"))) {
    const id = String(raw.id || "").trim();
    const customerName = String(raw.customerName || "").trim();
    const customerPhone = String(raw.customerPhone || "").trim();
    if (!id || !customerName || !customerPhone) continue;

    const rawItems = Array.isArray(raw.items) ? raw.items : [];
    const items = rawItems
      .map((item) => {
        if (!item || typeof item !== "object") return null;
        const obj = item as Record<string, unknown>;
        const productId = String(obj.productId || "").trim();
        const title = String(obj.title || "").trim();
        const price = Number(obj.price);
        const qty = Number(obj.qty);
        if (!productId || !title || !Number.isFinite(price) || price < 0) {
          return null;
        }
        if (!Number.isFinite(qty) || qty < 1) return null;
        return {
          productId,
          title,
          price,
          currency: String(obj.currency || "₸"),
          qty: Math.min(20, Math.floor(qty)),
        };
      })
      .filter((i): i is NonNullable<typeof i> => Boolean(i));

    const computed = sumMonetaryLines(items);
    const total =
      items.length > 0 ? computed.total : Math.max(0, Number(raw.total) || 0);
    const currency =
      items.length > 0 ? computed.currency : String(raw.currency || "₸");
    const channel = raw.channel === "telegram" ? "telegram" : "whatsapp";
    const status = validStatuses.has(String(raw.status))
      ? String(raw.status)
      : "new";
    const createdAt = String(raw.createdAt || new Date().toISOString());
    const updatedAt = String(raw.updatedAt || createdAt);
    const phoneKey = legacyClientPhoneKey(customerPhone);
    const rawOrderKey =
      typeof raw.idempotencyKey === "string" ? raw.idempotencyKey.trim() : "";
    const idempotencyKey = rawOrderKey
      ? (
          rawOrderKey.startsWith(`${phoneKey}:`)
            ? rawOrderKey
            : `${phoneKey}:${rawOrderKey}`
        ).slice(0, 160)
      : null;

    const info = insertOrder.run(
      id,
      customerName,
      customerPhone,
      phoneKey,
      total,
      currency,
      channel,
      status,
      idempotencyKey,
      createdAt,
      createdAt,
      updatedAt
    );

    if (info.changes > 0) {
      ordersImported += 1;
      for (const item of items) {
        insertOrderItem.run(
          id,
          item.productId,
          item.title,
          item.price,
          item.currency,
          item.qty
        );
        orderItemsImported += 1;
      }
    }
  }

  // 4. Leads
  const insertLead = db.prepare(`
    INSERT OR IGNORE INTO leads (
      id, name, phone, phone_key, message, locale, source,
      answers_json, status, delivery, delivery_error,
      telegram_notified_at, idempotency_key, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const validLeadStatuses = new Set(["new", "contacted", "done"]);
  const validDeliveries = new Set([
    "pending",
    "bitrix",
    "local_only",
    "bitrix_failed",
  ]);

  for (const raw of readJsonArraySafe(path.join(jsonDir, "leads.json"))) {
    const id = String(raw.id || "").trim();
    const name = String(raw.name || "").trim();
    const phone = String(raw.phone || "").trim();
    if (!id || !name || !phone) continue;

    const phoneKey = legacyClientPhoneKey(phone);
    const createdAt = String(raw.createdAt || new Date().toISOString());
    const updatedAt = String(raw.updatedAt || createdAt);
    const answers =
      raw.answers && typeof raw.answers === "object" && !Array.isArray(raw.answers)
        ? JSON.stringify(raw.answers)
        : null;
    const status = validLeadStatuses.has(String(raw.status))
      ? String(raw.status)
      : "new";
    const delivery = validDeliveries.has(String(raw.delivery))
      ? String(raw.delivery)
      : "local_only";
    const rawLeadKey =
      typeof raw.idempotencyKey === "string" ? raw.idempotencyKey.trim() : "";
    const idempotencyKey = rawLeadKey
      ? (
          rawLeadKey.startsWith(`${phoneKey}:`)
            ? rawLeadKey
            : `${phoneKey}:${rawLeadKey}`
        ).slice(0, 160)
      : null;

    const info = insertLead.run(
      id,
      name,
      phone,
      phoneKey,
      raw.message ? String(raw.message).trim() : null,
      String(raw.locale || "ru"),
      String(raw.source || "website"),
      answers,
      status,
      delivery,
      raw.deliveryError ? String(raw.deliveryError) : null,
      createdAt,
      idempotencyKey,
      createdAt,
      updatedAt
    );
    leadsImported += info.changes;
  }

  const totals = getCounts();
  db.prepare(
    `INSERT INTO schema_migrations (id, applied_at, details_json)
     VALUES (?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       applied_at = excluded.applied_at,
       details_json = excluded.details_json`
  ).run(
    "legacy_json_v1",
    new Date().toISOString(),
    JSON.stringify({
      productsImported,
      clientsImported,
      ordersImported,
      orderItemsImported,
      leadsImported,
      totals,
    })
  );

  return {
    skipped: false,
    productsImported,
    clientsImported,
    ordersImported,
    orderItemsImported,
    leadsImported,
    totals,
  };
}
