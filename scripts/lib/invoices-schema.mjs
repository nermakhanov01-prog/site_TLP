/**
 * Invoice module schema (migrations: invoices_v1 + invoices_v2).
 *
 * This DDL is NOT part of the application's auto-applied SCHEMA_SQL in src/lib/db.ts.
 * It is applied only by `scripts/migrate-invoices.mjs --apply` (after a backup).
 * Until then the invoice API answers 503 "invoice module is not migrated".
 */
import {
  INVOICES_V2_MIGRATION_ID,
  INVOICES_V2_TRIGGERS_SQL,
} from "./security-schema.mjs";

export const INVOICES_MIGRATION_ID = "invoices_v1";
export const INVOICES_V3_MIGRATION_ID = "invoices_v3";
export { INVOICES_V2_MIGRATION_ID };

export const INVOICE_TABLES = [
  "company_settings",
  "invoice_number_counters",
  "invoices",
  "invoice_items",
  "invoice_payments",
  "invoice_payment_adjustments",
  "invoice_events",
];

export const INVOICES_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS company_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  legal_name TEXT NOT NULL DEFAULT '',
  short_name TEXT NOT NULL DEFAULT '',
  bin TEXT NOT NULL DEFAULT '',
  legal_address TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  website TEXT NOT NULL DEFAULT '',
  bank_name TEXT NOT NULL DEFAULT '',
  bik TEXT NOT NULL DEFAULT '',
  iban TEXT NOT NULL DEFAULT '',
  kbe TEXT NOT NULL DEFAULT '',
  knp TEXT NOT NULL DEFAULT '',
  director_name TEXT NOT NULL DEFAULT '',
  director_position TEXT NOT NULL DEFAULT '',
  vat_payer INTEGER NOT NULL DEFAULT 0 CHECK (vat_payer IN (0, 1)),
  vat_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (vat_rate_bp >= 0 AND vat_rate_bp <= 10000),
  vat_certificate TEXT NOT NULL DEFAULT '',
  invoice_prefix TEXT NOT NULL DEFAULT 'TLP',
  default_due_days INTEGER NOT NULL DEFAULT 5 CHECK (default_due_days >= 1 AND default_due_days <= 365),
  default_currency TEXT NOT NULL DEFAULT 'KZT' CHECK (default_currency IN ('KZT', 'USD', 'RUB')),
  default_purpose TEXT NOT NULL DEFAULT '',
  default_terms TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invoice_number_counters (
  year INTEGER PRIMARY KEY CHECK (year >= 2000 AND year <= 2200),
  last_seq INTEGER NOT NULL CHECK (last_seq >= 0)
);

CREATE TABLE IF NOT EXISTS invoices (
  id TEXT PRIMARY KEY,
  number TEXT,
  number_year INTEGER,
  number_seq INTEGER,
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'issued', 'partially_paid', 'paid', 'cancelled')),
  locale TEXT NOT NULL DEFAULT 'ru' CHECK (locale IN ('ru', 'kk')),
  currency TEXT NOT NULL DEFAULT 'KZT' CHECK (currency IN ('KZT', 'USD', 'RUB')),
  order_id TEXT,
  duplicated_from_id TEXT,
  customer_name TEXT NOT NULL DEFAULT '',
  customer_bin TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  customer_contact TEXT NOT NULL DEFAULT '',
  issue_date TEXT,
  due_date TEXT,
  discount_type TEXT NOT NULL DEFAULT 'none' CHECK (discount_type IN ('none', 'percent', 'fixed')),
  discount_value INTEGER NOT NULL DEFAULT 0 CHECK (discount_value >= 0),
  vat_mode TEXT NOT NULL DEFAULT 'none' CHECK (vat_mode IN ('none', 'included', 'added')),
  vat_rate_bp INTEGER NOT NULL DEFAULT 0 CHECK (vat_rate_bp >= 0 AND vat_rate_bp <= 10000),
  purpose TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  subtotal_minor INTEGER NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
  discount_minor INTEGER NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
  vat_minor INTEGER NOT NULL DEFAULT 0 CHECK (vat_minor >= 0),
  total_minor INTEGER NOT NULL DEFAULT 0 CHECK (total_minor >= 0),
  paid_minor INTEGER NOT NULL DEFAULT 0 CHECK (paid_minor >= 0 AND paid_minor <= total_minor),
  snapshot_json TEXT,
  pdf_status TEXT NOT NULL DEFAULT 'none' CHECK (pdf_status IN ('none', 'pending', 'ready', 'failed')),
  pdf_path TEXT,
  pdf_sha256 TEXT,
  pdf_size INTEGER,
  issued_at TEXT,
  cancelled_at TEXT,
  cancel_reason TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (status = 'draft' OR number IS NOT NULL)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_number
  ON invoices(number) WHERE number IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_year_seq
  ON invoices(number_year, number_seq) WHERE number IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_status_created
  ON invoices(status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_invoices_order_id
  ON invoices(order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_invoices_due_date
  ON invoices(due_date);
CREATE INDEX IF NOT EXISTS idx_invoices_created_at
  ON invoices(created_at DESC);

CREATE TABLE IF NOT EXISTS invoice_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position INTEGER NOT NULL CHECK (position >= 1),
  product_id TEXT,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  unit TEXT NOT NULL DEFAULT '',
  qty_milli INTEGER NOT NULL CHECK (qty_milli >= 1),
  unit_price_minor INTEGER NOT NULL CHECK (unit_price_minor >= 0),
  line_total_minor INTEGER NOT NULL CHECK (line_total_minor >= 0),
  UNIQUE (invoice_id, position)
);
CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice
  ON invoice_items(invoice_id);

CREATE TABLE IF NOT EXISTS invoice_payments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  paid_at TEXT NOT NULL,
  method TEXT NOT NULL DEFAULT 'bank_transfer'
    CHECK (method IN ('bank_transfer', 'cash', 'card', 'other')),
  reference TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT,
  request_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_payments_invoice
  ON invoice_payments(invoice_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_payments_idempotency
  ON invoice_payments(invoice_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS invoice_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id TEXT NOT NULL,
  type TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_events_invoice
  ON invoice_events(invoice_id, id);

${INVOICES_V2_TRIGGERS_SQL}

CREATE TRIGGER IF NOT EXISTS trg_invoices_no_delete_issued
BEFORE DELETE ON invoices
WHEN OLD.status != 'draft'
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_invoice_items_no_insert_issued
BEFORE INSERT ON invoice_items
WHEN (SELECT status FROM invoices WHERE id = NEW.invoice_id) != 'draft'
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_invoice_items_no_update_issued
BEFORE UPDATE ON invoice_items
WHEN (SELECT status FROM invoices WHERE id = OLD.invoice_id) != 'draft'
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_invoice_items_no_delete_issued
BEFORE DELETE ON invoice_items
WHEN (SELECT status FROM invoices WHERE id = OLD.invoice_id) != 'draft'
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_invoice_payments_no_update
BEFORE UPDATE ON invoice_payments
BEGIN
  SELECT RAISE(ABORT, 'payment_immutable');
END;

CREATE TRIGGER IF NOT EXISTS trg_invoice_payments_no_delete
BEFORE DELETE ON invoice_payments
WHEN EXISTS (SELECT 1 FROM invoices WHERE id = OLD.invoice_id)
BEGIN
  SELECT RAISE(ABORT, 'payment_immutable');
END;
`;

/**
 * invoices_v3: append-only payment adjustments (refunds & storno) without deleting original payments,
 * plus updated status-transition trigger that enforces net paid_minor = SUM(payments) - SUM(adjustments).
 */
export const INVOICES_V3_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS invoice_payment_adjustments (
  id TEXT PRIMARY KEY,
  invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  original_payment_id TEXT NOT NULL REFERENCES invoice_payments(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL CHECK (kind IN ('refund', 'storno')),
  amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
  reason TEXT NOT NULL CHECK (length(trim(reason)) > 0),
  adjusted_at TEXT NOT NULL,
  admin_actor TEXT NOT NULL CHECK (length(trim(admin_actor)) > 0),
  idempotency_key TEXT,
  request_hash TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_invoice_payment_adjustments_invoice
  ON invoice_payment_adjustments(invoice_id, created_at);
CREATE INDEX IF NOT EXISTS idx_invoice_payment_adjustments_payment
  ON invoice_payment_adjustments(original_payment_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_payment_adjustments_idempotency
  ON invoice_payment_adjustments(invoice_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_no_update;
DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_no_delete;
DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_validate;
DROP TRIGGER IF EXISTS trg_invoices_status_transitions;

CREATE TRIGGER trg_invoice_payment_adjustments_no_update
BEFORE UPDATE ON invoice_payment_adjustments
BEGIN
  SELECT RAISE(ABORT, 'adjustment_immutable');
END;

CREATE TRIGGER trg_invoice_payment_adjustments_no_delete
BEFORE DELETE ON invoice_payment_adjustments
WHEN EXISTS (SELECT 1 FROM invoices WHERE id = OLD.invoice_id)
BEGIN
  SELECT RAISE(ABORT, 'adjustment_immutable');
END;

CREATE TRIGGER trg_invoice_payment_adjustments_validate
BEFORE INSERT ON invoice_payment_adjustments
WHEN COALESCE((SELECT status FROM invoices WHERE id = NEW.invoice_id), '') NOT IN ('partially_paid', 'paid')
  OR COALESCE((SELECT invoice_id FROM invoice_payments WHERE id = NEW.original_payment_id), '') != NEW.invoice_id
  OR NEW.amount_minor <= 0
  OR NEW.amount_minor > (
    (SELECT amount_minor FROM invoice_payments WHERE id = NEW.original_payment_id)
    - COALESCE(
      (SELECT SUM(amount_minor) FROM invoice_payment_adjustments WHERE original_payment_id = NEW.original_payment_id),
      0
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'refund_exceeds_payment');
END;

CREATE TRIGGER trg_invoices_status_transitions
BEFORE UPDATE ON invoices
WHEN
     (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'issued'))
  OR (OLD.status = 'issued' AND NEW.status NOT IN ('issued', 'partially_paid', 'paid', 'cancelled'))
  OR (OLD.status = 'partially_paid' AND NEW.status NOT IN ('partially_paid', 'paid', 'issued'))
  OR (OLD.status = 'paid' AND NEW.status NOT IN ('paid', 'partially_paid', 'issued'))
  OR (OLD.status = 'cancelled' AND NEW.status != 'cancelled')
  OR (NEW.status = 'cancelled' AND NEW.paid_minor > 0)
  OR (NEW.status = 'paid' AND NEW.paid_minor != NEW.total_minor)
  OR (NEW.status = 'partially_paid' AND (NEW.paid_minor <= 0 OR NEW.paid_minor >= NEW.total_minor))
  OR (NEW.status = 'issued' AND NEW.paid_minor != 0)
  OR (NEW.status = 'draft' AND NEW.paid_minor != 0)
  OR (
    NEW.paid_minor != OLD.paid_minor
    AND NEW.paid_minor != (
      COALESCE((SELECT SUM(amount_minor) FROM invoice_payments WHERE invoice_id = NEW.id), 0)
      - COALESCE((SELECT SUM(amount_minor) FROM invoice_payment_adjustments WHERE invoice_id = NEW.id), 0)
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid_status_transition');
END;
`;

export function applyInvoicesV3InTx(db) {
  db.exec(INVOICES_V3_SCHEMA_SQL);
}

/** Order matters: children first. Used only by the rollback path of the migration script. */
export const INVOICES_ROLLBACK_SQL = `
DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_validate;
DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_no_delete;
DROP TRIGGER IF EXISTS trg_invoice_payment_adjustments_no_update;
DROP TRIGGER IF EXISTS trg_invoice_payments_no_delete;
DROP TRIGGER IF EXISTS trg_invoice_payments_no_update;
DROP TRIGGER IF EXISTS trg_invoice_payments_no_insert_invalid;
DROP TRIGGER IF EXISTS trg_invoice_items_no_delete_issued;
DROP TRIGGER IF EXISTS trg_invoice_items_no_update_issued;
DROP TRIGGER IF EXISTS trg_invoice_items_no_insert_issued;
DROP TRIGGER IF EXISTS trg_invoices_no_delete_issued;
DROP TRIGGER IF EXISTS trg_invoices_status_transitions;
DROP TRIGGER IF EXISTS trg_invoices_immutable_fields;
DROP TABLE IF EXISTS invoice_events;
DROP TABLE IF EXISTS invoice_payment_adjustments;
DROP TABLE IF EXISTS invoice_payments;
DROP TABLE IF EXISTS invoice_items;
DROP TABLE IF EXISTS invoices;
DROP TABLE IF EXISTS invoice_number_counters;
DROP TABLE IF EXISTS company_settings;
`;

export const INVOICES_SEED_SQL = `
INSERT OR IGNORE INTO company_settings (id, updated_at) VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
`;
