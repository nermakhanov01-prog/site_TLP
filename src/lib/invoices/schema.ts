import path from "node:path";
import { getDb, resolveDbPath } from "@/lib/db";
import { InvoiceError } from "./errors";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/schema.ts is server-only");
}

/** Must match scripts/lib/invoices-schema.mjs. */
export const INVOICES_MIGRATION_ID = "invoices_v1";
export const INVOICES_V2_MIGRATION_ID = "invoices_v2";

const readyPaths = new Set<string>();

export function clearInvoiceSchemaCache(customPath?: string): void {
  if (customPath) {
    readyPaths.delete(path.resolve(customPath));
    return;
  }
  readyPaths.clear();
}

/**
 * True only after `scripts/migrate-invoices.mjs --apply` (or `migrate-security.mjs --apply`)
 * has migrated this database up to `invoices_v2`.
 * The app never creates or alters invoice tables by itself.
 */
export function isInvoiceSchemaReady(): boolean {
  const resolved = path.resolve(resolveDbPath());
  if (readyPaths.has(resolved)) return true;

  const db = getDb();
  const v1 = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get(INVOICES_MIGRATION_ID);
  if (!v1) return false;

  const v2 = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get(INVOICES_V2_MIGRATION_ID);
  if (!v2) return false;

  const table = db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoices'")
    .get();
  if (!table) return false;

  const cols = db.prepare("PRAGMA table_info('invoice_payments')").all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "idempotency_key")) return false;

  readyPaths.add(resolved);
  return true;
}

export function assertInvoiceSchemaReady(): void {
  if (!isInvoiceSchemaReady()) {
    throw new InvoiceError(
      "module_not_migrated",
      503,
      "Модуль счетов не активирован или требует обновления схемы (scripts/migrate-invoices.mjs)."
    );
  }
}
