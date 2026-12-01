#!/usr/bin/env node
/**
 * Versioned migration runner for Reliable Integrations & Transactional Outbox (`integrations_outbox_v1`).
 *
 * Usage:
 *   node scripts/migrate-integrations.mjs                 # DRY RUN (read-only)
 *   node scripts/migrate-integrations.mjs --status        # DRY RUN (read-only)
 *   node scripts/migrate-integrations.mjs --apply         # backup -> migrate -> verify
 *   node scripts/migrate-integrations.mjs --rollback --apply
 *                                                         # backup -> rollback migration
 *
 * Options:
 *   --db <path>          SQLite path (default: $DATABASE_PATH or data/turan.db)
 *   --backup-dir <dir>   backup directory (default: <db dir>/backups)
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  INTEGRATIONS_OUTBOX_MIGRATION_ID,
  INTEGRATIONS_OUTBOX_TABLES,
  applyIntegrationsOutboxV1InTx,
  rollbackIntegrationsOutboxV1InTx,
} from "./lib/integrations-schema.mjs";
import {
  createVerifiedPreMigrationBackup,
  hasColumn,
  hasMigration,
  openDatabaseReadOnlySafe,
  parseCliArgs,
  snapshotCounts,
  tableExists,
} from "./lib/migration-utils.mjs";

const cli = parseCliArgs();

const dbPath = path.resolve(
  cli.option("--db") ||
    process.env.DATABASE_PATH?.trim() ||
    path.join(process.cwd(), "data", "turan.db")
);
const apply = cli.flag("--apply");
const rollback = cli.flag("--rollback");
const backupDir = path.resolve(
  cli.option("--backup-dir") ||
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
  "invoices",
  "invoice_items",
  "invoice_payments",
  "invoice_events",
  "company_settings",
  "admin_sessions",
];

function log(message) {
  console.log(message);
}
function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function describeState(db) {
  const outboxTablesPresent = INTEGRATIONS_OUTBOX_TABLES.every((t) =>
    tableExists(db, t)
  );
  const leadsReady =
    !tableExists(db, "leads") || hasColumn(db, "leads", "external_id");
  const applied =
    hasMigration(db, INTEGRATIONS_OUTBOX_MIGRATION_ID) &&
    outboxTablesPresent &&
    leadsReady;
  return {
    outboxTablesPresent,
    leadsReady,
    applied,
  };
}

async function makeBackup(db) {
  return createVerifiedPreMigrationBackup(
    db,
    backupDir,
    `pre-integrations${rollback ? "-rollback" : ""}`
  );
}

function assertNotProductionWithoutConfirmation() {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.INTEGRATIONS_MIGRATION_CONFIRM_PRODUCTION !== "yes"
  ) {
    fail(
      "NODE_ENV=production: migration blocked. Set INTEGRATIONS_MIGRATION_CONFIRM_PRODUCTION=yes after owner confirmation."
    );
  }
}

async function main() {
  if (!fs.existsSync(dbPath)) fail(`Database file not found: ${dbPath}`);

  log(`Database: ${dbPath}`);
  log(
    `Mode: ${
      apply ? (rollback ? "ROLLBACK (apply)" : "APPLY") : "DRY RUN (no changes)"
    }`
  );

  if (!apply) {
    const handle = openDatabaseReadOnlySafe(dbPath);
    const db = handle.db;
    try {
      const state = describeState(db);
      log(
        `Migration ${INTEGRATIONS_OUTBOX_MIGRATION_ID} applied: ${
          state.applied ? "yes" : "no"
        }`
      );
      if (rollback) {
        log(
          state.applied || state.outboxTablesPresent
            ? `\nWould rollback: ${INTEGRATIONS_OUTBOX_MIGRATION_ID}`
            : "\nNothing to roll back."
        );
      } else {
        log(
          state.applied
            ? "\nNothing to do: integrations outbox migration already applied."
            : `\nPending migrations: ${INTEGRATIONS_OUTBOX_MIGRATION_ID}`
        );
      }
      log("\nDry run only. Re-run with --apply to execute.");
    } finally {
      handle.close();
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
    if (!rollback && state.applied) {
      log("All integrations migrations are already applied.");
      return;
    }
    if (rollback && !state.applied && !state.outboxTablesPresent) {
      log("Nothing to roll back.");
      return;
    }

    const existingProtected = CORE_PROTECTED_TABLES.filter((t) =>
      tableExists(db, t)
    );
    const before = snapshotCounts(db, existingProtected);

    const backupPath = await makeBackup(db);
    log(`Backup created and verified: ${backupPath}`);

    const run = db.transaction(() => {
      if (rollback) {
        rollbackIntegrationsOutboxV1InTx(db);
        if (tableExists(db, "schema_migrations")) {
          db.prepare("DELETE FROM schema_migrations WHERE id = ?").run(
            INTEGRATIONS_OUTBOX_MIGRATION_ID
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
        applyIntegrationsOutboxV1InTx(db);
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO schema_migrations (id, applied_at, details_json)
           VALUES (?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET applied_at = excluded.applied_at, details_json = excluded.details_json`
        ).run(
          INTEGRATIONS_OUTBOX_MIGRATION_ID,
          now,
          JSON.stringify({
            tables: INTEGRATIONS_OUTBOX_TABLES,
            backup: path.basename(backupPath),
          })
        );
      }

      const after = snapshotCounts(db, existingProtected);
      for (const table of existingProtected) {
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
      fail(
        `integrity_check failed after migration. Restore from backup: ${backupPath}`
      );
    }

    log(
      rollback
        ? "Integrations rollback complete."
        : "Integrations migration complete."
    );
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
