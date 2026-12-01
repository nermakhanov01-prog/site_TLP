import type Database from "better-sqlite3";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { generateSecureId } from "@/lib/id";
import { sanitizeIntegrationError } from "./sanitize";
import {
  OUTBOX_DESTINATIONS,
  OUTBOX_EVENT_TYPES,
  OUTBOX_STATUSES,
  type BitrixLeadDeliveryPayload,
  type OutboxAttempt,
  type OutboxAttemptOutcome,
  type OutboxDestination,
  type OutboxEventType,
  type OutboxStatus,
  type OutboxSummary,
  type OutboxTask,
  type OutboxTriggerSource,
  type TelegramNotificationPayload,
} from "./types";

export class OutboxNotMigratedError extends Error {
  readonly code = "OUTBOX_NOT_MIGRATED";
  readonly status = 503;

  constructor(
    message = "Таблицы очереди интеграций не инициализированы. Выполните `npm run db:integrations:migrate`."
  ) {
    super(message);
    this.name = "OutboxNotMigratedError";
  }
}

export class OutboxActionConflictError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, code = "OUTBOX_CONFLICT", status = 409) {
    super(message);
    this.name = "OutboxActionConflictError";
    this.code = code;
    this.status = status;
  }
}

type OutboxRow = {
  id: string;
  event_type: string;
  destination: string;
  entity_id: string;
  status: string;
  idempotency_key: string;
  attempt_count: number;
  next_attempt_at: string | null;
  last_attempt_at: string | null;
  last_error_code: string | null;
  last_error_message: string | null;
  external_id: string | null;
  locked_until: string | null;
  created_at: string;
  updated_at: string;
  delivered_at: string | null;
};

type OutboxAttemptRow = {
  id: number;
  outbox_id: string;
  attempt_number: number;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  outcome: string;
  http_status: number | null;
  error_code: string | null;
  error_message: string | null;
  external_id: string | null;
  trigger_source: string;
};

export function isOutboxSchemaReady(db: Database.Database = getDb()): boolean {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c
       FROM sqlite_master
       WHERE type = 'table'
         AND name IN ('integration_outbox', 'integration_outbox_attempts')`
    )
    .get() as { c: number };
  return row.c === 2;
}

export function assertOutboxSchemaReady(db: Database.Database = getDb()): void {
  if (!isOutboxSchemaReady(db)) {
    throw new OutboxNotMigratedError();
  }
}

function rowToOutboxTask(
  row: OutboxRow,
  nowIso: string,
  entitySummary?: OutboxTask["entitySummary"]
): OutboxTask {
  const isStuck =
    row.status === "processing" &&
    row.locked_until !== null &&
    row.locked_until <= nowIso;

  return {
    id: row.id,
    eventType: row.event_type as OutboxEventType,
    destination: row.destination as OutboxDestination,
    entityId: row.entity_id,
    status: row.status as OutboxStatus,
    idempotencyKey: row.idempotency_key,
    attemptCount: row.attempt_count,
    nextAttemptAt: row.next_attempt_at,
    lastAttemptAt: row.last_attempt_at,
    lastErrorCode: row.last_error_code,
    lastErrorMessage: row.last_error_message,
    externalId: row.external_id,
    lockedUntil: row.locked_until,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deliveredAt: row.delivered_at,
    isStuck,
    ...(entitySummary ? { entitySummary } : {}),
  };
}

function rowToOutboxAttempt(row: OutboxAttemptRow): OutboxAttempt {
  return {
    id: row.id,
    outboxId: row.outbox_id,
    attemptNumber: row.attempt_number,
    startedAt: row.started_at,
    finishedAt: row.finished_at,
    durationMs: row.duration_ms,
    outcome: row.outcome as OutboxAttemptOutcome,
    httpStatus: row.http_status,
    errorCode: row.error_code,
    errorMessage: row.error_message,
    externalId: row.external_id,
    triggerSource: row.trigger_source as OutboxTriggerSource,
  };
}

export function buildOutboxIdempotencyKey(
  eventType: OutboxEventType,
  entityId: string,
  destination: OutboxDestination
): string {
  return `${eventType}:${entityId}:${destination}`;
}

/**
 * Enqueues an integration delivery event inside an active SQLite transaction (`BEGIN IMMEDIATE`).
 *
 * Personal data is NEVER stored in `integration_outbox`; only `entity_id` is persisted,
 * and payload fields are resolved from `leads` / `orders` at delivery time.
 */
export function enqueueOutboxTaskInTx(
  db: Database.Database,
  params: {
    eventType: OutboxEventType;
    destination: OutboxDestination;
    entityId: string;
    nowIso?: string;
  }
): OutboxTask {
  assertOutboxSchemaReady(db);

  const nowIso = params.nowIso ?? new Date().toISOString();
  const idempotencyKey = buildOutboxIdempotencyKey(
    params.eventType,
    params.entityId,
    params.destination
  );
  const id = generateSecureId("outbox");

  db.prepare(
    `INSERT INTO integration_outbox (
       id, event_type, destination, entity_id, status, idempotency_key,
       attempt_count, next_attempt_at, last_attempt_at, last_error_code,
       last_error_message, external_id, locked_until, created_at, updated_at, delivered_at
     ) VALUES (?, ?, ?, ?, 'pending', ?, 0, ?, NULL, NULL, NULL, NULL, NULL, ?, ?, NULL)
     ON CONFLICT(idempotency_key) DO NOTHING`
  ).run(
    id,
    params.eventType,
    params.destination,
    params.entityId,
    idempotencyKey,
    nowIso,
    nowIso,
    nowIso
  );

  const saved = db
    .prepare("SELECT * FROM integration_outbox WHERE idempotency_key = ?")
    .get(idempotencyKey) as OutboxRow;

  return rowToOutboxTask(saved, nowIso);
}

/**
 * Recovers tasks stuck in `processing` whose `locked_until` lease has expired
 * (e.g. after a process crash, kill -9, or abrupt server restart).
 *
 * Marks `last_error_code = 'stale_lock_recovered'` so Bitrix24 tasks perform
 * reconciliation (`crm.lead.list`) before attempting to create a lead again.
 */
export function recoverStaleOutboxTasks(nowMs = Date.now()): number {
  const db = getDb();
  if (!isOutboxSchemaReady(db)) return 0;

  const nowIso = new Date(nowMs).toISOString();

  return withImmediateTransaction(() => {
    const staleRows = db
      .prepare(
        `SELECT *
         FROM integration_outbox
         WHERE status = 'processing'
           AND locked_until IS NOT NULL
           AND locked_until <= ?`
      )
      .all(nowIso) as OutboxRow[];

    if (staleRows.length === 0) return 0;

    const updateStmt = db.prepare(
      `UPDATE integration_outbox
       SET status = 'retry_scheduled',
           locked_until = NULL,
           next_attempt_at = ?,
           last_error_code = 'stale_lock_recovered',
           last_error_message = ?,
           updated_at = ?
       WHERE id = ? AND status = 'processing'`
    );

    const logRecoveryAttempt = db.prepare(
      `INSERT INTO integration_outbox_attempts (
         outbox_id, attempt_number, started_at, finished_at, duration_ms,
         outcome, http_status, error_code, error_message, external_id, trigger_source
       ) VALUES (?, ?, ?, ?, 0, 'retry_scheduled', NULL, 'stale_lock_recovered', ?, NULL, 'recovery')`
    );

    let recovered = 0;
    const message =
      "Задача восстановлена после перезапуска или истечения времени блокировки воркера.";

    for (const row of staleRows) {
      const info = updateStmt.run(nowIso, message, nowIso, row.id);
      if (info.changes > 0) {
        recovered += 1;
        logRecoveryAttempt.run(
          row.id,
          Math.max(1, row.attempt_count + 1),
          row.updated_at || nowIso,
          nowIso,
          message
        );
        syncEntityDeliveryMirrorInTx(db, {
          eventType: row.event_type as OutboxEventType,
          destination: row.destination as OutboxDestination,
          entityId: row.entity_id,
          status: "retry_scheduled",
          errorMessage: message,
          externalId: row.external_id,
          nowIso,
        });
      }
    }

    return recovered;
  });
}

/**
 * Atomically claims up to `limit` due outbox tasks in a single `BEGIN IMMEDIATE` transaction.
 * Guarantees two concurrent workers or overlapping ticks never claim the same task.
 */
export function claimDueOutboxTasks(params: {
  limit: number;
  leaseMs: number;
  nowMs?: number;
}): OutboxTask[] {
  const db = getDb();
  if (!isOutboxSchemaReady(db) || params.limit <= 0) return [];

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntilIso = new Date(nowMs + Math.max(1_000, params.leaseMs)).toISOString();

  return withImmediateTransaction(() => {
    const candidates = db
      .prepare(
        `SELECT *
         FROM integration_outbox
         WHERE status IN ('pending', 'retry_scheduled')
           AND (next_attempt_at IS NULL OR next_attempt_at <= ?)
           AND (locked_until IS NULL OR locked_until <= ?)
         ORDER BY COALESCE(next_attempt_at, created_at) ASC, created_at ASC
         LIMIT ?`
      )
      .all(nowIso, nowIso, params.limit) as OutboxRow[];

    if (candidates.length === 0) return [];

    const claimStmt = db.prepare(
      `UPDATE integration_outbox
       SET status = 'processing',
           locked_until = ?,
           updated_at = ?
       WHERE id = ?
         AND status IN ('pending', 'retry_scheduled')
         AND (locked_until IS NULL OR locked_until <= ?)`
    );

    const claimed: OutboxTask[] = [];
    for (const candidate of candidates) {
      const info = claimStmt.run(leaseUntilIso, nowIso, candidate.id, nowIso);
      if (info.changes > 0) {
        syncEntityDeliveryMirrorInTx(db, {
          eventType: candidate.event_type as OutboxEventType,
          destination: candidate.destination as OutboxDestination,
          entityId: candidate.entity_id,
          status: "processing",
          errorMessage: candidate.last_error_message,
          externalId: candidate.external_id,
          nowIso,
        });
        claimed.push(
          rowToOutboxTask(
            {
              ...candidate,
              status: "processing",
              locked_until: leaseUntilIso,
              updated_at: nowIso,
            },
            nowIso
          )
        );
      }
    }

    return claimed;
  });
}

/**
 * Atomically claims a specific task by ID for manual retry or reconciliation.
 * Rejects already-delivered tasks and tasks currently locked by an active worker.
 */
export function claimOutboxTaskById(params: {
  id: string;
  leaseMs: number;
  allowFromDeliveryUnknown: boolean;
  nowMs?: number;
}): OutboxTask {
  const db = getDb();
  assertOutboxSchemaReady(db);

  const nowMs = params.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const leaseUntilIso = new Date(nowMs + Math.max(1_000, params.leaseMs)).toISOString();

  return withImmediateTransaction(() => {
    const row = db
      .prepare("SELECT * FROM integration_outbox WHERE id = ?")
      .get(params.id) as OutboxRow | undefined;

    if (!row) {
      throw new OutboxActionConflictError(
        "Задача интеграции не найдена.",
        "OUTBOX_NOT_FOUND",
        404
      );
    }

    if (row.status === "delivered") {
      throw new OutboxActionConflictError(
        "Доставка уже подтверждена. Повторная отправка заблокирована во избежание дубликата.",
        "OUTBOX_ALREADY_DELIVERED",
        409
      );
    }

    if (
      row.status === "processing" &&
      row.locked_until !== null &&
      row.locked_until > nowIso
    ) {
      throw new OutboxActionConflictError(
        "Задача уже обрабатывается воркером. Дождитесь завершения текущей попытки.",
        "OUTBOX_ALREADY_PROCESSING",
        409
      );
    }

    if (row.status === "delivery_unknown" && !params.allowFromDeliveryUnknown) {
      throw new OutboxActionConflictError(
        "Результат предыдущей отправки не определён. Сначала выполните сверку с внешней системой или подтвердите отсутствие дубля.",
        "OUTBOX_RECONCILE_REQUIRED",
        409
      );
    }

    db.prepare(
      `UPDATE integration_outbox
       SET status = 'processing',
           locked_until = ?,
           updated_at = ?
       WHERE id = ?`
    ).run(leaseUntilIso, nowIso, row.id);

    syncEntityDeliveryMirrorInTx(db, {
      eventType: row.event_type as OutboxEventType,
      destination: row.destination as OutboxDestination,
      entityId: row.entity_id,
      status: "processing",
      errorMessage: row.last_error_message,
      externalId: row.external_id,
      nowIso,
    });

    return rowToOutboxTask(
      {
        ...row,
        status: "processing",
        locked_until: leaseUntilIso,
        updated_at: nowIso,
      },
      nowIso
    );
  });
}

function parseAnswersSafe(raw: string | null): Record<string, string> | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return undefined;
    }
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Loads entity data from `leads` or `orders` + `order_items` on demand for delivery.
 */
export function resolveEntityDeliveryData(
  task: Pick<OutboxTask, "eventType" | "destination" | "entityId">
):
  | { found: false }
  | { found: true; destination: "bitrix24"; payload: BitrixLeadDeliveryPayload }
  | { found: true; destination: "telegram"; payload: TelegramNotificationPayload } {
  const db = getDb();

  if (task.eventType === "lead.created") {
    const lead = db
      .prepare(
        `SELECT id, name, phone, message, locale, source, answers_json, created_at
         FROM leads WHERE id = ?`
      )
      .get(task.entityId) as
      | {
          id: string;
          name: string;
          phone: string;
          message: string | null;
          locale: string;
          source: string;
          answers_json: string | null;
          created_at: string;
        }
      | undefined;

    if (!lead) return { found: false };

    const answers = parseAnswersSafe(lead.answers_json);
    if (task.destination === "bitrix24") {
      return {
        found: true,
        destination: "bitrix24",
        payload: {
          leadId: lead.id,
          name: lead.name,
          phone: lead.phone,
          ...(lead.message ? { message: lead.message } : {}),
          locale: lead.locale,
          source: lead.source,
          ...(answers ? { answers } : {}),
          createdAt: lead.created_at,
        },
      };
    }

    return {
      found: true,
      destination: "telegram",
      payload: {
        kind: "lead",
        leadId: lead.id,
        name: lead.name,
        phone: lead.phone,
        ...(lead.message ? { message: lead.message } : {}),
        source: lead.source,
        ...(answers ? { answers } : {}),
      },
    };
  }

  // order.created -> telegram
  const order = db
    .prepare(
      `SELECT id, customer_name, customer_phone, total, currency, channel
       FROM orders WHERE id = ?`
    )
    .get(task.entityId) as
    | {
        id: string;
        customer_name: string;
        customer_phone: string;
        total: number;
        currency: string;
        channel: string;
      }
    | undefined;

  if (!order) return { found: false };

  const items = db
    .prepare(
      `SELECT title, qty, price, currency
       FROM order_items
       WHERE order_id = ?
       ORDER BY id ASC`
    )
    .all(order.id) as Array<{
    title: string;
    qty: number;
    price: number;
    currency: string;
  }>;

  return {
    found: true,
    destination: "telegram",
    payload: {
      kind: "order",
      orderId: order.id,
      customerName: order.customer_name,
      customerPhone: order.customer_phone,
      channel: order.channel === "telegram" ? "telegram" : "whatsapp",
      items,
      total: order.total,
      currency: order.currency,
    },
  };
}

/**
 * Mirrors outbox status onto `leads.delivery` / `leads.external_id` / `telegram_notified_at`
 * WITHOUT mutating `leads.updated_at` or `orders.updated_at` (preserving optimistic locking
 * `ifUpdatedAt` in AdminPanel for concurrent operator edits).
 */
function syncEntityDeliveryMirrorInTx(
  db: Database.Database,
  params: {
    eventType: OutboxEventType;
    destination: OutboxDestination;
    entityId: string;
    status: OutboxStatus;
    errorMessage: string | null;
    externalId: string | null;
    nowIso: string;
  }
): void {
  if (params.eventType === "lead.created" && params.destination === "bitrix24") {
    db.prepare(
      `UPDATE leads
       SET delivery = ?,
           delivery_error = ?,
           external_id = COALESCE(?, external_id)
       WHERE id = ?`
    ).run(
      params.status,
      params.status === "delivered" ? null : params.errorMessage,
      params.externalId,
      params.entityId
    );
    return;
  }

  if (params.destination === "telegram" && params.status === "delivered") {
    if (params.eventType === "lead.created") {
      db.prepare(
        `UPDATE leads
         SET telegram_notified_at = COALESCE(telegram_notified_at, ?)
         WHERE id = ?`
      ).run(params.nowIso, params.entityId);
    } else if (params.eventType === "order.created") {
      db.prepare(
        `UPDATE orders
         SET telegram_notified_at = COALESCE(telegram_notified_at, ?)
         WHERE id = ?`
      ).run(params.nowIso, params.entityId);
    }
  }
}

export function completeOutboxAttempt(params: {
  outboxId: string;
  startedAtIso: string;
  finishedAtIso: string;
  durationMs: number;
  nextStatus: OutboxStatus;
  attemptOutcome: OutboxAttemptOutcome;
  incrementAttemptCount: boolean;
  nextAttemptAtIso: string | null;
  httpStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  externalId?: string | null;
  triggerSource: OutboxTriggerSource;
}): OutboxTask {
  const db = getDb();
  assertOutboxSchemaReady(db);

  const safeErrorMessage = params.errorMessage
    ? sanitizeIntegrationError(params.errorMessage)
    : null;
  const safeErrorCode = params.errorCode ? params.errorCode.slice(0, 80) : null;
  const safeExternalId = params.externalId ? params.externalId.slice(0, 120) : null;

  return withImmediateTransaction(() => {
    const existing = db
      .prepare("SELECT * FROM integration_outbox WHERE id = ?")
      .get(params.outboxId) as OutboxRow | undefined;

    if (!existing) {
      throw new OutboxActionConflictError(
        "Задача интеграции не найдена.",
        "OUTBOX_NOT_FOUND",
        404
      );
    }

    const newAttemptCount = params.incrementAttemptCount
      ? existing.attempt_count + 1
      : existing.attempt_count;

    const historyAttemptNoRow = db
      .prepare(
        "SELECT COALESCE(MAX(attempt_number), 0) AS m FROM integration_outbox_attempts WHERE outbox_id = ?"
      )
      .get(params.outboxId) as { m: number };
    const logAttemptNumber = Math.max(newAttemptCount, historyAttemptNoRow.m + 1);

    const deliveredAt =
      params.nextStatus === "delivered"
        ? existing.delivered_at ?? params.finishedAtIso
        : existing.delivered_at;

    const finalExternalId = safeExternalId ?? existing.external_id;

    db.prepare(
      `UPDATE integration_outbox
       SET status = ?,
           attempt_count = ?,
           next_attempt_at = ?,
           last_attempt_at = ?,
           last_error_code = ?,
           last_error_message = ?,
           external_id = ?,
           locked_until = NULL,
           updated_at = ?,
           delivered_at = ?
       WHERE id = ?`
    ).run(
      params.nextStatus,
      newAttemptCount,
      params.nextStatus === "retry_scheduled" || params.nextStatus === "pending"
        ? params.nextAttemptAtIso
        : null,
      params.finishedAtIso,
      params.nextStatus === "delivered" ? null : safeErrorCode,
      params.nextStatus === "delivered" ? null : safeErrorMessage,
      finalExternalId,
      params.finishedAtIso,
      deliveredAt,
      params.outboxId
    );

    db.prepare(
      `INSERT INTO integration_outbox_attempts (
         outbox_id, attempt_number, started_at, finished_at, duration_ms,
         outcome, http_status, error_code, error_message, external_id, trigger_source
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      params.outboxId,
      logAttemptNumber,
      params.startedAtIso,
      params.finishedAtIso,
      Math.max(0, Math.round(params.durationMs)),
      params.attemptOutcome,
      params.httpStatus ?? null,
      safeErrorCode,
      safeErrorMessage,
      finalExternalId,
      params.triggerSource
    );

    syncEntityDeliveryMirrorInTx(db, {
      eventType: existing.event_type as OutboxEventType,
      destination: existing.destination as OutboxDestination,
      entityId: existing.entity_id,
      status: params.nextStatus,
      errorMessage: safeErrorMessage,
      externalId: finalExternalId,
      nowIso: params.finishedAtIso,
    });

    const updated = db
      .prepare("SELECT * FROM integration_outbox WHERE id = ?")
      .get(params.outboxId) as OutboxRow;

    return rowToOutboxTask(updated, params.finishedAtIso);
  });
}

/**
 * Releases an active `processing` lease back to `retry_scheduled` during graceful shutdown
 * when a task had not started its external network call yet.
 */
export function releaseUnstartedClaim(outboxId: string, nowMs = Date.now()): void {
  const db = getDb();
  if (!isOutboxSchemaReady(db)) return;
  const nowIso = new Date(nowMs).toISOString();

  withImmediateTransaction(() => {
    db.prepare(
      `UPDATE integration_outbox
       SET status = CASE WHEN attempt_count = 0 THEN 'pending' ELSE 'retry_scheduled' END,
           locked_until = NULL,
           next_attempt_at = COALESCE(next_attempt_at, ?),
           updated_at = ?
       WHERE id = ? AND status = 'processing'`
    ).run(nowIso, nowIso, outboxId);
  });
}

/**
 * Marks a task as manually confirmed `delivered` by an administrator (e.g. after manual verification
 * in Bitrix24 CRM when the webhook lacks `crm.lead.list` read permissions).
 */
export function markOutboxTaskDeliveredManually(params: {
  id: string;
  externalId?: string | null;
  nowMs?: number;
}): OutboxTask {
  const db = getDb();
  assertOutboxSchemaReady(db);

  const nowIso = new Date(params.nowMs ?? Date.now()).toISOString();
  const row = db
    .prepare("SELECT * FROM integration_outbox WHERE id = ?")
    .get(params.id) as OutboxRow | undefined;

  if (!row) {
    throw new OutboxActionConflictError(
      "Задача интеграции не найдена.",
      "OUTBOX_NOT_FOUND",
      404
    );
  }
  if (row.status === "delivered") {
    return rowToOutboxTask(row, nowIso);
  }
  if (
    row.status === "processing" &&
    row.locked_until !== null &&
    row.locked_until > nowIso
  ) {
    throw new OutboxActionConflictError(
      "Задача выполняется воркером в данный момент.",
      "OUTBOX_ALREADY_PROCESSING",
      409
    );
  }

  return completeOutboxAttempt({
    outboxId: params.id,
    startedAtIso: nowIso,
    finishedAtIso: nowIso,
    durationMs: 0,
    nextStatus: "delivered",
    attemptOutcome: "manual_delivered",
    incrementAttemptCount: false,
    nextAttemptAtIso: null,
    externalId: params.externalId?.trim() || row.external_id,
    triggerSource: "manual_confirm",
  });
}

export function getOutboxSummary(nowMs = Date.now()): OutboxSummary {
  const db = getDb();
  assertOutboxSchemaReady(db);
  const nowIso = new Date(nowMs).toISOString();

  const grouped = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt
       FROM integration_outbox
       GROUP BY status`
    )
    .all() as Array<{ status: string; cnt: number }>;

  const counts = new Map<string, number>();
  let total = 0;
  for (const row of grouped) {
    counts.set(row.status, row.cnt);
    total += row.cnt;
  }

  const stuckRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM integration_outbox
       WHERE status = 'processing'
         AND locked_until IS NOT NULL
         AND locked_until <= ?`
    )
    .get(nowIso) as { cnt: number };

  const pending = counts.get("pending") ?? 0;
  const processing = counts.get("processing") ?? 0;
  const retryScheduled = counts.get("retry_scheduled") ?? 0;
  const delivered = counts.get("delivered") ?? 0;
  const failed = counts.get("failed") ?? 0;
  const configurationRequired = counts.get("configuration_required") ?? 0;
  const deliveryUnknown = counts.get("delivery_unknown") ?? 0;
  const stuck = stuckRow.cnt;

  return {
    waiting: pending + Math.max(0, processing - stuck) + retryScheduled,
    pending,
    processing,
    retryScheduled,
    delivered,
    errors: failed + configurationRequired,
    failed,
    configurationRequired,
    stuck,
    deliveryUnknown,
    total,
  };
}

export type OutboxFilter =
  | "all"
  | "waiting"
  | "delivered"
  | "errors"
  | "stuck"
  | "delivery_unknown"
  | OutboxStatus;

function resolveEntitySummaries(
  db: Database.Database,
  rows: OutboxRow[]
): Map<string, NonNullable<OutboxTask["entitySummary"]>> {
  const map = new Map<string, NonNullable<OutboxTask["entitySummary"]>>();
  const leadIds = Array.from(
    new Set(
      rows.filter((r) => r.event_type === "lead.created").map((r) => r.entity_id)
    )
  );
  const orderIds = Array.from(
    new Set(
      rows.filter((r) => r.event_type === "order.created").map((r) => r.entity_id)
    )
  );

  if (leadIds.length > 0) {
    const placeholders = leadIds.map(() => "?").join(",");
    const leads = db
      .prepare(
        `SELECT id, source, created_at
         FROM leads
         WHERE id IN (${placeholders})`
      )
      .all(...leadIds) as Array<{ id: string; source: string; created_at: string }>;
    const foundLeads = new Map(leads.map((l) => [l.id, l]));
    for (const id of leadIds) {
      const l = foundLeads.get(id);
      map.set(
        `lead.created:${id}`,
        l
          ? {
              exists: true,
              label: `Заявка ${l.id}`,
              createdAt: l.created_at,
              sourceOrChannel: l.source,
            }
          : { exists: false, label: `Заявка ${id} (удалена)` }
      );
    }
  }

  if (orderIds.length > 0) {
    const placeholders = orderIds.map(() => "?").join(",");
    const orders = db
      .prepare(
        `SELECT id, channel, total, currency, created_at
         FROM orders
         WHERE id IN (${placeholders})`
      )
      .all(...orderIds) as Array<{
      id: string;
      channel: string;
      total: number;
      currency: string;
      created_at: string;
    }>;
    const foundOrders = new Map(orders.map((o) => [o.id, o]));
    for (const id of orderIds) {
      const o = foundOrders.get(id);
      map.set(
        `order.created:${id}`,
        o
          ? {
              exists: true,
              label: `Заказ ${o.id} (${o.total.toLocaleString("ru-RU")} ${o.currency})`,
              createdAt: o.created_at,
              sourceOrChannel: o.channel,
            }
          : { exists: false, label: `Заказ ${id} (удалён)` }
      );
    }
  }

  return map;
}

export function listOutboxTasks(params?: {
  filter?: OutboxFilter;
  destination?: OutboxDestination;
  entityId?: string;
  limit?: number;
  nowMs?: number;
}): OutboxTask[] {
  const db = getDb();
  assertOutboxSchemaReady(db);

  const nowIso = new Date(params?.nowMs ?? Date.now()).toISOString();
  const limit = Math.min(200, Math.max(1, params?.limit ?? 100));
  const where: string[] = [];
  const args: unknown[] = [];

  const filter = params?.filter ?? "all";
  if (filter === "waiting") {
    where.push(
      "(status IN ('pending', 'retry_scheduled') OR (status = 'processing' AND (locked_until IS NULL OR locked_until > ?)))"
    );
    args.push(nowIso);
  } else if (filter === "errors") {
    where.push("status IN ('failed', 'configuration_required')");
  } else if (filter === "stuck") {
    where.push(
      "status = 'processing' AND locked_until IS NOT NULL AND locked_until <= ?"
    );
    args.push(nowIso);
  } else if (filter !== "all" && (OUTBOX_STATUSES as readonly string[]).includes(filter)) {
    where.push("status = ?");
    args.push(filter);
  }

  if (
    params?.destination &&
    (OUTBOX_DESTINATIONS as readonly string[]).includes(params.destination)
  ) {
    where.push("destination = ?");
    args.push(params.destination);
  }

  if (params?.entityId?.trim()) {
    where.push("entity_id = ?");
    args.push(params.entityId.trim());
  }

  const whereSql = where.length > 0 ? `WHERE ${where.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT *
       FROM integration_outbox
       ${whereSql}
       ORDER BY
         CASE status
           WHEN 'delivery_unknown' THEN 0
           WHEN 'configuration_required' THEN 1
           WHEN 'failed' THEN 2
           WHEN 'processing' THEN 3
           WHEN 'retry_scheduled' THEN 4
           WHEN 'pending' THEN 5
           ELSE 6
         END ASC,
         updated_at DESC,
         created_at DESC
       LIMIT ?`
    )
    .all(...args, limit) as OutboxRow[];

  const summaries = resolveEntitySummaries(db, rows);

  return rows.map((row) =>
    rowToOutboxTask(
      row,
      nowIso,
      summaries.get(`${row.event_type}:${row.entity_id}`)
    )
  );
}

export function getOutboxTaskDetail(
  id: string,
  nowMs = Date.now()
): { task: OutboxTask; attempts: OutboxAttempt[] } | null {
  const db = getDb();
  assertOutboxSchemaReady(db);

  const nowIso = new Date(nowMs).toISOString();
  const row = db
    .prepare("SELECT * FROM integration_outbox WHERE id = ?")
    .get(id) as OutboxRow | undefined;

  if (!row) return null;

  const summaries = resolveEntitySummaries(db, [row]);
  const attemptRows = db
    .prepare(
      `SELECT *
       FROM integration_outbox_attempts
       WHERE outbox_id = ?
       ORDER BY attempt_number DESC, id DESC
       LIMIT 50`
    )
    .all(id) as OutboxAttemptRow[];

  return {
    task: rowToOutboxTask(
      row,
      nowIso,
      summaries.get(`${row.event_type}:${row.entity_id}`)
    ),
    attempts: attemptRows.map(rowToOutboxAttempt),
  };
}

export function isValidOutboxEventType(v: string): v is OutboxEventType {
  return (OUTBOX_EVENT_TYPES as readonly string[]).includes(v);
}
