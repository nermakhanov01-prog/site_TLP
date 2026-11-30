import { sendLeadToBitrix } from "@/lib/bitrix";
import { upsertClientInTx } from "@/lib/clients";
import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { generateSecureId } from "@/lib/id";
import { isValidKzPhone, normalizePhoneKey } from "@/lib/phone";
import { notifyTelegramOptional } from "@/lib/telegram";

export type LeadStatus = "new" | "contacted" | "done";
export type LeadDelivery = "pending" | "bitrix" | "local_only" | "bitrix_failed";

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
  telegram_notified_at: string | null;
  idempotency_key: string | null;
  created_at: string;
  updated_at: string;
};

const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const STATUSES: LeadStatus[] = ["new", "contacted", "done"];

export function isLeadStatus(value: unknown): value is LeadStatus {
  return STATUSES.includes(value as LeadStatus);
}

function normalizeStatus(value: unknown): LeadStatus {
  return isLeadStatus(value) ? value : "new";
}

function normalizeDelivery(value: unknown): LeadDelivery {
  if (
    value === "pending" ||
    value === "bitrix" ||
    value === "local_only" ||
    value === "bitrix_failed"
  ) {
    return value;
  }
  return "local_only";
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
 * Guaranteed lead intake backed by SQLite:
 * 1. Validates name + KZ phone
 * 2. Atomically persists lead + client inside one `BEGIN IMMEDIATE` transaction
 * 3. Releases DB lock before calling external Bitrix24 & Telegram APIs
 * 4. Records final delivery state atomically without ever losing the lead
 */
export async function submitLead(input: SubmitLeadInput): Promise<{
  ok: true;
  lead: Lead;
  mode: "bitrix" | "fallback" | "local_backup";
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

    if (idempotencyKey) {
      const existingRow = db
        .prepare("SELECT * FROM leads WHERE idempotency_key = ?")
        .get(idempotencyKey) as LeadRow | undefined;

      if (existingRow) {
        const ageMs = nowMs - new Date(existingRow.created_at).getTime();
        if (ageMs <= IDEMPOTENCY_TTL_MS) {
          const existing = rowToLead(existingRow);
          const stalePending =
            existing.delivery === "pending" &&
            nowMs - new Date(existing.updatedAt).getTime() > 30_000;
          if (existing.delivery !== "bitrix_failed" && !stalePending) {
            return {
              lead: existing,
              replayed: true,
              retryingExisting: false,
              wasStalePending: false,
              alreadyNotifiedTelegram: Boolean(existingRow.telegram_notified_at),
            };
          }

          const nextUpdated = nextMonotonicIso(existing.updatedAt);
          db.prepare(
            `UPDATE leads
             SET delivery = 'pending', delivery_error = NULL, updated_at = ?
             WHERE id = ?`
          ).run(nextUpdated, existing.id);

          return {
            lead: {
              ...existing,
              delivery: "pending" as const,
              deliveryError: undefined,
              updatedAt: nextUpdated,
            },
            replayed: false,
            retryingExisting: true,
            wasStalePending: stalePending,
            alreadyNotifiedTelegram: Boolean(existingRow.telegram_notified_at),
          };
        }

        db.prepare("UPDATE leads SET idempotency_key = NULL WHERE id = ?").run(
          existingRow.id
        );
      }
    }

    const nowIso = new Date(nowMs).toISOString();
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
        answers_json, status, delivery, delivery_error,
        telegram_notified_at, idempotency_key, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, ?)`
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
      created.delivery,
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

    return {
      lead: created,
      replayed: false,
      retryingExisting: false,
      wasStalePending: false,
      alreadyNotifiedTelegram: false,
    };
  });

  if (txResult.replayed) {
    return {
      ok: true,
      lead: txResult.lead,
      mode: txResult.lead.delivery === "bitrix" ? "bitrix" : "fallback",
      replayed: true,
    };
  }

  let savedLead = txResult.lead;
  let delivery: LeadDelivery = "local_only";
  let deliveryError: string | undefined;
  let mode: "bitrix" | "fallback" | "local_backup" = "fallback";

  try {
    const bitrixRes = await sendLeadToBitrix({
      name: savedLead.name,
      phone: savedLead.phone,
      message: savedLead.message,
      locale: savedLead.locale,
      source: savedLead.source,
      answers: savedLead.answers,
    });
    delivery = bitrixRes.mode === "bitrix" ? "bitrix" : "local_only";
    mode = bitrixRes.mode;
  } catch (error) {
    delivery = "bitrix_failed";
    mode = "local_backup";
    deliveryError =
      error instanceof Error ? error.message.slice(0, 240) : "bitrix_error";
    console.error("[leads:bitrix-delivery-failed-saved-locally]", error);
  }

  let telegramSentAt: string | null = null;
  if (
    !txResult.alreadyNotifiedTelegram &&
    (!txResult.retryingExisting || txResult.wasStalePending)
  ) {
    const answerLines = savedLead.answers
      ? Object.entries(savedLead.answers).map(([k, v]) => `• ${k}: ${v}`)
      : [];

    const sent = await notifyTelegramOptional(
      [
        `Новая заявка #${savedLead.id} (${savedLead.source})`,
        `Имя: ${savedLead.name}`,
        `Телефон: ${savedLead.phone}`,
        savedLead.message ? `Сообщение: ${savedLead.message}` : "",
        ...answerLines,
        delivery === "bitrix_failed"
          ? "Внимание: Bitrix24 временно недоступен, заявка сохранена в локальной админке."
          : "",
      ].filter(Boolean)
    );
    if (sent) {
      telegramSentAt = new Date().toISOString();
    }
  }

  savedLead = withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT * FROM leads WHERE id = ?")
      .get(savedLead.id) as LeadRow | undefined;
    if (!row) return savedLead;

    const nextUpdated = nextMonotonicIso(row.updated_at);
    db.prepare(
      `UPDATE leads
       SET delivery = ?,
           delivery_error = ?,
           telegram_notified_at = COALESCE(telegram_notified_at, ?),
           updated_at = ?
       WHERE id = ?`
    ).run(
      delivery,
      deliveryError ?? null,
      telegramSentAt,
      nextUpdated,
      savedLead.id
    );

    return rowToLead({
      ...row,
      delivery,
      delivery_error: deliveryError ?? null,
      updated_at: nextUpdated,
    });
  });

  return { ok: true, lead: savedLead, mode, replayed: false };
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
