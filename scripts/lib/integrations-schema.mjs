/**
 * Versioned migration for Reliable Integrations & Transactional Outbox (`integrations_outbox_v1`):
 *   - `integration_outbox`: durable queue for Bitrix24 & Telegram deliveries (minimal PII — references `entity_id` only)
 *   - `integration_outbox_attempts`: per-attempt audit history (timestamps, outcome, HTTP status, safe error, external_id)
 *   - `leads` schema upgrade: adds `external_id` and expands `delivery` CHECK constraint to all 7 outbox statuses
 */

export const INTEGRATIONS_OUTBOX_MIGRATION_ID = "integrations_outbox_v1";

export const INTEGRATIONS_OUTBOX_TABLES = [
  "integration_outbox",
  "integration_outbox_attempts",
];

export const OUTBOX_STATUSES_SQL_LIST =
  "'pending', 'processing', 'delivered', 'retry_scheduled', 'failed', 'configuration_required', 'delivery_unknown'";

export const LEAD_DELIVERY_SQL_LIST =
  "'pending', 'processing', 'delivered', 'retry_scheduled', 'failed', 'configuration_required', 'delivery_unknown', 'bitrix', 'local_only', 'bitrix_failed'";

export const INTEGRATIONS_OUTBOX_SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS integration_outbox (
  id TEXT PRIMARY KEY,
  event_type TEXT NOT NULL CHECK (event_type IN ('lead.created', 'order.created')),
  destination TEXT NOT NULL CHECK (destination IN ('bitrix24', 'telegram')),
  entity_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN (${OUTBOX_STATUSES_SQL_LIST})),
  idempotency_key TEXT NOT NULL UNIQUE,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TEXT,
  last_attempt_at TEXT,
  last_error_code TEXT,
  last_error_message TEXT,
  external_id TEXT,
  locked_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  delivered_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_outbox_due
  ON integration_outbox(status, next_attempt_at, created_at);

CREATE INDEX IF NOT EXISTS idx_outbox_locked
  ON integration_outbox(status, locked_until);

CREATE INDEX IF NOT EXISTS idx_outbox_entity
  ON integration_outbox(entity_id, destination);

CREATE INDEX IF NOT EXISTS idx_outbox_created
  ON integration_outbox(created_at DESC);

CREATE TABLE IF NOT EXISTS integration_outbox_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  outbox_id TEXT NOT NULL REFERENCES integration_outbox(id) ON DELETE CASCADE,
  attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
  started_at TEXT NOT NULL,
  finished_at TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0 CHECK (duration_ms >= 0),
  outcome TEXT NOT NULL CHECK (outcome IN (
    'delivered',
    'retry_scheduled',
    'failed',
    'configuration_required',
    'delivery_unknown',
    'reconciled_delivered',
    'reconciled_absent',
    'manual_delivered'
  )),
  http_status INTEGER,
  error_code TEXT,
  error_message TEXT,
  external_id TEXT,
  trigger_source TEXT NOT NULL DEFAULT 'worker' CHECK (trigger_source IN (
    'worker',
    'manual_retry',
    'reconcile',
    'recovery',
    'manual_confirm'
  ))
);

CREATE INDEX IF NOT EXISTS idx_outbox_attempts_outbox
  ON integration_outbox_attempts(outbox_id, attempt_number DESC);
`;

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

function leadsNeedsRebuild(db) {
  if (!tableExists(db, "leads")) return false;
  if (!hasColumn(db, "leads", "external_id")) return true;
  const row = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'leads'")
    .get();
  const sql = String(row?.sql || "");
  return !sql.includes("retry_scheduled") || !sql.includes("delivery_unknown");
}

/**
 * Rebuilds `leads` in-place inside an active transaction (with foreign_keys temporarily
 * suspended at caller level if needed — note: no other table has a REFERENCES leads(id) FK).
 * Preserves 100% of existing rows and maps legacy delivery statuses to canonical ones.
 */
export function upgradeLeadsTableInTx(db) {
  if (!tableExists(db, "leads")) return;
  if (!leadsNeedsRebuild(db)) return;

  const hadExternalId = hasColumn(db, "leads", "external_id");

  db.exec(`
    CREATE TABLE leads__new (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      phone_key TEXT NOT NULL,
      message TEXT,
      locale TEXT NOT NULL DEFAULT 'ru',
      source TEXT NOT NULL DEFAULT 'website',
      answers_json TEXT,
      status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'done')),
      delivery TEXT NOT NULL DEFAULT 'pending' CHECK (delivery IN (${LEAD_DELIVERY_SQL_LIST})),
      delivery_error TEXT,
      external_id TEXT,
      telegram_notified_at TEXT,
      idempotency_key TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    INSERT INTO leads__new (
      id, name, phone, phone_key, message, locale, source,
      answers_json, status, delivery, delivery_error, external_id,
      telegram_notified_at, idempotency_key, created_at, updated_at
    )
    SELECT
      id,
      name,
      phone,
      phone_key,
      message,
      locale,
      source,
      answers_json,
      status,
      CASE delivery
        WHEN 'bitrix' THEN 'delivered'
        WHEN 'bitrix_failed' THEN 'failed'
        WHEN 'local_only' THEN 'configuration_required'
        ELSE delivery
      END,
      delivery_error,
      ${hadExternalId ? "external_id" : "NULL"},
      telegram_notified_at,
      idempotency_key,
      created_at,
      updated_at
    FROM leads;

    DROP TABLE leads;
    ALTER TABLE leads__new RENAME TO leads;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_idempotency
      ON leads(idempotency_key) WHERE idempotency_key IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_leads_created_at
      ON leads(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_leads_phone_key
      ON leads(phone_key);
  `);
}

/**
 * Applies `integrations_outbox_v1` atomically inside an active transaction:
 * 1) Creates `integration_outbox` + `integration_outbox_attempts`
 * 2) Upgrades `leads` schema (`external_id` + expanded `delivery` statuses)
 * 3) Backfills outbox tasks for any existing undelivered leads (`pending`, `failed`, `configuration_required`, `delivery_unknown`, `retry_scheduled`)
 */
export function applyIntegrationsOutboxV1InTx(db) {
  db.exec(INTEGRATIONS_OUTBOX_SCHEMA_SQL);
  upgradeLeadsTableInTx(db);

  if (tableExists(db, "leads")) {
    const undeliveredLeads = db
      .prepare(
        `SELECT id, delivery, delivery_error, created_at, updated_at
         FROM leads
         WHERE delivery NOT IN ('delivered', 'bitrix')`
      )
      .all();

    const insertOutbox = db.prepare(`
      INSERT OR IGNORE INTO integration_outbox (
        id, event_type, destination, entity_id, status, idempotency_key,
        attempt_count, next_attempt_at, last_attempt_at,
        last_error_code, last_error_message, external_id, locked_until,
        created_at, updated_at, delivered_at
      ) VALUES (?, 'lead.created', 'bitrix24', ?, ?, ?, 0, ?, NULL, ?, ?, NULL, NULL, ?, ?, NULL)
    `);

    for (const lead of undeliveredLeads) {
      const mappedStatus =
        lead.delivery === "failed" || lead.delivery === "bitrix_failed"
          ? "failed"
          : lead.delivery === "configuration_required" || lead.delivery === "local_only"
            ? "configuration_required"
            : lead.delivery === "delivery_unknown"
              ? "delivery_unknown"
              : "pending";
      const nextAttemptAt = mappedStatus === "pending" ? lead.created_at : null;
      const errorCode =
        mappedStatus === "failed"
          ? "legacy_bitrix_failed"
          : mappedStatus === "configuration_required"
            ? "bitrix_webhook_missing"
            : null;
      insertOutbox.run(
        `out-legacy-${lead.id}-bitrix24`,
        lead.id,
        mappedStatus,
        `lead:${lead.id}:bitrix24`,
        nextAttemptAt,
        errorCode,
        lead.delivery_error ?? null,
        lead.created_at,
        lead.updated_at || lead.created_at
      );
    }
  }
}

export function rollbackIntegrationsOutboxV1InTx(db) {
  db.exec(`
    DROP TABLE IF EXISTS integration_outbox_attempts;
    DROP TABLE IF EXISTS integration_outbox;
  `);

  if (tableExists(db, "leads") && hasColumn(db, "leads", "external_id")) {
    db.exec(`
      CREATE TABLE leads__v1 (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        phone TEXT NOT NULL,
        phone_key TEXT NOT NULL,
        message TEXT,
        locale TEXT NOT NULL DEFAULT 'ru',
        source TEXT NOT NULL DEFAULT 'website',
        answers_json TEXT,
        status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'done')),
        delivery TEXT NOT NULL DEFAULT 'local_only' CHECK (delivery IN ('pending', 'bitrix', 'local_only', 'bitrix_failed')),
        delivery_error TEXT,
        telegram_notified_at TEXT,
        idempotency_key TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      INSERT INTO leads__v1 (
        id, name, phone, phone_key, message, locale, source,
        answers_json, status, delivery, delivery_error,
        telegram_notified_at, idempotency_key, created_at, updated_at
      )
      SELECT
        id, name, phone, phone_key, message, locale, source,
        answers_json, status,
        CASE delivery
          WHEN 'delivered' THEN 'bitrix'
          WHEN 'bitrix' THEN 'bitrix'
          WHEN 'failed' THEN 'bitrix_failed'
          WHEN 'bitrix_failed' THEN 'bitrix_failed'
          WHEN 'pending' THEN 'pending'
          WHEN 'processing' THEN 'pending'
          WHEN 'retry_scheduled' THEN 'pending'
          ELSE 'local_only'
        END,
        delivery_error,
        telegram_notified_at, idempotency_key, created_at, updated_at
      FROM leads;

      DROP TABLE leads;
      ALTER TABLE leads__v1 RENAME TO leads;

      CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_idempotency
        ON leads(idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_leads_created_at
        ON leads(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_leads_phone_key
        ON leads(phone_key);
    `);
  }
}
