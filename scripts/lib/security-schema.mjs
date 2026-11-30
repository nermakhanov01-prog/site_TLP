/**
 * Versioned security & financial integrity migrations:
 *   - auth_sessions_v1: server-side admin sessions + auth state invalidation
 *   - invoices_v2: payment idempotency columns/index + strict status/payment triggers
 */

export const AUTH_SESSIONS_MIGRATION_ID = "auth_sessions_v1";
export const INVOICES_V2_MIGRATION_ID = "invoices_v2";

export const AUTH_SESSIONS_TABLES = ["admin_sessions", "admin_auth_state"];

export const AUTH_SESSIONS_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS admin_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  password_fingerprint TEXT NOT NULL,
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL,
  last_seen_at TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at TEXT,
  revoked_reason TEXT,
  ip_address TEXT NOT NULL DEFAULT '',
  user_agent TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_expires
  ON admin_sessions(expires_at);
CREATE INDEX IF NOT EXISTS idx_admin_sessions_active
  ON admin_sessions(revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS admin_auth_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  min_valid_after_ms INTEGER NOT NULL DEFAULT 0,
  password_fingerprint TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
`;

export const AUTH_SESSIONS_ROLLBACK_SQL = `
DROP TABLE IF EXISTS admin_auth_state;
DROP TABLE IF EXISTS admin_sessions;
`;

export const INVOICES_V2_TRIGGERS_SQL = `
DROP TRIGGER IF EXISTS trg_invoices_immutable_fields;
DROP TRIGGER IF EXISTS trg_invoices_status_transitions;
DROP TRIGGER IF EXISTS trg_invoice_payments_no_insert_invalid;

CREATE TRIGGER trg_invoices_immutable_fields
BEFORE UPDATE ON invoices
WHEN OLD.status != 'draft' AND (
     NEW.status = 'draft'
  OR NEW.number IS NOT OLD.number
  OR NEW.number_year IS NOT OLD.number_year
  OR NEW.number_seq IS NOT OLD.number_seq
  OR NEW.locale IS NOT OLD.locale
  OR NEW.currency IS NOT OLD.currency
  OR NEW.order_id IS NOT OLD.order_id
  OR NEW.customer_name IS NOT OLD.customer_name
  OR NEW.customer_bin IS NOT OLD.customer_bin
  OR NEW.customer_address IS NOT OLD.customer_address
  OR NEW.customer_phone IS NOT OLD.customer_phone
  OR NEW.customer_email IS NOT OLD.customer_email
  OR NEW.customer_contact IS NOT OLD.customer_contact
  OR NEW.issue_date IS NOT OLD.issue_date
  OR NEW.due_date IS NOT OLD.due_date
  OR NEW.discount_type IS NOT OLD.discount_type
  OR NEW.discount_value IS NOT OLD.discount_value
  OR NEW.vat_mode IS NOT OLD.vat_mode
  OR NEW.vat_rate_bp IS NOT OLD.vat_rate_bp
  OR NEW.purpose IS NOT OLD.purpose
  OR NEW.terms IS NOT OLD.terms
  OR NEW.note IS NOT OLD.note
  OR NEW.subtotal_minor IS NOT OLD.subtotal_minor
  OR NEW.discount_minor IS NOT OLD.discount_minor
  OR NEW.vat_minor IS NOT OLD.vat_minor
  OR NEW.total_minor IS NOT OLD.total_minor
  OR NEW.snapshot_json IS NOT OLD.snapshot_json
  OR NEW.issued_at IS NOT OLD.issued_at
)
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;

CREATE TRIGGER trg_invoices_status_transitions
BEFORE UPDATE ON invoices
WHEN
     (OLD.status = 'draft' AND NEW.status NOT IN ('draft', 'issued'))
  OR (OLD.status = 'issued' AND NEW.status NOT IN ('issued', 'partially_paid', 'paid', 'cancelled'))
  OR (OLD.status = 'partially_paid' AND NEW.status NOT IN ('partially_paid', 'paid'))
  OR (OLD.status = 'paid' AND NEW.status != 'paid')
  OR (OLD.status = 'cancelled' AND NEW.status != 'cancelled')
  OR (NEW.status = 'cancelled' AND NEW.paid_minor > 0)
  OR (NEW.status = 'paid' AND NEW.paid_minor != NEW.total_minor)
  OR (NEW.status = 'partially_paid' AND (NEW.paid_minor <= 0 OR NEW.paid_minor >= NEW.total_minor))
  OR (NEW.status = 'issued' AND NEW.paid_minor != 0)
  OR (NEW.status = 'draft' AND NEW.paid_minor != 0)
  OR (NEW.paid_minor < OLD.paid_minor)
  OR (
    NEW.paid_minor != OLD.paid_minor
    AND NEW.paid_minor != COALESCE(
      (SELECT SUM(amount_minor) FROM invoice_payments WHERE invoice_id = NEW.id),
      0
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'invalid_status_transition');
END;

CREATE TRIGGER trg_invoice_payments_no_insert_invalid
BEFORE INSERT ON invoice_payments
WHEN COALESCE((SELECT status FROM invoices WHERE id = NEW.invoice_id), '') NOT IN ('issued', 'partially_paid')
  OR NEW.amount_minor <= 0
  OR NEW.amount_minor > (
    SELECT total_minor - paid_minor FROM invoices WHERE id = NEW.invoice_id
  )
BEGIN
  SELECT RAISE(ABORT, 'invoice_not_payable');
END;
`;

export const INVOICES_V1_IMMUTABLE_TRIGGER_SQL = `
DROP TRIGGER IF EXISTS trg_invoice_payments_no_insert_invalid;
DROP TRIGGER IF EXISTS trg_invoices_status_transitions;
DROP TRIGGER IF EXISTS trg_invoices_immutable_fields;

CREATE TRIGGER IF NOT EXISTS trg_invoices_immutable_fields
BEFORE UPDATE ON invoices
WHEN OLD.status != 'draft' AND (
     NEW.number IS NOT OLD.number
  OR NEW.number_year IS NOT OLD.number_year
  OR NEW.number_seq IS NOT OLD.number_seq
  OR NEW.locale IS NOT OLD.locale
  OR NEW.currency IS NOT OLD.currency
  OR NEW.order_id IS NOT OLD.order_id
  OR NEW.customer_name IS NOT OLD.customer_name
  OR NEW.customer_bin IS NOT OLD.customer_bin
  OR NEW.customer_address IS NOT OLD.customer_address
  OR NEW.customer_phone IS NOT OLD.customer_phone
  OR NEW.customer_email IS NOT OLD.customer_email
  OR NEW.customer_contact IS NOT OLD.customer_contact
  OR NEW.issue_date IS NOT OLD.issue_date
  OR NEW.due_date IS NOT OLD.due_date
  OR NEW.discount_type IS NOT OLD.discount_type
  OR NEW.discount_value IS NOT OLD.discount_value
  OR NEW.vat_mode IS NOT OLD.vat_mode
  OR NEW.vat_rate_bp IS NOT OLD.vat_rate_bp
  OR NEW.purpose IS NOT OLD.purpose
  OR NEW.terms IS NOT OLD.terms
  OR NEW.note IS NOT OLD.note
  OR NEW.subtotal_minor IS NOT OLD.subtotal_minor
  OR NEW.discount_minor IS NOT OLD.discount_minor
  OR NEW.vat_minor IS NOT OLD.vat_minor
  OR NEW.total_minor IS NOT OLD.total_minor
  OR NEW.snapshot_json IS NOT OLD.snapshot_json
  OR NEW.issued_at IS NOT OLD.issued_at
)
BEGIN
  SELECT RAISE(ABORT, 'invoice_immutable');
END;
`;

export function hasColumn(db, tableName, columnName) {
  const cols = db.prepare(`PRAGMA table_info("${tableName}")`).all();
  return cols.some((c) => c.name === columnName);
}

/**
 * Applies `invoices_v2` inside an active transaction (idempotently upgrades `invoices_v1`
 * or finalizes fresh `invoices` tables). Preserves all existing invoice and payment rows.
 */
export function applyInvoicesV2InTx(db) {
  if (!hasColumn(db, "invoice_payments", "idempotency_key")) {
    db.exec("ALTER TABLE invoice_payments ADD COLUMN idempotency_key TEXT;");
  }
  if (!hasColumn(db, "invoice_payments", "request_hash")) {
    db.exec("ALTER TABLE invoice_payments ADD COLUMN request_hash TEXT;");
  }
  db.exec(`
    CREATE UNIQUE INDEX IF NOT EXISTS idx_invoice_payments_idempotency
      ON invoice_payments(invoice_id, idempotency_key)
      WHERE idempotency_key IS NOT NULL;
  `);
  db.exec(INVOICES_V2_TRIGGERS_SQL);
}
