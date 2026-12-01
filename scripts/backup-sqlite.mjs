#!/usr/bin/env node
/**
 * Consistent online backup of SQLite + invoice PDF storage with DB <-> Files SHA-256 verification.
 * Safe to run while the application is live (uses SQLite Online Backup API + read-only handle).
 *
 * Usage:
 *   npm run db:backup
 *   node scripts/backup-sqlite.mjs [--db <path>] [--backup-dir <dir>] [--docs-dir <dir>] [--keep <n>]
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const args = process.argv.slice(2);
function option(name) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
}

const dbPath = path.resolve(
  option("--db") ||
    process.env.DATABASE_PATH?.trim() ||
    path.join(process.cwd(), "data", "turan.db")
);
const backupDir = path.resolve(
  option("--backup-dir") ||
    process.env.BACKUP_DIR?.trim() ||
    path.join(path.dirname(dbPath), "backups")
);
const docsDir = path.resolve(
  option("--docs-dir") ||
    process.env.INVOICE_STORAGE_DIR?.trim() ||
    path.join(path.dirname(dbPath), "invoice-docs")
);
const keep = Math.max(1, Number(option("--keep") || process.env.BACKUP_KEEP) || 14);

function sha256File(filePath) {
  return createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function writeAtomicJson(targetPath, data) {
  fs.mkdirSync(path.dirname(targetPath), { recursive: true, mode: 0o700 });
  const tmpPath = `${targetPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmpPath, targetPath);
}

const statusFilePath = path.join(backupDir, "backup-status.json");
const startedIso = new Date().toISOString();

if (!fs.existsSync(dbPath)) {
  const manifest = {
    ok: false,
    timestamp: startedIso,
    backupFile: null,
    dbSizeBytes: null,
    ordersCount: null,
    invoiceDocsCopied: 0,
    invoiceDocsTotal: 0,
    consistency: null,
    error: `Database not found: ${dbPath}`,
  };
  try {
    writeAtomicJson(statusFilePath, manifest);
  } catch {
    // ignore if backupDir cannot be written
  }
  console.error(JSON.stringify(manifest));
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
const stamp = startedIso.replace(/[:.]/g, "-");
const target = path.join(backupDir, `turan-${stamp}.db`);
const tmp = `${target}.tmp`;

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("busy_timeout = 8000");

try {
  await db.backup(tmp);
  db.close();

  // Verify SQLite backup copy before publishing it
  const check = new Database(tmp);
  let orders = 0;
  let readyInvoices = [];
  try {
    check.pragma("journal_mode = DELETE");
    const integrity = check.pragma("integrity_check")[0]?.integrity_check;
    if (integrity !== "ok") {
      throw new Error(`integrity_check failed: ${integrity}`);
    }
    const fkViolations = check.pragma("foreign_key_check");
    if (fkViolations.length > 0) {
      throw new Error(`foreign_key_check reported ${fkViolations.length} violations`);
    }
    const hasOrders = check
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders'")
      .get();
    if (hasOrders) {
      orders = check.prepare("SELECT COUNT(*) AS c FROM orders").get().c;
    }
    const hasInvoices = check
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoices'")
      .get();
    if (hasInvoices) {
      readyInvoices = check
        .prepare(
          "SELECT id, pdf_path, pdf_sha256 FROM invoices WHERE status != 'draft' AND pdf_status = 'ready'"
        )
        .all();
    }
  } finally {
    check.close();
  }

  for (const suffix of ["-wal", "-shm"]) {
    try {
      fs.unlinkSync(`${tmp}${suffix}`);
    } catch {
      // sidecar absent
    }
  }

  fs.renameSync(tmp, target);
  const dbSizeBytes = fs.statSync(target).size;

  // Prune old DB backups beyond retention policy
  const old = fs
    .readdirSync(backupDir)
    .filter((f) => /^turan-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) fs.unlinkSync(path.join(backupDir, f));

  // Mirror content-addressed PDF storage with SHA-256 verification
  const mirror = path.join(backupDir, "invoice-docs");
  let invoiceDocsCopied = 0;
  const mirroredRelPaths = new Set();

  if (fs.existsSync(docsDir)) {
    const walk = (dir, rel = "") => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const from = path.join(dir, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          walk(from, relPath);
        } else if (entry.isFile() && entry.name.endsWith(".pdf")) {
          const to = path.join(mirror, relPath);
          fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
          const srcHash = sha256File(from);
          let needCopy = true;
          if (fs.existsSync(to)) {
            if (sha256File(to) === srcHash) {
              needCopy = false;
            }
          }
          if (needCopy) {
            const tmpPdf = `${to}.${process.pid}.tmp`;
            fs.copyFileSync(from, tmpPdf);
            if (sha256File(tmpPdf) !== srcHash) {
              fs.unlinkSync(tmpPdf);
              throw new Error(`PDF backup copy hash mismatch for ${relPath}`);
            }
            fs.renameSync(tmpPdf, to);
            invoiceDocsCopied += 1;
          }
          mirroredRelPaths.add(relPath);
        }
      }
    };
    walk(docsDir);
  }

  // Also count any previously mirrored PDFs
  if (fs.existsSync(mirror)) {
    const scanMirror = (dir, rel = "") => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isDirectory()) scanMirror(full, relPath);
        else if (entry.isFile() && entry.name.endsWith(".pdf")) {
          mirroredRelPaths.add(relPath);
        }
      }
    };
    scanMirror(mirror);
  }

  // DB <-> PDF storage consistency verification
  let verifiedFiles = 0;
  let missingFiles = 0;
  let hashMismatches = 0;
  const referencedPaths = new Set();

  for (const inv of readyInvoices) {
    if (!inv.pdf_path || !inv.pdf_sha256) {
      missingFiles += 1;
      continue;
    }
    referencedPaths.add(inv.pdf_path);
    const backedUpPdf = path.join(mirror, inv.pdf_path);
    if (!fs.existsSync(backedUpPdf)) {
      missingFiles += 1;
      continue;
    }
    if (sha256File(backedUpPdf) !== inv.pdf_sha256) {
      hashMismatches += 1;
      continue;
    }
    verifiedFiles += 1;
  }

  let orphanFiles = 0;
  for (const relPath of mirroredRelPaths) {
    if (!referencedPaths.has(relPath)) orphanFiles += 1;
  }

  const consistent = missingFiles === 0 && hashMismatches === 0;
  const manifest = {
    ok: consistent,
    timestamp: new Date().toISOString(),
    backupFile: path.basename(target),
    dbSizeBytes,
    ordersCount: orders,
    removedOld: old.length,
    invoiceDocsCopied,
    invoiceDocsTotal: mirroredRelPaths.size,
    consistency: {
      checked: true,
      consistent,
      readyInvoicesCount: readyInvoices.length,
      verifiedFiles,
      missingFiles,
      hashMismatches,
      orphanFiles,
    },
    ...(consistent
      ? {}
      : {
          error: `DB <-> PDF mismatch: missing=${missingFiles}, hashMismatches=${hashMismatches}`,
        }),
  };

  writeAtomicJson(statusFilePath, manifest);
  console.log(JSON.stringify(manifest));
  if (!consistent) {
    process.exit(2);
  }
} catch (error) {
  try {
    if (db.open) db.close();
  } catch {}
  try {
    fs.unlinkSync(tmp);
  } catch {}
  const manifest = {
    ok: false,
    timestamp: new Date().toISOString(),
    backupFile: null,
    dbSizeBytes: null,
    ordersCount: null,
    invoiceDocsCopied: 0,
    invoiceDocsTotal: 0,
    consistency: null,
    error: error instanceof Error ? error.message : String(error),
  };
  try {
    writeAtomicJson(statusFilePath, manifest);
  } catch {}
  console.error(JSON.stringify(manifest));
  process.exit(1);
}
