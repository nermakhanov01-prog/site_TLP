import type Database from "better-sqlite3";
import { getDb } from "@/lib/db";
import { InvoiceError } from "./errors";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/schema.ts is server-only");
}

/** Must match scripts/lib/invoices-schema.mjs. */
export const INVOICES_MIGRATION_ID = "invoices_v1";
export const INVOICES_V2_MIGRATION_ID = "invoices_v2";
export const INVOICES_V3_MIGRATION_ID = "invoices_v3";

/**
 * Keyed by live Database connection instance (WeakMap), NOT by file path.
 * Closing a DB and creating/migrating a fresh file at the same path produces
 * a new Database object and never inherits stale readiness state.
 */
let readyDbs = new WeakMap<Database.Database, boolean>();
let adjustmentsReadyDbs = new WeakMap<Database.Database, boolean>();

export function clearInvoiceSchemaCache(): void {
  readyDbs = new WeakMap<Database.Database, boolean>();
  adjustmentsReadyDbs = new WeakMap<Database.Database, boolean>();
}

/**
 * True only after `scripts/migrate-invoices.mjs --apply` (or `migrate-security.mjs --apply`)
 * has migrated this database up to `invoices_v2`.
 * The app never creates or alters invoice tables by itself.
 */
export function isInvoiceSchemaReady(): boolean {
  const db = getDb();
  if (!db.open) return false;
  if (readyDbs.get(db) === true) return true;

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

  const cols = db
    .prepare("PRAGMA table_info('invoice_payments')")
    .all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === "idempotency_key")) return false;

  readyDbs.set(db, true);
  return true;
}

export function isInvoiceAdjustmentsSchemaReady(): boolean {
  if (!isInvoiceSchemaReady()) return false;
  const db = getDb();
  if (!db.open) return false;
  if (adjustmentsReadyDbs.get(db) === true) return true;

  const v3 = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get(INVOICES_V3_MIGRATION_ID);
  if (!v3) return false;

  const table = db
    .prepare(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoice_payment_adjustments'"
    )
    .get();
  if (!table) return false;

  adjustmentsReadyDbs.set(db, true);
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

export function assertInvoiceAdjustmentsSchemaReady(): void {
  assertInvoiceSchemaReady();
  if (!isInvoiceAdjustmentsSchemaReady()) {
    throw new InvoiceError(
      "module_not_migrated",
      503,
      "Механизм возвратов и сторнирования требует обновления схемы счетов до invoices_v3 (scripts/migrate-invoices.mjs --apply)."
    );
  }
}
