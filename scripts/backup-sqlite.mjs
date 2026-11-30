#!/usr/bin/env node
// Consistent online backup of the SQLite database (safe while the app is running).
// Usage: npm run db:backup   (env: DATABASE_PATH, BACKUP_DIR, BACKUP_KEEP)
import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";

const dbPath = process.env.DATABASE_PATH?.trim()
  ? path.resolve(process.env.DATABASE_PATH.trim())
  : path.join(process.cwd(), "data", "turan.db");
const backupDir = process.env.BACKUP_DIR?.trim()
  ? path.resolve(process.env.BACKUP_DIR.trim())
  : path.join(path.dirname(dbPath), "backups");
const keep = Math.max(1, Number(process.env.BACKUP_KEEP) || 14);

if (!fs.existsSync(dbPath)) {
  console.error(`Database not found: ${dbPath}`);
  process.exit(1);
}

fs.mkdirSync(backupDir, { recursive: true });
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.join(backupDir, `turan-${stamp}.db`);
const tmp = `${target}.tmp`;

const db = new Database(dbPath, { readonly: true, fileMustExist: true });
db.pragma("busy_timeout = 8000");

try {
  await db.backup(tmp);
  db.close();

  // Verify the copy before publishing it.
  // Store the copy as a single self-contained file (no -wal/-shm sidecars).
  const check = new Database(tmp);
  check.pragma("journal_mode = DELETE");
  const integrity = check.pragma("integrity_check")[0].integrity_check;
  const orders = check.prepare("SELECT COUNT(*) AS c FROM orders").get().c;
  check.close();
  if (integrity !== "ok") throw new Error(`integrity_check failed: ${integrity}`);

  fs.renameSync(tmp, target);

  const old = fs
    .readdirSync(backupDir)
    .filter((f) => /^turan-.*\.db$/.test(f))
    .sort()
    .reverse()
    .slice(keep);
  for (const f of old) fs.unlinkSync(path.join(backupDir, f));

  // Issued invoice PDFs (outside the DB). File names are content-addressed
  // (<invoice-id>.<sha256>.pdf) and never modified, so an additive mirror is safe:
  // existing files are never overwritten or deleted by this step.
  const docsDir = process.env.INVOICE_STORAGE_DIR?.trim()
    ? path.resolve(process.env.INVOICE_STORAGE_DIR.trim())
    : path.join(path.dirname(dbPath), "invoice-docs");
  let invoiceDocsCopied = 0;
  if (fs.existsSync(docsDir)) {
    const mirror = path.join(backupDir, "invoice-docs");
    const walk = (dir, rel = "") => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const from = path.join(dir, entry.name);
        const relPath = path.join(rel, entry.name);
        if (entry.isDirectory()) {
          walk(from, relPath);
        } else if (entry.isFile() && entry.name.endsWith(".pdf")) {
          const to = path.join(mirror, relPath);
          if (!fs.existsSync(to)) {
            fs.mkdirSync(path.dirname(to), { recursive: true, mode: 0o700 });
            fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
            invoiceDocsCopied += 1;
          }
        }
      }
    };
    walk(docsDir);
  }

  console.log(
    JSON.stringify({
      ok: true,
      backup: target,
      orders,
      removedOld: old.length,
      invoiceDocsCopied,
    })
  );
} catch (error) {
  try {
    fs.unlinkSync(tmp);
  } catch {}
  console.error("Backup failed:", error);
  process.exit(1);
}
