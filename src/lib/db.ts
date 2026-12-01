import fs from "fs";
import path from "path";
import Database from "better-sqlite3";
import {
  importLegacyJsonInTx,
  type LegacyMigrationReport,
} from "@/lib/legacy-migration";
import { CORE_SCHEMA_SQL } from "../../scripts/lib/core-schema.mjs";
import {
  INTEGRATIONS_OUTBOX_MIGRATION_ID,
  INTEGRATIONS_OUTBOX_SCHEMA_SQL,
  INTEGRATIONS_OUTBOX_TABLES,
} from "../../scripts/lib/integrations-schema.mjs";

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

function initializeSchema(db: Database.Database) {
  let attempt = 0;
  while (true) {
    try {
      db.pragma("busy_timeout = 8000");
      db.pragma("journal_mode = WAL");
      db.pragma("synchronous = NORMAL");
      db.pragma("foreign_keys = ON");
      db.pragma("temp_store = MEMORY");

      const bootstrap = db.transaction(() => {
        const hadExistingLeads = Boolean(
          db
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'leads'"
            )
            .get()
        );
        db.exec(CORE_SCHEMA_SQL);
        // Only bootstrap outbox tables automatically on brand-new DBs;
        // existing DBs upgrade explicitly via `scripts/migrate-integrations.mjs --apply`.
        // Legacy JSON files are NEVER imported implicitly during runtime startup;
        // use the explicit controlled procedure (`npm run db:import-legacy` or `runLegacyJsonMigration`).
        if (!hadExistingLeads) {
          db.exec(INTEGRATIONS_OUTBOX_SCHEMA_SQL);
          db.prepare(
            "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
          ).run(
            INTEGRATIONS_OUTBOX_MIGRATION_ID,
            new Date().toISOString(),
            JSON.stringify({
              tables: INTEGRATIONS_OUTBOX_TABLES,
              source: "fresh_db_bootstrap",
            })
          );
        }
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
    initializeSchema(db);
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

/**
 * Explicit controlled procedure for importing legacy `data/*.json` files.
 * Blocked in `NODE_ENV=production` unless explicitly confirmed.
 */
export function runLegacyJsonMigration(options?: {
  dbPath?: string;
  jsonDir?: string;
  force?: boolean;
  confirmProduction?: boolean;
}): LegacyMigrationReport {
  if (
    process.env.NODE_ENV === "production" &&
    !options?.confirmProduction &&
    process.env.LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION !== "yes"
  ) {
    throw new Error(
      "legacy_json_import_blocked_in_production: set LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION=yes or pass confirmProduction: true"
    );
  }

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
