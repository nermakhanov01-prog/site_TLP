#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  AUTH_SESSIONS_MIGRATION_ID,
  AUTH_SESSIONS_SCHEMA_SQL,
} from "./lib/security-schema.mjs";

const ROOT = process.cwd();
const dbPath = process.env.DATABASE_PATH?.trim()
  ? path.resolve(process.env.DATABASE_PATH.trim())
  : path.join(ROOT, "data", "turan.db");
const jsonDir = path.dirname(dbPath);
const statusOnly = process.argv.includes("--status");
const force = process.argv.includes("--force");

const SCHEMA_SQL = `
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
  delivery TEXT NOT NULL DEFAULT 'local_only' CHECK (delivery IN ('pending', 'bitrix', 'local_only', 'bitrix_failed')),
  delivery_error TEXT,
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

const FX_TO_KZT = { KZT: 1, RUB: 5.5, USD: 510, EUR: 550 };

function normCurrency(raw) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s || s === "₸" || s === "KZT" || s === "ТГ" || s === "ТЕНГЕ") return "KZT";
  if (s === "₽" || s === "RUB" || s === "РУБ") return "RUB";
  if (s === "$" || s === "USD") return "USD";
  if (s === "€" || s === "EUR") return "EUR";
  return "KZT";
}

function sumMonetaryLines(items) {
  if (items.length === 0) return { total: 0, currency: "₸" };
  const firstCode = normCurrency(items[0].currency);
  const uniform = items.every((i) => normCurrency(i.currency) === firstCode);
  if (uniform) {
    const total = items.reduce((s, i) => s + Number(i.price) * Number(i.qty), 0);
    return { total: Math.round(total), currency: items[0].currency || "₸" };
  }
  const totalKzt = items.reduce(
    (s, i) =>
      s + Number(i.price) * Number(i.qty) * (FX_TO_KZT[normCurrency(i.currency)] || 1),
    0
  );
  return { total: Math.round(totalKzt), currency: "₸" };
}

function normalizePhoneKey(raw) {
  const trimmed = String(raw || "").trim();
  const d = trimmed.replace(/\D/g, "");
  if (trimmed.startsWith("+")) return d;
  if (d.length === 11 && d.startsWith("8")) return `7${d.slice(1)}`;
  if (d.length === 10 && /^7[04567]\d{8}$/.test(d)) return `7${d}`;
  return d;
}

function legacyPhoneKey(phone, explicitKey) {
  const explicit = typeof explicitKey === "string" ? explicitKey.trim() : "";
  if (/^7\d{10}$/.test(explicit)) return explicit;
  const norm = normalizePhoneKey(phone);
  if (/^7(0|4|5|6|7)\d{8}$/.test(norm)) return norm;
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length === 10 && digits.startsWith("7")) return `7${digits}`;
  return digits;
}

function readJsonArraySafe(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = fs.readFileSync(filePath, "utf8").trim();
  if (!raw) return [];
  const parsed = JSON.parse(raw);
  return Array.isArray(parsed)
    ? parsed.filter((x) => x && typeof x === "object" && !Array.isArray(x))
    : [];
}

function countIfExists(conn, table) {
  const exists = conn
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(table);
  if (!exists) return null;
  return conn.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
}

function getSummary(conn) {
  const counts = {
    products: countIfExists(conn, "products"),
    clients: countIfExists(conn, "clients"),
    orders: countIfExists(conn, "orders"),
    orderItems: countIfExists(conn, "order_items"),
    leads: countIfExists(conn, "leads"),
    rateLimits: countIfExists(conn, "rate_limits"),
    adminSessions: countIfExists(conn, "admin_sessions"),
  };
  const hasMigrations = conn
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'")
    .get();
  const migrations = hasMigrations
    ? conn.prepare("SELECT id, applied_at FROM schema_migrations").all()
    : [];
  return { dbPath, counts, migrations };
}

if (statusOnly) {
  if (!fs.existsSync(dbPath)) {
    console.log(JSON.stringify({ dbPath, exists: false, counts: {}, migrations: [] }, null, 2));
    process.exit(0);
  }
  const ro = new Database(dbPath, { readonly: true, fileMustExist: true });
  try {
    console.log(JSON.stringify(getSummary(ro), null, 2));
  } finally {
    ro.close();
  }
  process.exit(0);
}

fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma("busy_timeout = 8000");
db.pragma("journal_mode = WAL");
db.pragma("synchronous = NORMAL");
db.pragma("foreign_keys = ON");
db.exec(SCHEMA_SQL);

const runMigrate = db.transaction(() => {
  const existingMigration = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get("legacy_json_v1");

  if (existingMigration && !force) {
    return { skipped: true, imported: null };
  }

  let productsImported = 0;
  let clientsImported = 0;
  let ordersImported = 0;
  let orderItemsImported = 0;
  let leadsImported = 0;

  const insProduct = db.prepare(`
    INSERT OR IGNORE INTO products (
      id, title, description, price, currency, type, image, cover,
      format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const p of readJsonArraySafe(path.join(jsonDir, "products.json"))) {
    const id = String(p.id || "").trim();
    const title = String(p.title || "").trim();
    if (!id || !title) continue;
    const createdAt = String(p.createdAt || new Date().toISOString());
    const updatedAt = String(p.updatedAt || createdAt);
    const includes = Array.isArray(p.includes)
      ? p.includes.map((v) => String(v).trim()).filter(Boolean)
      : [];
    const info = insProduct.run(
      id,
      title,
      String(p.description || ""),
      Number(p.price) || 0,
      String(p.currency || "₸"),
      p.type === "product" ? "product" : "service",
      String(p.image || ""),
      String(p.cover || ""),
      String(p.format || ""),
      String(p.duration || ""),
      JSON.stringify(includes),
      p.active === false ? 0 : 1,
      createdAt,
      updatedAt
    );
    productsImported += info.changes;
  }

  const insClient = db.prepare(`
    INSERT INTO clients (
      id, name, phone, phone_key, created_at, updated_at, deleted_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(phone_key) DO NOTHING
  `);
  for (const c of readJsonArraySafe(path.join(jsonDir, "clients.json"))) {
    const name = String(c.name || "").trim();
    const phone = String(c.phone || "").trim();
    const phoneKey = legacyPhoneKey(phone, c.phoneKey);
    if (!name || !/^7\d{10}$/.test(phoneKey)) continue;
    const createdAt = String(c.createdAt || new Date().toISOString());
    const updatedAt = String(c.updatedAt || createdAt);
    const info = insClient.run(
      String(c.id || `c${phoneKey}`),
      name,
      phone || `+${phoneKey}`,
      phoneKey,
      createdAt,
      updatedAt,
      c.deletedAt ? String(c.deletedAt) : null
    );
    clientsImported += info.changes;
  }

  const insOrder = db.prepare(`
    INSERT OR IGNORE INTO orders (
      id, customer_name, customer_phone, customer_phone_key,
      total, currency, channel, status, idempotency_key,
      telegram_notified_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insOrderItem = db.prepare(`
    INSERT INTO order_items (
      order_id, product_id, title, price, currency, qty
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  const validStatuses = new Set(["new", "processing", "done", "cancelled"]);
  for (const o of readJsonArraySafe(path.join(jsonDir, "orders.json"))) {
    const id = String(o.id || "").trim();
    const customerName = String(o.customerName || "").trim();
    const customerPhone = String(o.customerPhone || "").trim();
    if (!id || !customerName || !customerPhone) continue;
    const items = Array.isArray(o.items)
      ? o.items
          .filter(
            (i) =>
              i &&
              typeof i === "object" &&
              i.productId &&
              i.title &&
              Number.isFinite(Number(i.price)) &&
              Number(i.price) >= 0 &&
              Number.isFinite(Number(i.qty)) &&
              Number(i.qty) >= 1
          )
          .map((i) => ({
            productId: String(i.productId).trim(),
            title: String(i.title).trim(),
            price: Number(i.price),
            currency: String(i.currency || "₸"),
            qty: Math.min(20, Math.floor(Number(i.qty))),
          }))
      : [];
    const computed = sumMonetaryLines(items);
    const createdAt = String(o.createdAt || new Date().toISOString());
    const updatedAt = String(o.updatedAt || createdAt);
    const phoneKey = legacyPhoneKey(customerPhone);
    const rawKey =
      typeof o.idempotencyKey === "string" ? o.idempotencyKey.trim() : "";
    const idempotencyKey = rawKey
      ? (rawKey.startsWith(`${phoneKey}:`) ? rawKey : `${phoneKey}:${rawKey}`).slice(0, 160)
      : null;
    const info = insOrder.run(
      id,
      customerName,
      customerPhone,
      phoneKey,
      items.length > 0 ? computed.total : Math.max(0, Number(o.total) || 0),
      items.length > 0 ? computed.currency : String(o.currency || "₸"),
      o.channel === "telegram" ? "telegram" : "whatsapp",
      validStatuses.has(String(o.status)) ? String(o.status) : "new",
      idempotencyKey,
      createdAt,
      createdAt,
      updatedAt
    );
    if (info.changes > 0) {
      ordersImported += 1;
      for (const item of items) {
        insOrderItem.run(
          id,
          String(item.productId),
          String(item.title),
          Number(item.price) || 0,
          String(item.currency || "₸"),
          Math.min(20, Math.max(1, Math.floor(Number(item.qty) || 1)))
        );
        orderItemsImported += 1;
      }
    }
  }

  const insLead = db.prepare(`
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
  for (const l of readJsonArraySafe(path.join(jsonDir, "leads.json"))) {
    const id = String(l.id || "").trim();
    const name = String(l.name || "").trim();
    const phone = String(l.phone || "").trim();
    if (!id || !name || !phone) continue;
    const createdAt = String(l.createdAt || new Date().toISOString());
    const updatedAt = String(l.updatedAt || createdAt);
    const info = insLead.run(
      id,
      name,
      phone,
      legacyPhoneKey(phone),
      l.message ? String(l.message).trim() : null,
      String(l.locale || "ru"),
      String(l.source || "website"),
      l.answers && typeof l.answers === "object" ? JSON.stringify(l.answers) : null,
      validLeadStatuses.has(String(l.status)) ? String(l.status) : "new",
      validDeliveries.has(String(l.delivery)) ? String(l.delivery) : "local_only",
      l.deliveryError ? String(l.deliveryError) : null,
      createdAt,
      typeof l.idempotencyKey === "string" && l.idempotencyKey.trim()
        ? l.idempotencyKey.trim().slice(0, 160)
        : null,
      createdAt,
      updatedAt
    );
    leadsImported += info.changes;
  }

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
    })
  );

  return {
    skipped: false,
    imported: {
      productsImported,
      clientsImported,
      ordersImported,
      orderItemsImported,
      leadsImported,
    },
  };
});

const runSecurityBootstrap = db.transaction(() => {
  db.exec(AUTH_SESSIONS_SCHEMA_SQL);
  db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
  ).run(
    AUTH_SESSIONS_MIGRATION_ID,
    new Date().toISOString(),
    JSON.stringify({ tables: ["admin_sessions", "admin_auth_state"] })
  );
});

const result = runMigrate.immediate();
runSecurityBootstrap.immediate();
db.pragma("wal_checkpoint(TRUNCATE)");
console.log(JSON.stringify({ ...result, ...getSummary(db) }, null, 2));
db.close();
