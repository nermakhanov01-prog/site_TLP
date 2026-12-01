/**
 * Single source of truth for core SQLite schema (`CORE_SCHEMA_SQL`) and the
 * controlled legacy JSON import procedure (`importLegacyJsonInTx`).
 *
 * Shared by:
 *   - `src/lib/db.ts` (runtime schema bootstrap — NEVER auto-imports legacy JSON)
 *   - `src/lib/legacy-migration.ts` (typed wrapper for explicit programmatic calls)
 *   - `scripts/migrate-sqlite.mjs` (CLI status / schema migration / explicit legacy import)
 */
import fs from "node:fs";
import path from "node:path";
import { LEAD_DELIVERY_SQL_LIST } from "./integrations-schema.mjs";

export const LEGACY_JSON_MIGRATION_ID = "legacy_json_v1";

export const CORE_TABLES = [
  "products",
  "clients",
  "orders",
  "order_items",
  "leads",
  "rate_limits",
];

export const LEGACY_JSON_FILES = [
  "products.json",
  "clients.json",
  "orders.json",
  "leads.json",
];

export const CORE_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS schema_migrations (
  id TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL,
  details_json TEXT
);

CREATE TABLE IF NOT EXISTS products (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  price REAL NOT NULL CHECK (price >= 0),
  currency TEXT NOT NULL DEFAULT '₸',
  type TEXT NOT NULL DEFAULT 'service' CHECK (type IN ('service', 'product')),
  image TEXT NOT NULL DEFAULT '',
  cover TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT '',
  duration TEXT NOT NULL DEFAULT '',
  includes_json TEXT NOT NULL DEFAULT '[]',
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_products_active_created
  ON products(active, created_at DESC);

CREATE TABLE IF NOT EXISTS clients (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  phone_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_clients_deleted_updated
  ON clients(deleted_at, updated_at DESC);

CREATE TABLE IF NOT EXISTS orders (
  id TEXT PRIMARY KEY,
  customer_name TEXT NOT NULL,
  customer_phone TEXT NOT NULL,
  customer_phone_key TEXT NOT NULL,
  total REAL NOT NULL CHECK (total >= 0),
  currency TEXT NOT NULL DEFAULT '₸',
  channel TEXT NOT NULL DEFAULT 'whatsapp' CHECK (channel IN ('whatsapp', 'telegram')),
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'processing', 'done', 'cancelled')),
  idempotency_key TEXT,
  telegram_notified_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_idempotency
  ON orders(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_orders_created_at
  ON orders(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_orders_phone_key
  ON orders(customer_phone_key);

CREATE TABLE IF NOT EXISTS order_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id TEXT NOT NULL,
  title TEXT NOT NULL,
  price REAL NOT NULL CHECK (price >= 0),
  currency TEXT NOT NULL DEFAULT '₸',
  qty INTEGER NOT NULL CHECK (qty >= 1)
);
CREATE INDEX IF NOT EXISTS idx_order_items_order_id
  ON order_items(order_id);

CREATE TABLE IF NOT EXISTS leads (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL,
  phone_key TEXT NOT NULL,
  message TEXT,
  locale TEXT NOT NULL DEFAULT 'ru',
  source TEXT NOT NULL DEFAULT 'website',
  answers_json TEXT,
  status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'done')),
  delivery TEXT NOT NULL DEFAULT 'pending' CHECK (delivery IN (${LEAD_DELIVERY_SQL_LIST})),
  delivery_error TEXT,
  external_id TEXT,
  telegram_notified_at TEXT,
  idempotency_key TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_idempotency
  ON leads(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_leads_created_at
  ON leads(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_phone_key
  ON leads(phone_key);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 0),
  reset_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_limits_reset_at
  ON rate_limits(reset_at);
`;

function normCurrency(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s || s === "₸" || s === "KZT" || s === "ТГ" || s === "ТЕНГЕ") return "KZT";
  if (s === "₽" || s === "RUB" || s === "RUR" || s === "РУБ" || s === "РУБЛИ") return "RUB";
  if (s === "$" || s === "USD" || s === "ДОЛЛАР" || s === "ДОЛЛАРЫ") return "USD";
  return "KZT";
}

function sumLegacyLines(items, fallbackTotal = 0, fallbackCurrency = "₸") {
  if (items.length === 0) {
    return {
      total: Math.max(0, Number(fallbackTotal) || 0),
      currency: String(fallbackCurrency || "₸"),
    };
  }
  const firstCode = normCurrency(items[0].currency);
  const uniform = items.every((i) => normCurrency(i.currency) === firstCode);
  if (uniform) {
    let minor = 0n;
    for (const i of items) {
      const unitMinor = Math.round((Number(i.price) || 0) * 100);
      const qty = Math.max(0, Math.trunc(Number(i.qty) || 0));
      minor += BigInt(unitMinor) * BigInt(qty);
    }
    return { total: Number(minor) / 100, currency: items[0].currency || "₸" };
  }
  // Never fabricate a converted total with fake FX rates for historical mixed-currency orders.
  return {
    total: Math.max(0, Number(fallbackTotal) || 0),
    currency: String(fallbackCurrency || items[0].currency || "₸"),
  };
}

function normalizeLegacyPhoneKey(raw) {
  const trimmed = String(raw || "").trim();
  const digits = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) return digits;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  if (digits.length === 10 && digits.startsWith("7")) return `7${digits}`;
  return digits;
}

function legacyClientPhoneKey(phone, explicitKey) {
  const explicit = typeof explicitKey === "string" ? explicitKey.trim() : "";
  if (/^7\d{10}$/.test(explicit)) return explicit;

  const normalized = normalizeLegacyPhoneKey(phone);
  if (/^77\d{9}$/.test(normalized)) return normalized;

  // Preserve historical pre-fix records such as "+7888888888" (10 digits after +7)
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("7")) return `7${digits}`;
  return digits;
}

function normalizeIncludes(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => String(v ?? "").trim())
    .filter(Boolean)
    .slice(0, 30);
}

function readJsonArraySafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const raw = fs.readFileSync(filePath, "utf8").trim();
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((item) => Boolean(item) && typeof item === "object" && !Array.isArray(item))
      : [];
  } catch (error) {
    console.error(`[sqlite:legacy-import] Failed reading ${filePath}:`, error instanceof Error ? error.name : "error");
    return [];
  }
}

/**
 * Read-only inspection of legacy JSON files present next to the database.
 */
export function inspectLegacyJsonFiles(jsonDir) {
  const present = [];
  for (const file of LEGACY_JSON_FILES) {
    const full = path.join(jsonDir, file);
    if (fs.existsSync(full)) {
      const stat = fs.statSync(full);
      present.push({ file, sizeBytes: stat.size });
    }
  }
  return present;
}

/**
 * Controlled idempotent import of legacy JSON files (`products.json`,
 * `clients.json`, `orders.json`, `leads.json`) inside an already-open SQLite
 * write transaction.
 *
 * Safety guards:
 *  - Skips if `legacy_json_v1` is already recorded (unless `options.force === true`).
 *  - Skips if core tables already contain data (unless `options.force === true`),
 *    preventing stale JSON files from being silently merged into live production DBs.
 */
export function importLegacyJsonInTx(db, jsonDir, options = {}) {
  const force = Boolean(options?.force);

  const getCounts = () => ({
    products: db.prepare("SELECT COUNT(*) AS c FROM products").get().c,
    clients: db.prepare("SELECT COUNT(*) AS c FROM clients").get().c,
    orders: db.prepare("SELECT COUNT(*) AS c FROM orders").get().c,
    orderItems: db.prepare("SELECT COUNT(*) AS c FROM order_items").get().c,
    leads: db.prepare("SELECT COUNT(*) AS c FROM leads").get().c,
  });

  const alreadyApplied = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get(LEGACY_JSON_MIGRATION_ID);

  if (alreadyApplied && !force) {
    return {
      skipped: true,
      skipReason: "already_migrated",
      productsImported: 0,
      clientsImported: 0,
      ordersImported: 0,
      orderItemsImported: 0,
      leadsImported: 0,
      totals: getCounts(),
    };
  }

  const currentTotals = getCounts();
  const hasExistingData =
    currentTotals.products > 0 ||
    currentTotals.clients > 0 ||
    currentTotals.orders > 0 ||
    currentTotals.leads > 0;

  if (hasExistingData && !force) {
    return {
      skipped: true,
      skipReason: "non_empty_database",
      productsImported: 0,
      clientsImported: 0,
      ordersImported: 0,
      orderItemsImported: 0,
      leadsImported: 0,
      totals: currentTotals,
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
      Math.max(0, Number(raw.price) || 0),
      String(raw.currency || "₸"),
      raw.type === "product" ? "product" : "service",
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
        const productId = String(item.productId || "").trim();
        const title = String(item.title || "").trim();
        const price = Number(item.price);
        const qty = Number(item.qty);
        if (!productId || !title || !Number.isFinite(price) || price < 0) return null;
        if (!Number.isFinite(qty) || qty < 1) return null;
        return {
          productId,
          title,
          price,
          currency: String(item.currency || "₸"),
          qty: Math.min(20, Math.floor(qty)),
        };
      })
      .filter(Boolean);

    const computed = sumLegacyLines(items, raw.total, raw.currency);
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
      ? (rawOrderKey.startsWith(`${phoneKey}:`)
          ? rawOrderKey
          : `${phoneKey}:${rawOrderKey}`
        ).slice(0, 160)
      : null;

    const info = insertOrder.run(
      id,
      customerName,
      customerPhone,
      phoneKey,
      computed.total,
      computed.currency,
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
    "processing",
    "delivered",
    "retry_scheduled",
    "failed",
    "configuration_required",
    "delivery_unknown",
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
      ? (rawLeadKey.startsWith(`${phoneKey}:`)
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
    LEGACY_JSON_MIGRATION_ID,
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
