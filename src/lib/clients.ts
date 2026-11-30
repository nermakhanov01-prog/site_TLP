import type Database from "better-sqlite3";
import { convertCurrency, normalizeCurrencyCode } from "@/lib/currency";
import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";

export type Client = {
  id: string;
  name: string;
  phone: string;
  phoneKey: string;
  createdAt: string;
  updatedAt: string;
  /** Soft-delete: hidden in CRM until a newer order/lead arrives */
  deletedAt?: string | null;
};

export type ClientWithStats = Client & {
  ordersCount: number;
  totalSpent: number;
  currency: string;
  lastOrderAt: string | null;
};

type ClientRow = {
  id: string;
  name: string;
  phone: string;
  phone_key: string;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
};

type OrderStatsRow = {
  id: string;
  customer_name: string;
  customer_phone: string;
  customer_phone_key: string;
  total: number;
  currency: string;
  created_at: string;
};

export { normalizePhoneKey, isValidKzPhone };

function isStoredPhoneKey(key: string): boolean {
  return /^7\d{10}$/.test(key);
}

function rowToClient(row: ClientRow): Client {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    phoneKey: row.phone_key,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at ?? null,
  };
}

function resolveOrderPhoneKey(row: OrderStatsRow): string {
  const normalized = normalizePhoneKey(row.customer_phone);
  if (isValidKzPhone(normalized)) return normalized;
  if (isStoredPhoneKey(row.customer_phone_key)) return row.customer_phone_key;
  return "";
}

function mergeOrdersIntoClientMap(
  initialClients: Client[],
  orders: OrderStatsRow[]
): Map<string, Client> {
  const map = new Map(initialClients.map((c) => [c.phoneKey, c]));
  const sorted = [...orders].sort(
    (a, b) =>
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );

  for (const order of sorted) {
    const name = order.customer_name.trim();
    const phone = order.customer_phone.trim();
    const phoneKey = resolveOrderPhoneKey(order);
    if (!name || !isStoredPhoneKey(phoneKey)) continue;

    const existing = map.get(phoneKey);
    if (!existing) {
      map.set(phoneKey, {
        id: `c${phoneKey}`,
        name,
        phone,
        phoneKey,
        createdAt: order.created_at,
        updatedAt: order.created_at,
        deletedAt: null,
      });
      continue;
    }

    const orderTime = new Date(order.created_at).getTime();
    const deletedTime = existing.deletedAt
      ? new Date(existing.deletedAt).getTime()
      : null;

    if (deletedTime !== null && orderTime <= deletedTime) {
      continue;
    }

    const existingUpdatedTime = new Date(existing.updatedAt).getTime();
    const isOrderNewer = orderTime >= existingUpdatedTime;

    map.set(phoneKey, {
      ...existing,
      // Never overwrite a newer name/phone (e.g. updated via AI chat/lead) with an older order's name!
      name: isOrderNewer ? name : existing.name,
      phone: isOrderNewer ? phone : existing.phone,
      deletedAt:
        deletedTime !== null && orderTime > deletedTime
          ? null
          : existing.deletedAt,
      updatedAt: isOrderNewer ? order.created_at : existing.updatedAt,
      createdAt:
        orderTime < new Date(existing.createdAt).getTime()
          ? order.created_at
          : existing.createdAt,
    });
  }

  return map;
}

function buildStats(clients: Client[], orders: OrderStatsRow[]): ClientWithStats[] {
  const byPhone = new Map<
    string,
    {
      count: number;
      total: number;
      currency: string;
      mixedCurrency: boolean;
      lastAt: string;
    }
  >();

  for (const order of orders) {
    const key = resolveOrderPhoneKey(order);
    if (!isStoredPhoneKey(key)) continue;

    const prev = byPhone.get(key);
    if (!prev) {
      byPhone.set(key, {
        count: 1,
        total: order.total,
        currency: order.currency || "₸",
        mixedCurrency: false,
        lastAt: order.created_at,
      });
      continue;
    }

    const prevCode = normalizeCurrencyCode(prev.currency);
    const nextCode = normalizeCurrencyCode(order.currency);
    const sameCurrency = !prev.mixedCurrency && prevCode === nextCode;

    const nextTotal = sameCurrency
      ? prev.total + order.total
      : convertCurrency(prev.total, prevCode, "KZT") +
        convertCurrency(order.total, nextCode, "KZT");

    byPhone.set(key, {
      count: prev.count + 1,
      total: Math.round(nextTotal),
      currency: sameCurrency ? prev.currency : "₸",
      mixedCurrency: !sameCurrency,
      lastAt:
        new Date(order.created_at).getTime() > new Date(prev.lastAt).getTime()
          ? order.created_at
          : prev.lastAt,
    });
  }

  return clients
    .map((client) => {
      const stats = byPhone.get(client.phoneKey);
      return {
        ...client,
        ordersCount: stats?.count || 0,
        totalSpent: stats?.total || 0,
        currency: stats?.currency || "₸",
        lastOrderAt: stats?.lastAt || null,
      };
    })
    .sort((a, b) => {
      const aTime = a.lastOrderAt || a.updatedAt;
      const bTime = b.lastOrderAt || b.updatedAt;
      return new Date(bTime).getTime() - new Date(aTime).getTime();
    });
}

export async function getClients(includeDeleted = false): Promise<Client[]> {
  const db = getDb();
  const rows = (
    includeDeleted
      ? db.prepare("SELECT * FROM clients ORDER BY updated_at DESC").all()
      : db
          .prepare(
            "SELECT * FROM clients WHERE deleted_at IS NULL ORDER BY updated_at DESC"
          )
          .all()
  ) as ClientRow[];
  return rows.map(rowToClient);
}

/**
 * Transactional client upsert so `orders` and `leads` can persist a client
 * inside the exact same `BEGIN IMMEDIATE` database transaction.
 */
export function upsertClientInTx(
  db: Database.Database,
  input: {
    name: string;
    phone: string;
    at?: string;
    /** When true (live orders/leads), always restore soft-deleted client even within the same millisecond */
    live?: boolean;
  }
): Client {
  const name = input.name.trim();
  const phone = input.phone.trim();
  const phoneKey = normalizePhoneKey(phone);
  if (!name || !isValidKzPhone(phoneKey)) {
    throw new Error("invalid_client");
  }

  const live = input.live !== false;
  let at = input.at || new Date().toISOString();
  let atMs = new Date(at).getTime();
  if (!Number.isFinite(atMs)) {
    at = new Date().toISOString();
    atMs = Date.now();
  }

  const existingRow = db
    .prepare("SELECT * FROM clients WHERE phone_key = ?")
    .get(phoneKey) as ClientRow | undefined;

  if (!existingRow) {
    const created: Client = {
      id: `c${phoneKey}`,
      name,
      phone,
      phoneKey,
      createdAt: at,
      updatedAt: at,
      deletedAt: null,
    };
    db.prepare(
      `INSERT INTO clients (
        id, name, phone, phone_key, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, NULL)`
    ).run(
      created.id,
      created.name,
      created.phone,
      created.phoneKey,
      created.createdAt,
      created.updatedAt
    );
    return created;
  }

  const current = rowToClient(existingRow);
  const deletedMs = current.deletedAt
    ? new Date(current.deletedAt).getTime()
    : null;

  // Respect soft-delete ONLY for historical backfills older than deletion
  if (!live && deletedMs !== null && atMs <= deletedMs) {
    return current;
  }

  // If live order/lead arrives in the same ms as a prior soft-delete (+1ms monotonic bump),
  // advance timestamp monotonically above deletedAt so the client reactivates cleanly.
  if (live && deletedMs !== null && atMs <= deletedMs) {
    at = nextMonotonicIso(current.deletedAt);
    atMs = new Date(at).getTime();
  }

  const currentUpdatedMs = new Date(current.updatedAt).getTime();
  const isNewer = live ? true : atMs >= currentUpdatedMs;
  const nextUpdatedAt = isNewer
    ? atMs <= currentUpdatedMs
      ? nextMonotonicIso(current.updatedAt)
      : at
    : current.updatedAt;

  const updated: Client = {
    ...current,
    name: isNewer ? name : current.name,
    phone: isNewer ? phone : current.phone,
    updatedAt: nextUpdatedAt,
    deletedAt: null,
  };

  db.prepare(
    `UPDATE clients
     SET name = ?, phone = ?, updated_at = ?, deleted_at = NULL
     WHERE phone_key = ?`
  ).run(updated.name, updated.phone, updated.updatedAt, phoneKey);

  return updated;
}

export async function upsertClient(input: {
  name: string;
  phone: string;
  at?: string;
}): Promise<Client> {
  return withImmediateTransaction((db) => upsertClientInTx(db, input));
}

export async function syncClientsFromOrders() {
  withImmediateTransaction((db) => {
    const existingRows = db
      .prepare("SELECT * FROM clients")
      .all() as ClientRow[];
    const orderRows = db
      .prepare(
        "SELECT id, customer_name, customer_phone, customer_phone_key, total, currency, created_at FROM orders"
      )
      .all() as OrderStatsRow[];

    const merged = mergeOrdersIntoClientMap(
      existingRows.map(rowToClient),
      orderRows
    );

    const upsertStmt = db.prepare(`
      INSERT INTO clients (
        id, name, phone, phone_key, created_at, updated_at, deleted_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(phone_key) DO UPDATE SET
        name = excluded.name,
        phone = excluded.phone,
        updated_at = excluded.updated_at,
        deleted_at = excluded.deleted_at
    `);

    for (const c of merged.values()) {
      upsertStmt.run(
        c.id,
        c.name,
        c.phone,
        c.phoneKey,
        c.createdAt,
        c.updatedAt,
        c.deletedAt ?? null
      );
    }
  });
}

/**
 * Purely read-only aggregation inside a consistent SQLite snapshot:
 * merges stored clients and orders in memory without mutating the database on GET.
 */
export async function getClientsWithStats(): Promise<ClientWithStats[]> {
  const db = getDb();
  const readSnapshot = db.transaction(() => {
    const clientRows = db
      .prepare("SELECT * FROM clients")
      .all() as ClientRow[];
    const orderRows = db
      .prepare(
        "SELECT id, customer_name, customer_phone, customer_phone_key, total, currency, created_at FROM orders"
      )
      .all() as OrderStatsRow[];
    return { clientRows, orderRows };
  });

  const { clientRows, orderRows } = readSnapshot();
  const merged = [
    ...mergeOrdersIntoClientMap(clientRows.map(rowToClient), orderRows).values(),
  ];
  const visible = merged.filter((client) => !client.deletedAt);
  return buildStats(visible, orderRows);
}

export async function deleteClient(id: string): Promise<boolean> {
  return withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT * FROM clients WHERE id = ?")
      .get(id) as ClientRow | undefined;
    if (!row) return false;
    if (row.deleted_at) return true;

    const deletedIso = nextMonotonicIso(row.updated_at);
    const info = db
      .prepare("UPDATE clients SET deleted_at = ?, updated_at = ? WHERE id = ?")
      .run(deletedIso, deletedIso, id);
    return info.changes > 0;
  });
}
