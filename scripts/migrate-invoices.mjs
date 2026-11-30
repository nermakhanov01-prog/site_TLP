#!/usr/bin/env node
/**
 * Invoice module migration (ids: invoices_v1 + invoices_v2).
 *
 *   node scripts/migrate-invoices.mjs                 # DRY RUN (default): read-only report
 *   node scripts/migrate-invoices.mjs --status        # same as dry run, short
 *   node scripts/migrate-invoices.mjs --apply         # backup -> migrate (fresh or v1->v2) -> verify
 *   node scripts/migrate-invoices.mjs --rollback --apply
 *                                                     # backup -> drop ONLY invoice tables
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  INVOICES_MIGRATION_ID,
  INVOICES_ROLLBACK_SQL,
  INVOICES_SCHEMA_SQL,
  INVOICES_SEED_SQL,
  INVOICES_V2_MIGRATION_ID,
  INVOICE_TABLES,
} from "./lib/invoices-schema.mjs";
import { applyInvoicesV2InTx, hasColumn } from "./lib/security-schema.mjs";

const args = process.argv.slice(2);

function flag(name) {
  return args.includes(name);
}
function option(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

const dbPath = path.resolve(
  option("--db") || process.env.DATABASE_PATH?.trim() || path.join(process.cwd(), "data", "turan.db")
);
const apply = flag("--apply");
const rollback = flag("--rollback");
const forceDataLoss = flag("--force-data-loss");
const backupDir = path.resolve(
  option("--backup-dir") || process.env.BACKUP_DIR?.trim() || path.join(path.dirname(dbPath), "backups")
);

const PROTECTED_TABLES = ["products", "clients", "orders", "order_items", "leads", "rate_limits"];

function log(message) {
  console.log(message);
}
function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function tableExists(db, name) {
  return Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)
  );
}

function countRows(db, table) {
  if (!tableExists(db, table)) return null;
  return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
}

function snapshotCounts(db, tables = PROTECTED_TABLES) {
  const result = {};
  for (const table of tables) result[table] = countRows(db, table);
  return result;
}

function hasMigration(db, id) {
  if (!tableExists(db, "schema_migrations")) return false;
  return Boolean(db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(id));
}

function describeState(db) {
  const existing = INVOICE_TABLES.filter((t) => tableExists(db, t));
  const v1 = hasMigration(db, INVOICES_MIGRATION_ID);
  const v2 =
    hasMigration(db, INVOICES_V2_MIGRATION_ID) &&
    tableExists(db, "invoice_payments") &&
    hasColumn(db, "invoice_payments", "idempotency_key");
  return { existing, v1, v2 };
}

async function makeBackup(db) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(backupDir, `pre-invoices-${rollback ? "rollback-" : ""}${stamp}.db`);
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
      // not present
    }
  }
  fs.renameSync(tmp, target);
  return target;
}

function assertNotProductionWithoutConfirmation() {
  if (process.env.NODE_ENV === "production" && process.env.INVOICE_MIGRATION_CONFIRM_PRODUCTION !== "yes") {
    fail(
      "NODE_ENV=production: the migration is blocked. Set INVOICE_MIGRATION_CONFIRM_PRODUCTION=yes " +
        "only after the owner's explicit permission."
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
      log(`Migration ${INVOICES_MIGRATION_ID} applied: ${state.v1 ? "yes" : "no"}`);
      log(`Migration ${INVOICES_V2_MIGRATION_ID} applied: ${state.v2 ? "yes" : "no"}`);
      log(`Invoice tables present: ${state.existing.length ? state.existing.join(", ") : "none"}`);
      log("Row counts of protected tables:");
      for (const [t, c] of Object.entries(snapshotCounts(db))) {
        log(`  ${t}: ${c === null ? "(table missing)" : c}`);
      }
      if (rollback) {
        log("\nWould drop (rollback): " + INVOICE_TABLES.join(", "));
      } else if (!state.v1) {
        log("\nWould create: " + INVOICE_TABLES.join(", "));
        log("Would apply: invoices_v1 + invoices_v2 (payment idempotency + strict status triggers)");
        log("Would seed: company_settings row id=1 with EMPTY requisites (no fabricated data)");
      } else if (!state.v2) {
        log("\nWould upgrade: invoices_v1 -> invoices_v2 (payment idempotency + strict status triggers)");
      } else {
        log("\nNothing to do: migration already applied.");
      }
      log("\nDry run only. Re-run with --apply to execute (a backup is created first).");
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

    if (!rollback && state.v1 && state.v2) {
      log("Migration already applied. Nothing to do.");
      return;
    }
    if (rollback && !state.v1 && !state.v2 && state.existing.length === 0) {
      log("Invoice tables do not exist. Nothing to roll back.");
      return;
    }

    if (rollback && tableExists(db, "invoices")) {
      const issued = db
        .prepare("SELECT COUNT(*) AS c FROM invoices WHERE status != 'draft'")
        .get().c;
      if (issued > 0 && !forceDataLoss) {
        fail(
          `${issued} issued/paid/cancelled invoice(s) exist. Rollback would destroy legal documents. ` +
            "Re-run with --force-data-loss only if the owner confirms."
        );
      }
    }

    const tablesToProtect =
      !rollback && state.v1 ? [...PROTECTED_TABLES, ...INVOICE_TABLES] : PROTECTED_TABLES;
    const before = snapshotCounts(db, tablesToProtect);

    const backupPath = await makeBackup(db);
    log(`Backup created and verified: ${backupPath}`);

    const run = db.transaction(() => {
      if (rollback) {
        db.exec(INVOICES_ROLLBACK_SQL);
        db.prepare("DELETE FROM schema_migrations WHERE id IN (?, ?)").run(
          INVOICES_MIGRATION_ID,
          INVOICES_V2_MIGRATION_ID
        );
      } else {
        db.exec(`
          CREATE TABLE IF NOT EXISTS schema_migrations (
            id TEXT PRIMARY KEY,
            applied_at TEXT NOT NULL,
            details_json TEXT
          );
        `);
        const now = new Date().toISOString();
        if (!state.v1) {
          db.exec(INVOICES_SCHEMA_SQL);
          db.exec(INVOICES_SEED_SQL);
          db.prepare(
            "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
          ).run(
            INVOICES_MIGRATION_ID,
            now,
            JSON.stringify({ tables: INVOICE_TABLES, backup: path.basename(backupPath) })
          );
        }
        if (!state.v2) {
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

      const after = snapshotCounts(db, tablesToProtect);
      for (const table of tablesToProtect) {
        if (before[table] !== after[table]) {
          throw new Error(`Row count of "${table}" changed (${before[table]} -> ${after[table]}); rolling back`);
        }
      }
      const fk = db.pragma("foreign_key_check");
      if (fk.length > 0) throw new Error("foreign_key_check reported violations; rolling back");
    });
    run.immediate();

    const integrity = db.pragma("integrity_check");
    if (!(integrity.length === 1 && integrity[0].integrity_check === "ok")) {
      fail(`integrity_check failed after migration. Restore from backup: ${backupPath}`);
    }

    log(rollback ? "Rollback complete: invoice tables removed." : "Migration complete.");
    log("Row counts of protected tables are unchanged:");
    for (const [t, c] of Object.entries(snapshotCounts(db, tablesToProtect))) {
      log(`  ${t}: ${c === null ? "(table missing)" : c}`);
    }
    log("integrity_check: ok");
    log(`To restore the pre-migration state at any time: stop the app and copy ${backupPath} over ${dbPath} (also remove ${dbPath}-wal and ${dbPath}-shm).`);
  } finally {
    db.close();
  }
}

main().catch((error) => {
  console.error("Migration failed:", error instanceof Error ? error.message : String(error));
  process.exit(1);
});
