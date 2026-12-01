#!/usr/bin/env node
/**
 * Core SQLite database lifecycle CLI (single source of truth via `scripts/lib/core-schema.mjs`).
 *
 * Usage:
 *   node scripts/migrate-sqlite.mjs --status              # STRICT READ-ONLY inspection (never mutates DB or directory)
 *   node scripts/migrate-sqlite.mjs                       # Apply core + auth + outbox schema migrations (NO implicit JSON import)
 *   node scripts/migrate-sqlite.mjs --import-legacy-json  # Explicit controlled import of legacy data/*.json (creates backup first)
 *   node scripts/migrate-sqlite.mjs --import-legacy-json --force
 *                                                         # Explicit forced merge even if legacy_json_v1 or data already exists
 *
 * Options:
 *   --db <path>          SQLite path (default: $DATABASE_PATH or data/turan.db)
 *   --json-dir <dir>     Directory with legacy *.json files (default: dirname(dbPath))
 *   --backup-dir <dir>   Backup directory (default: <db dir>/backups)
 */
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  CORE_SCHEMA_SQL,
  importLegacyJsonInTx,
  inspectLegacyJsonFiles,
} from "./lib/core-schema.mjs";
import {
  INTEGRATIONS_OUTBOX_MIGRATION_ID,
  INTEGRATIONS_OUTBOX_TABLES,
  applyIntegrationsOutboxV1InTx,
} from "./lib/integrations-schema.mjs";
import {
  countRows,
  createVerifiedPreMigrationBackup,
  openDatabaseReadOnlySafe,
  parseCliArgs,
  tableExists,
} from "./lib/migration-utils.mjs";
import {
  AUTH_SESSIONS_MIGRATION_ID,
  AUTH_SESSIONS_SCHEMA_SQL,
  AUTH_SESSIONS_TABLES,
} from "./lib/security-schema.mjs";

const cli = parseCliArgs();
const ROOT = process.cwd();
const dbPath = path.resolve(
  cli.option("--db") ||
    process.env.DATABASE_PATH?.trim() ||
    path.join(ROOT, "data", "turan.db")
);
const jsonDir = path.resolve(cli.option("--json-dir") || path.dirname(dbPath));
const backupDir = path.resolve(
  cli.option("--backup-dir") ||
    process.env.BACKUP_DIR?.trim() ||
    path.join(path.dirname(dbPath), "backups")
);
const statusOnly = cli.flag("--status") || cli.flag("--dry-run");
const importLegacyJson = cli.flag("--import-legacy-json");
const force = cli.flag("--force");

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exit(1);
}

function getSummary(conn) {
  const counts = {
    products: countRows(conn, "products"),
    clients: countRows(conn, "clients"),
    orders: countRows(conn, "orders"),
    orderItems: countRows(conn, "order_items"),
    leads: countRows(conn, "leads"),
    rateLimits: countRows(conn, "rate_limits"),
    adminSessions: countRows(conn, "admin_sessions"),
    integrationOutbox: countRows(conn, "integration_outbox"),
    invoices: countRows(conn, "invoices"),
    invoicePaymentAdjustments: countRows(conn, "invoice_payment_adjustments"),
  };
  const migrations = tableExists(conn, "schema_migrations")
    ? conn.prepare("SELECT id, applied_at FROM schema_migrations ORDER BY id").all()
    : [];
  const legacyJsonFiles = inspectLegacyJsonFiles(jsonDir);
  return { dbPath, counts, migrations, legacyJsonFiles };
}

async function main() {
  if (statusOnly) {
    if (!fs.existsSync(dbPath)) {
      console.log(
        JSON.stringify(
          {
            dbPath,
            exists: false,
            readOnly: true,
            counts: {},
            migrations: [],
            legacyJsonFiles: inspectLegacyJsonFiles(jsonDir),
          },
          null,
          2
        )
      );
      return;
    }

    const handle = openDatabaseReadOnlySafe(dbPath);
    try {
      console.log(
        JSON.stringify({ readOnly: true, ...getSummary(handle.db) }, null, 2)
      );
    } finally {
      handle.close();
    }
    return;
  }

  if (
    process.env.NODE_ENV === "production" &&
    importLegacyJson &&
    process.env.LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION !== "yes"
  ) {
    fail(
      "NODE_ENV=production: legacy JSON import is disabled by default. Set LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION=yes to run the explicit import procedure."
    );
  }

  if (
    process.env.NODE_ENV === "production" &&
    !importLegacyJson &&
    process.env.SQLITE_MIGRATION_CONFIRM_PRODUCTION !== "yes"
  ) {
    fail(
      "NODE_ENV=production: schema migration blocked. Set SQLITE_MIGRATION_CONFIRM_PRODUCTION=yes after owner confirmation."
    );
  }

  const existedBefore = fs.existsSync(dbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma("busy_timeout = 8000");
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("foreign_keys = ON");

  try {
    let backupPath = null;
    if (existedBefore) {
      backupPath = await createVerifiedPreMigrationBackup(
        db,
        backupDir,
        importLegacyJson ? "pre-legacy-import" : "pre-sqlite-migrate"
      );
    }

    const runSchemaAndBootstrap = db.transaction(() => {
      db.exec(CORE_SCHEMA_SQL);

      const now = new Date().toISOString();
      db.exec(AUTH_SESSIONS_SCHEMA_SQL);
      db.prepare(
        "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
      ).run(
        AUTH_SESSIONS_MIGRATION_ID,
        now,
        JSON.stringify({
          tables: AUTH_SESSIONS_TABLES,
          ...(backupPath ? { backup: path.basename(backupPath) } : {}),
        })
      );

      applyIntegrationsOutboxV1InTx(db);
      db.prepare(
        "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
      ).run(
        INTEGRATIONS_OUTBOX_MIGRATION_ID,
        now,
        JSON.stringify({
          tables: INTEGRATIONS_OUTBOX_TABLES,
          ...(backupPath ? { backup: path.basename(backupPath) } : {}),
        })
      );

      if (!importLegacyJson) {
        return {
          legacyImport: {
            requested: false,
            skipped: true,
            skipReason: "not_requested",
          },
        };
      }

      const legacyReport = importLegacyJsonInTx(db, jsonDir, { force });
      return {
        legacyImport: {
          requested: true,
          ...legacyReport,
        },
      };
    });

    const result = runSchemaAndBootstrap.immediate();
    db.pragma("wal_checkpoint(TRUNCATE)");
    console.log(
      JSON.stringify(
        {
          ...(backupPath ? { backupPath } : {}),
          ...result,
          ...getSummary(db),
        },
        null,
        2
      )
    );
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
