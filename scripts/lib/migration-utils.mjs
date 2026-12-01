/**
 * Shared read-only inspection, CLI argument parsing, and verified backup helpers
 * for all SQLite migration scripts (`migrate-sqlite`, `migrate-invoices`,
 * `migrate-security`, `migrate-integrations`).
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";

export function parseCliArgs(argv = process.argv.slice(2)) {
  return {
    flag(name) {
      return argv.includes(name);
    },
    option(name) {
      const i = argv.indexOf(name);
      return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
    },
  };
}

export function tableExists(db, name) {
  return Boolean(
    db
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
      .get(name)
  );
}

export function hasColumn(db, tableName, columnName) {
  if (!tableExists(db, tableName)) return false;
  const cols = db.prepare(`PRAGMA table_info("${tableName}")`).all();
  return cols.some((c) => c.name === columnName);
}

export function hasMigration(db, id) {
  if (!tableExists(db, "schema_migrations")) return false;
  return Boolean(
    db.prepare("SELECT 1 FROM schema_migrations WHERE id = ?").get(id)
  );
}

export function countRows(db, table) {
  if (!tableExists(db, table)) return null;
  return db.prepare(`SELECT COUNT(*) AS c FROM "${table}"`).get().c;
}

export function snapshotCounts(db, tables) {
  const out = {};
  for (const t of tables) out[t] = countRows(db, t);
  return out;
}

/**
 * Opens an SQLite database strictly read-only WITHOUT modifying or creating any
 * files (`-shm`, `-wal`, `.db`) in the source database directory, and works even
 * when the source directory is mounted read-only (e.g. `chmod 0555`).
 *
 * Strategy:
 * - If no non-empty `-wal` sibling exists, open with URI `?immutable=1`
 *   (zero filesystem writes, zero `-shm` creation).
 * - If a `-wal` sibling exists, copy `.db` + `-wal` into a private temporary
 *   directory and open `{ readonly: true }` there so the live DB directory is
 *   never touched (no stray `-shm` created, works on read-only mounts) while
 *   still reading 100% of uncommitted WAL frames.
 */
export function openDatabaseReadOnlySafe(dbPath) {
  const resolved = path.resolve(dbPath);
  const walPath = `${resolved}-wal`;
  const hasWal =
    fs.existsSync(walPath) && fs.statSync(walPath).size > 0;

  if (!hasWal) {
    try {
      const uri = `file:${encodeURI(resolved)}?immutable=1`;
      const db = new Database(uri, { readonly: true, fileMustExist: true });
      return {
        db,
        close() {
          if (db.open) db.close();
        },
      };
    } catch {
      // Fall through to temp snapshot copy below
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-sqlite-ro-"));
  const tmpDbPath = path.join(tmpDir, path.basename(resolved));
  try {
    fs.copyFileSync(resolved, tmpDbPath);
    if (hasWal) {
      fs.copyFileSync(walPath, `${tmpDbPath}-wal`);
    }
    const db = new Database(tmpDbPath, { readonly: true, fileMustExist: true });
    return {
      db,
      close() {
        try {
          if (db.open) db.close();
        } finally {
          fs.rmSync(tmpDir, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw error;
  }
}

/**
 * Creates a standalone verified SQLite Online Backup (`journal_mode = DELETE`)
 * and verifies `PRAGMA integrity_check === ok` before atomically renaming into place.
 */
export async function createVerifiedPreMigrationBackup(db, backupDir, prefix) {
  fs.mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const target = path.join(backupDir, `${prefix}-${stamp}.db`);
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
      // ignore if absent
    }
  }
  fs.renameSync(tmp, target);
  return target;
}
