#!/usr/bin/env node
/**
 * Isolated Backup Restore Verification Script.
 *
 * Restores the latest (or specified) SQLite backup + PDF mirror into a temporary directory
 * in `/tmp`, validates:
 *   1. SQLite `PRAGMA integrity_check` === 'ok'
 *   2. SQLite `PRAGMA foreign_key_check` === []
 *   3. Row counts of all core & migrated tables
 *   4. SHA-256 checksum of every `pdf_status = 'ready'` issued invoice PDF in the restored mirror
 *
 * Writes the verification result atomically to `<backupDir>/restore-verify-status.json`
 * (displayed in the Admin Panel «Состояние системы» tab) and NEVER modifies the live database.
 *
 * Usage:
 *   npm run db:backup:verify
 *   node scripts/verify-backup-restore.mjs [--backup-dir <dir>] [--backup <file>]
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

const args = process.argv.slice(2);
function option(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

const defaultDbPath = process.env.DATABASE_PATH?.trim()
  ? path.resolve(process.env.DATABASE_PATH.trim())
  : path.join(process.cwd(), "data", "turan.db");
const backupDir = path.resolve(
  option("--backup-dir") ||
    process.env.BACKUP_DIR?.trim() ||
    path.join(path.dirname(defaultDbPath), "backups")
);
const explicitBackup = option("--backup") ? path.resolve(option("--backup")) : null;
const statusFilePath = path.join(backupDir, "restore-verify-status.json");

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function writeAtomicJson(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

function copyDirRecursive(src, dest) {
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, entry.name);
    const to = path.join(dest, entry.name);
    if (entry.isDirectory()) {
      copyDirRecursive(from, to);
    } else if (entry.isFile()) {
      fs.copyFileSync(from, to);
    }
  }
}

function findLatestBackupFile() {
  if (explicitBackup) return explicitBackup;
  if (!fs.existsSync(backupDir)) return null;
  const files = fs
    .readdirSync(backupDir)
    .filter((f) => /^turan-.*\.db$/.test(f))
    .sort()
    .reverse();
  return files[0] ? path.join(backupDir, files[0]) : null;
}

const backupFile = findLatestBackupFile();
if (!backupFile || !fs.existsSync(backupFile)) {
  const result = {
    ok: false,
    timestamp: new Date().toISOString(),
    backupFile: backupFile ? path.basename(backupFile) : "",
    integrityCheck: "missing_backup",
    foreignKeyViolations: 0,
    tableCounts: {},
    pdfVerified: 0,
    pdfMissing: 0,
    pdfHashMismatches: 0,
    error: "No backup file found to verify.",
  };
  try {
    writeAtomicJson(statusFilePath, result);
  } catch {}
  console.error(JSON.stringify(result));
  process.exit(1);
}

const scratchDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-restore-verify-"));

try {
  const restoredDbPath = path.join(scratchDir, "restored.db");
  fs.copyFileSync(backupFile, restoredDbPath);

  const mirrorSrc = path.join(backupDir, "invoice-docs");
  const restoredDocsDir = path.join(scratchDir, "invoice-docs");
  if (fs.existsSync(mirrorSrc)) {
    copyDirRecursive(mirrorSrc, restoredDocsDir);
  }

  const db = new Database(restoredDbPath, { readonly: true, fileMustExist: true });
  let integrityCheck = "error";
  let foreignKeyViolations = 0;
  const tableCounts = {};
  let pdfVerified = 0;
  let pdfMissing = 0;
  let pdfHashMismatches = 0;

  try {
    integrityCheck = db.pragma("integrity_check")[0]?.integrity_check ?? "error";
    foreignKeyViolations = db.pragma("foreign_key_check").length;

    const trackedTables = [
      "products",
      "clients",
      "orders",
      "order_items",
      "leads",
      "integration_outbox",
      "invoices",
      "invoice_items",
      "invoice_payments",
      "invoice_payment_adjustments",
    ];
    for (const table of trackedTables) {
      const exists = db
        .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
        .get(table);
      if (exists) {
        tableCounts[table] = db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
      }
    }

    if (tableCounts.invoices !== undefined) {
      const readyInvoices = db
        .prepare(
          "SELECT id, pdf_path, pdf_sha256 FROM invoices WHERE status != 'draft' AND pdf_status = 'ready'"
        )
        .all();
      for (const inv of readyInvoices) {
        if (!inv.pdf_path || !inv.pdf_sha256) {
          pdfMissing += 1;
          continue;
        }
        const pdfPath = path.join(restoredDocsDir, inv.pdf_path);
        if (!fs.existsSync(pdfPath)) {
          pdfMissing += 1;
          continue;
        }
        if (sha256File(pdfPath) !== inv.pdf_sha256) {
          pdfHashMismatches += 1;
          continue;
        }
        pdfVerified += 1;
      }
    }
  } finally {
    db.close();
  }

  const ok =
    integrityCheck === "ok" &&
    foreignKeyViolations === 0 &&
    pdfMissing === 0 &&
    pdfHashMismatches === 0;

  const result = {
    ok,
    timestamp: new Date().toISOString(),
    backupFile: path.basename(backupFile),
    integrityCheck,
    foreignKeyViolations,
    tableCounts,
    pdfVerified,
    pdfMissing,
    pdfHashMismatches,
    ...(ok
      ? {}
      : {
          error: `Restore check failed: integrity=${integrityCheck}, fk=${foreignKeyViolations}, pdfMissing=${pdfMissing}, pdfHashMismatches=${pdfHashMismatches}`,
        }),
  };

  writeAtomicJson(statusFilePath, result);
  console.log(JSON.stringify(result));
  if (!ok) process.exit(2);
} catch (error) {
  const result = {
    ok: false,
    timestamp: new Date().toISOString(),
    backupFile: path.basename(backupFile),
    integrityCheck: "error",
    foreignKeyViolations: 0,
    tableCounts: {},
    pdfVerified: 0,
    pdfMissing: 0,
    pdfHashMismatches: 0,
    error: error instanceof Error ? error.message : String(error),
  };
  try {
    writeAtomicJson(statusFilePath, result);
  } catch {}
  console.error(JSON.stringify(result));
  process.exit(1);
} finally {
  fs.rmSync(scratchDir, { recursive: true, force: true });
}
