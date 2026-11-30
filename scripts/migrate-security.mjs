#!/usr/bin/env node
/**
 * Versioned security & financial integrity migrations:
 *   1. auth_sessions_v1  (admin_sessions + admin_auth_state)
 *   2. invoices_v2       (payment idempotency + strict status/payment DB triggers; applied when invoices exist)
 *
 * Usage:
 *   node scripts/migrate-security.mjs                 # DRY RUN (read-only)
 *   node scripts/migrate-security.mjs --status        # DRY RUN (read-only)
 *   node scripts/migrate-security.mjs --apply         # backup -> migrate -> verify
 *   node scripts/migrate-security.mjs --rollback --apply
 *                                                     # backup -> rollback security migrations
 *
 * Options:
 *   --db <path>          SQLite path (default: $DATABASE_PATH or data/turan.db)
 *   --backup-dir <dir>   backup directory (default: <db dir>/backups)
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { INVOICE_TABLES } from "./lib/invoices-schema.mjs";
import {
  AUTH_SESSIONS_MIGRATION_ID,
  AUTH_SESSIONS_ROLLBACK_SQL,
  AUTH_SESSIONS_SCHEMA_SQL,
  AUTH_SESSIONS_TABLES,
  INVOICES_V1_IMMUTABLE_TRIGGER_SQL,
  INVOICES_V2_MIGRATION_ID,
  applyInvoicesV2InTx,
  hasColumn,
} from "./lib/security-schema.mjs";

const args = process.argv.slice(2);
function flag(name) {
  return args.includes(name);
}
function option(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

const dbPath = path.resolve(
  option("--db") ||
    process.env.DATABASE_PATH?.trim() ||
    path.join(process.cwd(), "data", "turan.db")
);
const apply = flag("--apply");
const rollback = flag("--rollback");
const backupDir = path.resolve(
  option("--backup-dir") ||
    process.env.BACKUP_DIR?.trim() ||
    path.join(path.dirname(dbPath), "backups")
);

const CORE_PROTECTED_TABLES = [
  "products",
  "clients",
  "orders",
  "order_items",
  "leads",
  "rate_limits",
];

function log(message) {
  console.log(message);
}
function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function tableExists(db, name) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name)
  );
}

function hasMigration(db, id) {
  if (!tableExists(db, "schema_migrations")) return false;
  return Boolean(
    db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(id)
  );
}

function countRows(db, table) {
  if (!tableExists(db, table)) return null;
  return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
}

function snapshotCounts(db, tables) {
  const out = {};
  for (const t of tables) out[t] = countRows(db, t);
  return out;
}

function describeState(db) {
  const authTablesPresent = AUTH_SESSIONS_TABLES.every((t) => tableExists(db, t));
  const authApplied =
    hasMigration(db, AUTH_SESSIONS_MIGRATION_ID) && authTablesPresent;

  const invoicesPresent =
    tableExists(db, "invoices") && tableExists(db, "invoice_payments");
  const invoicesV2Applied =
    invoicesPresent &&
    hasMigration(db, INVOICES_V2_MIGRATION_ID) &&
    hasColumn(db, "invoice_payments", "idempotency_key");

  return {
    authTablesPresent,
    authApplied,
    invoicesPresent,
    invoicesV2Applied,
  };
}

async function makeBackup(db) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(
    backupDir,
    `pre-security-${rollback ? "rollback-" : ""}${stamp}.db`
  );
  const tmp = `${target}.tmp`;
  await db.backup(tmp);
  const check = new Database(tmp);
  try {
    check.pragma("journal_mode = DELETE");
    const rows = check.pragma("integrity_check");
    const ok = rows.length === 1 && rows[0].integrity_check === "ok";
    if (!ok) throw new Error("Backup integrity_check failed");
  } finally {
    check.close();
  }
  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.unlinkSync(`${tmp}${suffix}`);
    } catch {
      // ignore
    }
  }
  fs.renameSync(tmp, target);
  return target;
}

function assertNotProductionWithoutConfirmation() {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.SECURITY_MIGRATION_CONFIRM_PRODUCTION !== "yes"
  ) {
    fail(
      "NODE_ENV=production: migration blocked. Set SECURITY_MIGRATION_CONFIRM_PRODUCTION=yes after owner confirmation."
    );
  }
}

async function main() {
  if (!fs.existsSync(dbPath)) fail(`Database file not found: ${dbPath}`);

  log(`Database: ${dbPath}`);
  log(`Mode: ${apply ? (rollback ? "ROLLBACK (apply)" : "APPLY") : "DRY RUN (no changes)"}`);

  if (!apply) {
    const db = new Database(dbPath, { readonly: true, fileMustExist: true });
    try {
      const state = describeState(db);
      log(`Migration ${AUTH_SESSIONS_MIGRATION_ID} applied: ${state.authApplied ? "yes" : "no"}`);
      log(
        `Migration ${INVOICES_V2_MIGRATION_ID} applied: ${
          !state.invoicesPresent ? "n/a (invoice tables absent)" : state.invoicesV2Applied ? "yes" : "no"
        }`
      );
      if (rollback) {
        log("\nWould rollback: auth_sessions_v1" + (state.invoicesV2Applied ? ", invoices_v2" : ""));
      } else {
        const pending = [];
        if (!state.authApplied) pending.push(AUTH_SESSIONS_MIGRATION_ID);
        if (state.invoicesPresent && !state.invoicesV2Applied) {
          pending.push(INVOICES_V2_MIGRATION_ID);
        }
        log(
          pending.length
            ? `\nPending migrations: ${pending.join(", ")}`
            : "\nNothing to do: all security migrations already applied."
        );
      }
      log("\nDry run only. Re-run with --apply to execute.");
    } finally {
      db.close();
    }
    return;
  }

  assertNotProductionWithoutConfirmation();

  const db = new Database(dbPath, { fileMustExist: true });
  db.pragma("busy_timeout = 8000");
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");

  try {
    const state = describeState(db);
    const needsAuth = !rollback && !state.authApplied;
    const needsInvV2 = !rollback && state.invoicesPresent && !state.invoicesV2Applied;

    if (!rollback && !needsAuth && !needsInvV2) {
      log("All applicable security migrations are already applied.");
      return;
    }

    if (rollback && !state.authApplied && !state.invoicesV2Applied && !state.authTablesPresent) {
      log("Nothing to roll back.");
      return;
    }

    const protectedTables = state.invoicesPresent
      ? [...CORE_PROTECTED_TABLES, ...INVOICE_TABLES]
      : CORE_PROTECTED_TABLES;
    const before = snapshotCounts(db, protectedTables);

    const backupPath = await makeBackup(db);
    log(`Backup created and verified: ${backupPath}`);

    const run = db.transaction(() => {
      if (rollback) {
        if (state.invoicesPresent) {
          db.exec("DROP INDEX IF EXISTS idx_invoice_payments_idempotency;");
          db.exec(INVOICES_V1_IMMUTABLE_TRIGGER_SQL);
          db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(
            INVOICES_V2_MIGRATION_ID
          );
        }
        db.exec(AUTH_SESSIONS_ROLLBACK_SQL);
        if (tableExists(db, "schema_migrations")) {
          db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(
            AUTH_SESSIONS_MIGRATION_ID
          );
        }
      } else {
        db.exec(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            id TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL,
            details_json TEXT
          );
        `);
        const now = new Date().toISOString();

        if (needsAuth) {
          db.exec(AUTH_SESSIONS_SCHEMA_SQL);
          db.prepare(
            `INSERT INTO schema_migrations (id, applied_at, details_json)
             VALUES (?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET applied_at = excluded.applied_at, details_json = excluded.details_json`
          ).run(
            AUTH_SESSIONS_MIGRATION_ID,
            now,
            JSON.stringify({ tables: AUTH_SESSIONS_TABLES, backup: path.basename(backupPath) })
          );
        }

        if (needsInvV2) {
          applyInvoicesV2InTx(db);
          db.prepare(
            `INSERT INTO schema_migrations (id, applied_at, details_json)
             VALUES (?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET applied_at = excluded.applied_at, details_json = excluded.details_json`
          ).run(
            INVOICES_V2_MIGRATION_ID,
            now,
            JSON.stringify({ backup: path.basename(backupPath) })
          );
        }
      }

      const after = snapshotCounts(db, protectedTables);
      for (const table of protectedTables) {
        if (before[table] !== after[table]) {
          throw new Error(
            `Row count of "${table}" changed (${before[table]} -> ${after[table]}); rolling back`
          );
        }
      }
      const fk = db.pragma("foreign_key_check");
      if (fk.length > 0) {
        throw new Error("foreign_key_check reported violations; rolling back");
      }
    });
    run.immediate();

    const integrity = db.pragma("integrity_check");
    if (!(integrity.length === 1 && integrity[0].integrity_check === "ok")) {
      fail(`integrity_check failed after migration. Restore from backup: ${backupPath}`);
    }

    log(rollback ? "Security rollback complete." : "Security migration complete.");
    log("integrity_check: ok");
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error(
    "Migration failed:",
    error instanceof Error ? error.message : String(error)
  );
  process.exit(1);
});
