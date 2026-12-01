import { upsertClientInTx } from "@/lib/clients";
import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { generateSecureId } from "@/lib/id";
import { enqueueOutboxTaskInTx } from "@/lib/integrations/outbox";
import type { OutboxStatus } from "@/lib/integrations/types";
import { nudgeOutboxWorker } from "@/lib/integrations/worker";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";

export type LeadStatus = "new" | "contacted" | "done";
export type LeadDelivery =
  | OutboxStatus
  | "bitrix"
  | "local_only"
  | "bitrix_failed";

export type Lead = {
  id: string;
  name: string;
  phone: string;
  message?: string;
  locale: string;
  source: string;
  answers?: Record<string, string>;
  status: LeadStatus;
  delivery: LeadDelivery;
  deliveryError?: string;
  externalId?: string;
  createdAt: string;
  updatedAt: string;
  idempotencyKey?: string;
};

export type SubmitLeadInput = {
  name: string;
  phone: string;
  message?: string;
  locale?: string;
  source?: string;
  answers?: Record<string, string>;
  idempotencyKey?: string;
};

type LeadRow = {
  id: string;
  name: string;
  phone: string;
  phone_key: string;
  message: string | null;
  locale: string;
  source: string;
  answers_json: string | null;
  status: string;
  delivery: string;
  delivery_error: string | null;
  external_id?: string | null;
  telegram_notified_at: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
};

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const STATUSES: LeadStatus[] = ["new", "contacted", "done"];

const VALID_DELIVERIES = new Set<LeadDelivery>([
  "pending",
  "processing",
  "delivered",
  "retry_scheduled",
  "failed",
  "configuration_required",
  "delivery_unknown",
  "bitrix",
  "local_only",
  "bitrix_failed",
]);

export function isLeadStatus(value: unknown): value is LeadStatus {
  return STATUSES.includes(value as LeadStatus);
}

function normalizeStatus(value: unknown): LeadStatus {
  return isLeadStatus(value) ? value : "new";
}

function normalizeDelivery(value: unknown): LeadDelivery {
  if (typeof value === "string" && VALID_DELIVERIES.has(value as LeadDelivery)) {
    return value as LeadDelivery;
  }
  return "pending";
}

function normalizeAnswers(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const clean: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>).slice(
    0,
    20
  )) {
    const key = String(k || "").trim().slice(0, 80);
    const val = String(v ?? "").trim().slice(0, 400);
    if (key && val) clean[key] = val;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function normalizeIdempotencyKey(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().slice(0, 160);
  return trimmed ? trimmed : undefined;
}

function scopeIdempotencyKey(
  phoneKey: string,
  rawKey: string | undefined
): string | undefined {
  if (!rawKey) return undefined;
  const prefix = `${phoneKey}:`;
  return rawKey.startsWith(prefix)
    ? rawKey.slice(0, 160)
    : `${prefix}${rawKey}`.slice(0, 160);
}

function rowToLead(row: LeadRow): Lead {
  let answers: Record<string, string> | undefined;
  if (row.answers_json) {
    try {
      answers = normalizeAnswers(JSON.parse(row.answers_json));
    } catch {
      answers = undefined;
    }
  }

  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    ...(row.message ? { message: row.message } : {}),
    locale: row.locale || "ru",
    source: row.source || "website",
    ...(answers ? { answers } : {}),
    status: normalizeStatus(row.status),
    delivery: normalizeDelivery(row.delivery),
    ...(row.delivery_error ? { deliveryError: row.delivery_error } : {}),
    ...(row.external_id ? { externalId: row.external_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at || row.created_at,
    ...(row.idempotency_key ? { idempotencyKey: row.idempotency_key } : {}),
  };
}

function makeLeadId() {
  return generateSecureId("l");
}

export async function getLeads(): Promise<Lead[]> {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM leads ORDER BY created_at DESC")
    .all() as LeadRow[];
  return rows.map(rowToLead);
}

export async function getLeadById(id: string): Promise<Lead | null> {
  const cleanId = id.trim();
  if (!cleanId) return null;

  const db = getDb();
  const row = db
    .prepare("SELECT * FROM leads WHERE id = ?")
    .get(cleanId) as LeadRow | undefined;
  return row ? rowToLead(row) : null;
}

/**
 * Transactional Outbox lead intake:
 * 1. Validates name + KZ phone
 * 2. Atomically persists lead (`delivery = 'pending'`), CRM client, and outbox delivery tasks
 *    (`bitrix24` + `telegram`) inside a single `BEGIN IMMEDIATE` SQLite transaction
 * 3. Never blocks lead acceptance on external Bitrix24 / Telegram network calls
 * 4. Wakes up the background `OutboxWorker` after transaction commit
 */
export async function submitLead(input: SubmitLeadInput): Promise<{
  ok: true;
  lead: Lead;
  queued: boolean;
  replayed: boolean;
}> {
  const name = input.name.trim().slice(0, 120);
  const phone = input.phone.trim().slice(0, 32);
  const message = input.message
    ? input.message.trim().slice(0, 2000)
    : undefined;
  const locale = (input.locale || "ru").trim().slice(0, 8) || "ru";
  const source = (input.source || "website").trim().slice(0, 64) || "website";
  const answers = normalizeAnswers(input.answers);
  const phoneKey = normalizePhoneKey(phone);

  if (!name || !isValidKzPhone(phoneKey)) {
    throw new Error("invalid_fields");
  }

  const idempotencyKey = scopeIdempotencyKey(
    phoneKey,
    normalizeIdempotencyKey(input.idempotencyKey)
  );

  const txResult = withImmediateTransaction((db) => {
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();

    if (idempotencyKey) {
      const existingRow = db
        .prepare("SELECT * FROM leads WHERE idempotency_key = ?")
        .get(idempotencyKey) as LeadRow | undefined;

      if (existingRow) {
        const ageMs = nowMs - new Date(existingRow.created_at).getTime();
        if (ageMs <= IDEMPOTENCY_TTL_MS) {
          enqueueOutboxTaskInTx(db, {
            eventType: "lead.created",
            destination: "bitrix24",
            entityId: existingRow.id,
            nowIso,
          });
          enqueueOutboxTaskInTx(db, {
            eventType: "lead.created",
            destination: "telegram",
            entityId: existingRow.id,
            nowIso,
          });
          return {
            lead: rowToLead(existingRow),
            replayed: true,
          };
        }

        db.prepare("UPDATE leads SET idempotency_key = NULL WHERE id = ?").run(
          existingRow.id
        );
      }
    }

    const created: Lead = {
      id: makeLeadId(),
      name,
      phone,
      ...(message ? { message } : {}),
      locale,
      source,
      ...(answers ? { answers } : {}),
      status: "new",
      delivery: "pending",
      createdAt: nowIso,
      updatedAt: nowIso,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    };

    db.prepare(
      `INSERT INTO leads (
        id, name, phone, phone_key, message, locale, source,
        answers_json, status, delivery, delivery_error, external_id,
        telegram_notified_at, idempotency_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, NULL, ?, ?, ?)`
    ).run(
      created.id,
      created.name,
      created.phone,
      phoneKey,
      created.message ?? null,
      created.locale,
      created.source,
      created.answers ? JSON.stringify(created.answers) : null,
      created.status,
      idempotencyKey ?? null,
      created.createdAt,
      created.updatedAt
    );

    upsertClientInTx(db, {
      name: created.name,
      phone: created.phone,
      at: created.createdAt,
      live: true,
    });

    enqueueOutboxTaskInTx(db, {
      eventType: "lead.created",
      destination: "bitrix24",
      entityId: created.id,
      nowIso,
    });

    enqueueOutboxTaskInTx(db, {
      eventType: "lead.created",
      destination: "telegram",
      entityId: created.id,
      nowIso,
    });

    return {
      lead: created,
      replayed: false,
    };
  });

  nudgeOutboxWorker();

  return {
    ok: true,
    lead: txResult.lead,
    queued: true,
    replayed: txResult.replayed,
  };
}

export async function updateLeadStatus(
  id: string,
  status: LeadStatus,
  options?: { ifUpdatedAt?: string }
): Promise<Lead | null> {
  if (!isLeadStatus(status)) return null;

  let conflict = false;
  const updated = withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT * FROM leads WHERE id = ?")
      .get(id) as LeadRow | undefined;
    if (!row) return null;

    if (options?.ifUpdatedAt && row.updated_at !== options.ifUpdatedAt) {
      conflict = true;
      return null;
    }

    const nextUpdatedAt = nextMonotonicIso(row.updated_at);
    const info = db
      .prepare(
        "UPDATE leads SET status = ?, updated_at = ? WHERE id = ? AND updated_at = ?"
      )
      .run(status, nextUpdatedAt, id, row.updated_at);

    if (info.changes === 0) {
      conflict = true;
      return null;
    }

    return rowToLead({ ...row, status, updated_at: nextUpdatedAt });
  });

  if (conflict) throw new Error("conflict");
  return updated;
}

export async function deleteLead(id: string): Promise<boolean> {
  return withImmediateTransaction((db) => {
    const info = db.prepare("DELETE FROM leads WHERE id = ?").run(id);
    return info.changes > 0;
  });
}
