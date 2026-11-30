import type Database from "better-sqlite3";
import { upsertClientInTx } from "@/lib/clients";
import {
  hasMixedCurrencies,
  normalizeCurrencyCode,
  sumMonetaryLines,
} from "@/lib/currency";
import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { generateSecureId } from "@/lib/id";
import {
  MAX_CUSTOMER_NAME_LENGTH,
  MAX_ORDER_ITEMS,
  MAX_QTY_PER_ITEM,
} from "@/lib/order-limits";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";

export type OrderItem = {
  productId: string;
  title: string;
  price: number;
  currency: string;
  qty: number;
};

export type OrderChannel = "whatsapp" | "telegram";

export type OrderStatus = "new" | "processing" | "done" | "cancelled";

export type Order = {
  id: string;
  customerName: string;
  customerPhone: string;
  items: OrderItem[];
  total: number;
  currency: string;
  channel: OrderChannel;
  status: OrderStatus;
  createdAt: string;
  updatedAt?: string;
  idempotencyKey?: string;
};

export type CreateOrderInput = {
  customerName: string;
  customerPhone: string;
  items: { productId: string; qty: number }[];
  channel: OrderChannel;
  idempotencyKey?: string;
  expectedTotal?: number;
  expectedCurrency?: string;
  /** When true (default), throws `unavailable_items` if any requested item is missing/inactive */
  strictItems?: boolean;
};

type OrderRow = {
  id: string;
  customer_name: string;
  customer_phone: string;
  customer_phone_key: string;
  total: number;
  currency: string;
  channel: string;
  status: string;
  idempotency_key: string | null;
  telegram_notified_at: string | null;
  created_at: string;
  updated_at: string;
};

type OrderItemRow = {
  id: number;
  order_id: string;
  product_id: string;
  title: string;
  price: number;
  currency: string;
  qty: number;
};

type ProductCatalogRow = {
  id: string;
  title: string;
  price: number;
  currency: string;
  active: number;
};

const MAX_ITEMS = MAX_ORDER_ITEMS;
const MAX_PHONE_LENGTH = 32;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;

const STATUSES: OrderStatus[] = ["new", "processing", "done", "cancelled"];

function normalizeChannel(value: unknown): OrderChannel {
  return value === "telegram" ? "telegram" : "whatsapp";
}

function normalizeStatus(value: unknown): OrderStatus {
  return STATUSES.includes(value as OrderStatus)
    ? (value as OrderStatus)
    : "new";
}

/** Strips control/invisible characters, collapses whitespace and caps length. */
export function sanitizeCustomerName(value: string): string {
  return value
    .replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CUSTOMER_NAME_LENGTH)
    .trim();
}

function normalizeIdempotencyKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, 160);
  return trimmed ? trimmed : undefined;
}

function scopeIdempotencyKey(
  phoneKey: string,
  rawKey: string | undefined
): string | undefined {
  if (!rawKey) return undefined;
  const prefix = `${phoneKey}:`;
  return rawKey.startsWith(prefix)
    ? rawKey.slice(0, 160)
    : `${prefix}${rawKey}`.slice(0, 160);
}

function makeOrderId() {
  return generateSecureId("o");
}

function rowToOrder(row: OrderRow, itemRows: OrderItemRow[]): Order {
  const items: OrderItem[] = itemRows.map((i) => ({
    productId: i.product_id,
    title: i.title,
    price: Number(i.price) || 0,
    currency: i.currency || "₸",
    qty: Math.min(MAX_QTY_PER_ITEM, Math.max(1, Math.floor(Number(i.qty) || 1))),
  }));
  const computed = sumMonetaryLines(items);

  return {
    id: row.id,
    customerName: row.customer_name,
    customerPhone: row.customer_phone,
    items,
    total: items.length > 0 ? computed.total : Number(row.total) || 0,
    currency: items.length > 0 ? computed.currency : row.currency || "₸",
    channel: normalizeChannel(row.channel),
    status: normalizeStatus(row.status),
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
  };
}

function resolveItemsInTx(
  db: Database.Database,
  rawItems: { productId: string; qty: number }[],
  strict: boolean
): OrderItem[] {
  const rows = db
    .prepare("SELECT id, title, price, currency, active FROM products")
    .all() as ProductCatalogRow[];
  const byId = new Map(rows.map((p) => [p.id, p]));

  const merged = new Map<string, number>();
  for (const raw of rawItems.slice(0, MAX_ITEMS)) {
    const productId = String(raw.productId || "").trim();
    if (!productId) {
      if (strict) throw new Error("unavailable_items");
      continue;
    }
    const product = byId.get(productId);
    if (!product || product.active === 0) {
      if (strict) throw new Error("unavailable_items");
      continue;
    }
    const qty = Math.min(
      MAX_QTY_PER_ITEM,
      Math.max(1, Math.floor(Number(raw.qty) || 1))
    );
    merged.set(productId, (merged.get(productId) || 0) + qty);
  }

  const items: OrderItem[] = [];
  for (const [productId, qty] of merged) {
    const product = byId.get(productId);
    if (!product || product.active === 0) {
      if (strict) throw new Error("unavailable_items");
      continue;
    }
    items.push({
      productId: product.id,
      title: product.title,
      price: Number(product.price) || 0,
      currency: product.currency || "₸",
      qty: Math.min(MAX_QTY_PER_ITEM, qty),
    });
  }
  return items;
}

export async function getOrders(): Promise<Order[]> {
  const db = getDb();
  const readSnapshot = db.transaction(() => {
    const orderRows = db
      .prepare("SELECT * FROM orders ORDER BY created_at DESC")
      .all() as OrderRow[];
    const itemRows = db
      .prepare("SELECT * FROM order_items ORDER BY id ASC")
      .all() as OrderItemRow[];
    return { orderRows, itemRows };
  });

  const { orderRows, itemRows } = readSnapshot();
  const itemsByOrder = new Map<string, OrderItemRow[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.order_id);
    if (list) list.push(item);
    else itemsByOrder.set(item.order_id, [item]);
  }

  return orderRows.map((row) => rowToOrder(row, itemsByOrder.get(row.id) || []));
}

export async function getOrderById(id: string): Promise<Order | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const db = getDb();
  const readSnapshot = db.transaction(() => {
    const orderRow = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(cleanId) as OrderRow | undefined;
    if (!orderRow) return null;

    const itemRows = db
      .prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC")
      .all(cleanId) as OrderItemRow[];
    return { orderRow, itemRows };
  });

  const data = readSnapshot();
  if (!data) return null;
  return rowToOrder(data.orderRow, data.itemRows);
}

export async function getOrdersByIds(ids: string[]): Promise<Order[]> {
  const uniqueIds = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
  if (uniqueIds.length === 0) return [];

  const placeholders = uniqueIds.map(() => "?").join(", ");
  const db = getDb();
  const readSnapshot = db.transaction(() => {
    const orderRows = db
      .prepare(
        `SELECT * FROM orders WHERE id IN (${placeholders}) ORDER BY created_at DESC`
      )
      .all(...uniqueIds) as OrderRow[];
    if (orderRows.length === 0) {
      return { orderRows: [] as OrderRow[], itemRows: [] as OrderItemRow[] };
    }

    const foundIds = orderRows.map((r) => r.id);
    const itemPlaceholders = foundIds.map(() => "?").join(", ");
    const itemRows = db
      .prepare(
        `SELECT * FROM order_items WHERE order_id IN (${itemPlaceholders}) ORDER BY id ASC`
      )
      .all(...foundIds) as OrderItemRow[];
    return { orderRows, itemRows };
  });

  const { orderRows, itemRows } = readSnapshot();
  const itemsByOrder = new Map<string, OrderItemRow[]>();
  for (const item of itemRows) {
    const list = itemsByOrder.get(item.order_id);
    if (list) list.push(item);
    else itemsByOrder.set(item.order_id, [item]);
  }

  return orderRows.map((row) => rowToOrder(row, itemsByOrder.get(row.id) || []));
}

export async function createOrder(input: CreateOrderInput): Promise<Order> {
  const customerName = sanitizeCustomerName(String(input.customerName ?? ""));
  const customerPhone = String(input.customerPhone ?? "")
    .trim()
    .slice(0, MAX_PHONE_LENGTH);
  const phoneKey = normalizePhoneKey(customerPhone);
  const strictItems = input.strictItems ?? true;

  if (!customerName || !isValidKzPhone(phoneKey)) {
    throw new Error("invalid_customer");
  }

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new Error("empty_items");
  }

  const distinctProducts = new Set(
    input.items.map((item) => String(item?.productId ?? "").trim())
  );
  if (distinctProducts.size > MAX_ITEMS) {
    throw new Error("too_many_items");
  }

  const idempotencyKey = scopeIdempotencyKey(
    phoneKey,
    normalizeIdempotencyKey(input.idempotencyKey)
  );

  return withImmediateTransaction((db) => {
    const nowMs = Date.now();

    // 1. Idempotency check FIRST inside BEGIN IMMEDIATE transaction
    if (idempotencyKey) {
      const existingRow = db
        .prepare("SELECT * FROM orders WHERE idempotency_key = ?")
        .get(idempotencyKey) as OrderRow | undefined;

      if (existingRow) {
        const ageMs = nowMs - new Date(existingRow.created_at).getTime();
        if (ageMs <= IDEMPOTENCY_TTL_MS) {
          const desiredChannel = normalizeChannel(input.channel);
          let updatedRow = existingRow;
          if (normalizeChannel(existingRow.channel) !== desiredChannel) {
            const nextUpdated = nextMonotonicIso(existingRow.updated_at);
            db.prepare(
              "UPDATE orders SET channel = ?, updated_at = ? WHERE id = ?"
            ).run(desiredChannel, nextUpdated, existingRow.id);
            updatedRow = {
              ...existingRow,
              channel: desiredChannel,
              updated_at: nextUpdated,
            };
          }
          const existingItems = db
            .prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC")
            .all(existingRow.id) as OrderItemRow[];
          return rowToOrder(updatedRow, existingItems);
        }

        // Expired >24h: release key so unique partial index accepts the fresh order
        db.prepare(
          "UPDATE orders SET idempotency_key = NULL WHERE id = ?"
        ).run(existingRow.id);
      }
    }

    // 2. Resolve live catalog rows inside the same transaction (zero TOCTOU race)
    const resolvedItems = resolveItemsInTx(db, input.items, strictItems);
    if (resolvedItems.length === 0) {
      throw new Error("empty_items");
    }
    // Totals across currencies would rely on approximate rates; one order = one currency.
    if (hasMixedCurrencies(resolvedItems)) {
      throw new Error("mixed_currency");
    }

    const { total, currency } = sumMonetaryLines(resolvedItems);

    // 3. Detect silent price changes while customer had CheckoutModal open
    if (
      input.expectedTotal !== undefined &&
      Number.isFinite(input.expectedTotal)
    ) {
      const sameCurrency =
        !input.expectedCurrency ||
        normalizeCurrencyCode(input.expectedCurrency) ===
          normalizeCurrencyCode(currency);
      if (
        !sameCurrency ||
        Math.round(input.expectedTotal * 100) !== Math.round(total * 100)
      ) {
        throw new Error("price_changed");
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const order: Order = {
      id: makeOrderId(),
      customerName,
      customerPhone,
      items: resolvedItems,
      total,
      currency,
      channel: normalizeChannel(input.channel),
      status: "new",
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };

    db.prepare(
      `INSERT INTO orders (
        id, customer_name, customer_phone, customer_phone_key,
        total, currency, channel, status, idempotency_key,
        telegram_notified_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)`
    ).run(
      order.id,
      order.customerName,
      order.customerPhone,
      phoneKey,
      order.total,
      order.currency,
      order.channel,
      order.status,
      idempotencyKey ?? null,
      order.createdAt,
      order.updatedAt
    );

    const insertItem = db.prepare(
      `INSERT INTO order_items (
        order_id, product_id, title, price, currency, qty
      ) VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const item of order.items) {
      insertItem.run(
        order.id,
        item.productId,
        item.title,
        item.price,
        item.currency,
        item.qty
      );
    }

    // 4. Atomically sync CRM client in the exact same transaction
    upsertClientInTx(db, {
      name: order.customerName,
      phone: order.customerPhone,
      at: order.createdAt,
      live: true,
    });

    return order;
  });
}

/**
 * Atomically claims the right to send a Telegram alert for an order,
 * preventing duplicate alerts across multiple processes and restarts.
 */
export function claimOrderTelegramNotification(orderId: string): boolean {
  return withImmediateTransaction((db) => {
    const info = db
      .prepare(
        "UPDATE orders SET telegram_notified_at = ? WHERE id = ? AND telegram_notified_at IS NULL"
      )
      .run(new Date().toISOString(), orderId);
    return info.changes > 0;
  });
}

/**
 * Releases a Telegram claim after a failed send, so a retry (e.g. the client
 * replaying the same Idempotency-Key) can notify again instead of losing the alert.
 */
export function releaseOrderTelegramClaim(orderId: string): void {
  withImmediateTransaction((db) => {
    db.prepare("UPDATE orders SET telegram_notified_at = NULL WHERE id = ?").run(
      orderId
    );
  });
}

export async function updateOrderStatus(
  id: string,
  status: OrderStatus,
  options?: { ifUpdatedAt?: string }
): Promise<Order | null> {
  if (!STATUSES.includes(status)) return null;

  let conflict = false;
  const updated = withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT * FROM orders WHERE id = ?")
      .get(id) as OrderRow | undefined;
    if (!row) return null;

    if (options?.ifUpdatedAt && row.updated_at !== options.ifUpdatedAt) {
      conflict = true;
      return null;
    }

    const nextUpdatedAt = nextMonotonicIso(row.updated_at);
    const info = db
      .prepare(
        "UPDATE orders SET status = ?, updated_at = ? WHERE id = ? AND updated_at = ?"
      )
      .run(status, nextUpdatedAt, id, row.updated_at);

    if (info.changes === 0) {
      conflict = true;
      return null;
    }

    const items = db
      .prepare("SELECT * FROM order_items WHERE order_id = ? ORDER BY id ASC")
      .all(id) as OrderItemRow[];

    return rowToOrder(
      { ...row, status, updated_at: nextUpdatedAt },
      items
    );
  });

  if (conflict) {
    throw new Error("conflict");
  }

  return updated;
}

/** Throws `has_invoices` while any invoice (including drafts) still references the order. */
export async function deleteOrder(id: string): Promise<boolean> {
  return withImmediateTransaction((db) => {
    const invoicesTable = db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoices'"
      )
      .get();
    if (invoicesTable) {
      const linked = db
        .prepare("SELECT 1 FROM invoices WHERE order_id = ? LIMIT 1")
        .get(id);
      if (linked) throw new Error("has_invoices");
    }
    const info = db.prepare("DELETE FROM orders WHERE id = ?").run(id);
    return info.changes > 0;
  });
}

export function isOrderStatus(value: unknown): value is OrderStatus {
  return STATUSES.includes(value as OrderStatus);
}
