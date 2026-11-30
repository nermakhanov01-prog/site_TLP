import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import {
  importLegacyJsonInTx,
  type LegacyMigrationReport,
} from "@/lib/legacy-migration";

const globalSqlite = globalThis as unknown as {
  __turanSqliteDbs?: Map<string, Database.Database>;
  __turanSqliteInitialized?: Set<string>;
  __turanSqliteExitHooked?: boolean;
};

const dbPool =
  globalSqlite.__turanSqliteDbs ??
  (globalSqlite.__turanSqliteDbs = new Map<string, Database.Database>());

const initializedPaths =
  globalSqlite.__turanSqliteInitialized ??
  (globalSqlite.__turanSqliteInitialized = new Set<string>());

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

export function resolveDbPath(): string {
  const custom = process.env.DATABASE_PATH?.trim();
  if (custom) {
    return path.resolve(custom);
  }
  return path.join(process.cwd(), "data", "turan.db");
}

/**
 * Produces an ISO timestamp strictly greater than `prevIso`
 * so rapid updates within the same millisecond never collide on `ifUpdatedAt`.
 */
export function nextMonotonicIso(prevIso?: string | null): string {
  const now = Date.now();
  const prevMs = prevIso ? new Date(prevIso).getTime() : 0;
  const nextMs = Number.isFinite(prevMs) && prevMs >= now ? prevMs + 1 : now;
  return new Date(nextMs).toISOString();
}

function sleepSync(ms: number) {
  const buf = new SharedArrayBuffer(4);
  const view = new Int32Array(buf);
  Atomics.wait(view, 0, 0, ms);
}

function isBusyError(error: unknown): boolean {
  const code = (error as { code?: string })?.code;
  return code === "SQLITE_BUSY" || code === "SQLITE_BUSY_SNAPSHOT";
}

function initializeSchemaAndSeed(db: Database.Database, resolvedPath: string) {
  let attempt = 0;
  while (true) {
    try {
      db.pragma("busy_timeout = 8000");
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = NORMAL");
      db.pragma("foreign_keys = ON");
      db.pragma("temp_store = MEMORY");

      const bootstrap = db.transaction(() => {
        db.exec(SCHEMA_SQL);
        importLegacyJsonInTx(db, path.dirname(resolvedPath));
      });
      bootstrap.immediate();
      return;
    } catch (error) {
      attempt += 1;
      if (isBusyError(error) && attempt < 15) {
        sleepSync(25 + Math.floor(Math.random() * 50));
        continue;
      }
      throw error;
    }
  }
}

function installExitCleanup() {
  if (globalSqlite.__turanSqliteExitHooked) return;
  globalSqlite.__turanSqliteExitHooked = true;
  process.once("exit", () => {
    for (const [, db] of dbPool) {
      try {
        if (db.open) {
          db.close();
        }
      } catch {
        // Ignore shutdown errors
      }
    }
  });
}

export function getDb(customPath?: string): Database.Database {
  const resolved = path.resolve(customPath || resolveDbPath());
  let db = dbPool.get(resolved);

  if (!db || !db.open) {
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    db = new Database(resolved);
    dbPool.set(resolved, db);
    initializedPaths.delete(resolved);
    installExitCleanup();
  }

  if (!initializedPaths.has(resolved)) {
    initializeSchemaAndSeed(db, resolved);
    initializedPaths.add(resolved);
  }

  return db;
}

/**
 * Runs a write transaction with `BEGIN IMMEDIATE` so concurrent writers
 * serialize cleanly via `busy_timeout` without SQLITE_BUSY read->write upgrade deadlocks.
 */
export function withImmediateTransaction<T>(
  fn: (db: Database.Database) => T,
  customPath?: string
): T {
  const db = getDb(customPath);
  const txn = db.transaction(() => fn(db));
  let attempt = 0;
  while (true) {
    try {
      return txn.immediate();
    } catch (error) {
      attempt += 1;
      if (isBusyError(error) && attempt < 10) {
        sleepSync(20 + Math.floor(Math.random() * 40));
        continue;
      }
      throw error;
    }
  }
}

export function runLegacyJsonMigration(options?: {
  dbPath?: string;
  jsonDir?: string;
  force?: boolean;
}): LegacyMigrationReport {
  const resolved = path.resolve(options?.dbPath || resolveDbPath());
  const jsonDir = options?.jsonDir
    ? path.resolve(options.jsonDir)
    : path.dirname(resolved);
  return withImmediateTransaction(
    (db) => importLegacyJsonInTx(db, jsonDir, { force: options?.force }),
    resolved
  );
}

export function closeDb(customPath?: string) {
  if (customPath) {
    const resolved = path.resolve(customPath);
    const db = dbPool.get(resolved);
    if (db?.open) {
      db.close();
    }
    dbPool.delete(resolved);
    initializedPaths.delete(resolved);
    return;
  }

  for (const [key, db] of dbPool) {
    if (db.open) {
      db.close();
    }
    dbPool.delete(key);
    initializedPaths.delete(key);
  }
}
