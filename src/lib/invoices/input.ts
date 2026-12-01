import { isValidIdempotencyKey } from "@/lib/id";
import { getBusinessPhoneErrorMessage } from "@/lib/phone";
import { InvoiceError } from "./errors";
import {
  isInvoiceCurrency,
  MAX_QTY_MILLI,
  MAX_RATE_BP,
  MAX_UNIT_PRICE_MINOR,
  type DiscountType,
  type VatMode,
} from "./money";
import { safeText } from "./text";
import {
  MAX_ADJUSTMENT_REASON_CHARS,
  MAX_CANCEL_REASON_CHARS,
  MAX_INVOICE_ITEMS,
  MAX_ITEM_DESCRIPTION_CHARS,
  MAX_ITEM_NAME_CHARS,
  MAX_ITEM_UNIT_CHARS,
  MAX_NOTE_CHARS,
  MAX_PAYMENT_NOTE_CHARS,
  MAX_PAYMENT_REFERENCE_CHARS,
  MAX_PURPOSE_CHARS,
  MAX_TERMS_CHARS,
  type InvoiceDraftInput,
  type PaymentAdjustmentKind,
  type PaymentMethod,
} from "./types";
import {
  validateBinIin,
  validateEmail,
  validateIsoDate,
  validatePhoneLoose,
} from "./validators";

const ENTITY_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

function isPlain(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
}

function bad(field: string, message: string): never {
  throw new InvoiceError("invalid_request", 400, message, { fields: [field] });
}

function assertKeys(
  raw: Record<string, unknown>,
  allowed: readonly string[],
  context: string
) {
  const set = new Set(allowed);
  for (const key of Object.keys(raw)) {
    if (!set.has(key)) {
      throw new InvoiceError(
        "invalid_request",
        400,
        `Недопустимое поле «${key}» в ${context}`,
        { fields: [key] }
      );
    }
  }
}

function safeInt(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    bad(field, `Поле «${field}» должно быть целым числом от ${min} до ${max}`);
  }
  return value;
}

export function parseEntityId(raw: unknown, field: string): string {
  if (typeof raw !== "string" || !ENTITY_ID_RE.test(raw)) {
    bad(field, `Некорректный идентификатор «${field}»`);
  }
  return raw;
}

export function parseDraftInput(raw: unknown): InvoiceDraftInput {
  if (!isPlain(raw)) {
    throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
  }
  assertKeys(
    raw,
    [
      "locale",
      "currency",
      "orderId",
      "customer",
      "dueDate",
      "discountType",
      "discountValue",
      "vatMode",
      "purpose",
      "terms",
      "note",
      "items",
    ],
    "счёте"
  );

  const locale = raw.locale ?? "ru";
  if (locale !== "ru" && locale !== "kk") bad("locale", "Язык счёта: ru или kk");

  if (!isInvoiceCurrency(raw.currency)) bad("currency", "Валюта: KZT, USD или RUB");

  let orderId: string | null = null;
  if (raw.orderId !== undefined && raw.orderId !== null && raw.orderId !== "") {
    orderId = parseEntityId(raw.orderId, "orderId");
  }

  if (!isPlain(raw.customer)) bad("customer", "Не указан покупатель");
  assertKeys(
    raw.customer,
    ["name", "binIin", "address", "phone", "email", "contact"],
    "покупателе"
  );
  const customerName = safeText(raw.customer.name, "customer.name", 200);
  const binIin = safeText(raw.customer.binIin, "customer.binIin", 20).replace(/[\s-]/g, "");
  if (binIin && !validateBinIin(binIin)) bad("customer.binIin", "БИН/ИИН покупателя указан неверно");
  const email = safeText(raw.customer.email, "customer.email", 254);
  if (email && !validateEmail(email)) bad("customer.email", "Некорректный e-mail покупателя");
  const phone = safeText(raw.customer.phone, "customer.phone", 40);
  if (phone && !validatePhoneLoose(phone)) {
    bad("customer.phone", getBusinessPhoneErrorMessage("ru"));
  }

  let dueDate: string | null = null;
  if (raw.dueDate !== undefined && raw.dueDate !== null && raw.dueDate !== "") {
    if (typeof raw.dueDate !== "string" || !validateIsoDate(raw.dueDate)) {
      bad("dueDate", "Срок оплаты должен быть датой формата ГГГГ-ММ-ДД");
    }
    dueDate = raw.dueDate;
  }

  const discountType = (raw.discountType ?? "none") as DiscountType;
  if (discountType !== "none" && discountType !== "percent" && discountType !== "fixed") {
    bad("discountType", "Тип скидки: none, percent или fixed");
  }
  const discountValue =
    discountType === "none"
      ? 0
      : safeInt(
          raw.discountValue,
          "discountValue",
          0,
          discountType === "percent" ? MAX_RATE_BP : MAX_UNIT_PRICE_MINOR
        );

  const vatMode = (raw.vatMode ?? "none") as VatMode;
  if (vatMode !== "none" && vatMode !== "included" && vatMode !== "added") {
    bad("vatMode", "Режим НДС: none, included или added");
  }

  if (!Array.isArray(raw.items) || raw.items.length === 0) {
    bad("items", "Добавьте хотя бы одну позицию");
  }
  if (raw.items.length > MAX_INVOICE_ITEMS) {
    throw new InvoiceError(
      "limit_exceeded",
      400,
      `Максимум позиций в счёте — ${MAX_INVOICE_ITEMS}`,
      { fields: ["items"] }
    );
  }

  const items = raw.items.map((entry, index) => {
    const label = `items[${index}]`;
    if (!isPlain(entry)) bad(label, "Некорректная позиция");
    assertKeys(
      entry,
      ["productId", "name", "description", "unit", "qtyMilli", "unitPriceMinor"],
      "позиции"
    );
    const name = safeText(entry.name, `${label}.name`, MAX_ITEM_NAME_CHARS, { required: true });
    let productId: string | null = null;
    if (entry.productId !== undefined && entry.productId !== null && entry.productId !== "") {
      productId = parseEntityId(entry.productId, `${label}.productId`);
    }
    return {
      productId,
      name,
      description: safeText(entry.description, `${label}.description`, MAX_ITEM_DESCRIPTION_CHARS),
      unit: safeText(entry.unit, `${label}.unit`, MAX_ITEM_UNIT_CHARS),
      qtyMilli: safeInt(entry.qtyMilli, `${label}.qtyMilli`, 1, MAX_QTY_MILLI),
      unitPriceMinor: safeInt(entry.unitPriceMinor, `${label}.unitPriceMinor`, 0, MAX_UNIT_PRICE_MINOR),
    };
  });

  return {
    locale,
    currency: raw.currency,
    orderId,
    customer: {
      name: customerName,
      binIin,
      address: safeText(raw.customer.address, "customer.address", 300),
      phone,
      email,
      contact: safeText(raw.customer.contact, "customer.contact", 120),
    },
    dueDate,
    discountType,
    discountValue,
    vatMode,
    purpose: safeText(raw.purpose, "purpose", MAX_PURPOSE_CHARS),
    terms: safeText(raw.terms, "terms", MAX_TERMS_CHARS),
    note: safeText(raw.note, "note", MAX_NOTE_CHARS),
    items,
  };
}

export function parseIdempotencyKey(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    bad("idempotencyKey", "Некорректный ключ идемпотентности (Idempotency-Key)");
  }
  const trimmed = raw.trim();
  if (!isValidIdempotencyKey(trimmed)) {
    bad(
      "idempotencyKey",
      "Ключ идемпотентности (Idempotency-Key) должен содержать 8–128 допустимых символов"
    );
  }
  return trimmed;
}

export type PaymentInput = {
  amountMinor: number;
  paidAt: string;
  method: PaymentMethod;
  reference: string;
  note: string;
  idempotencyKey?: string;
};

export function parsePaymentInput(raw: unknown): PaymentInput {
  if (!isPlain(raw)) {
    throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
  }
  assertKeys(
    raw,
    ["amountMinor", "paidAt", "method", "reference", "note", "idempotencyKey"],
    "оплате"
  );
  const amountMinor = safeInt(raw.amountMinor, "amountMinor", 1, MAX_UNIT_PRICE_MINOR);
  if (typeof raw.paidAt !== "string" || !validateIsoDate(raw.paidAt)) {
    bad("paidAt", "Дата оплаты должна быть в формате ГГГГ-ММ-ДД");
  }
  const method = raw.method ?? "bank_transfer";
  if (
    method !== "bank_transfer" &&
    method !== "cash" &&
    method !== "card" &&
    method !== "other"
  ) {
    bad("method", "Способ оплаты: bank_transfer, cash, card или other");
  }
  const idempotencyKey =
    raw.idempotencyKey !== undefined && raw.idempotencyKey !== null
      ? parseIdempotencyKey(raw.idempotencyKey)
      : undefined;
  return {
    amountMinor,
    paidAt: raw.paidAt,
    method,
    reference: safeText(raw.reference, "reference", MAX_PAYMENT_REFERENCE_CHARS),
    note: safeText(raw.note, "note", MAX_PAYMENT_NOTE_CHARS),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}

export function parseCancelInput(raw: unknown): { reason: string } {
  if (!isPlain(raw)) {
    throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
  }
  assertKeys(raw, ["reason", "ifUpdatedAt"], "аннулировании");
  return {
    reason: safeText(raw.reason, "reason", MAX_CANCEL_REASON_CHARS, { required: true }),
  };
}

export type PaymentAdjustmentInput = {
  originalPaymentId: string;
  kind: PaymentAdjustmentKind;
  amountMinor: number;
  adjustedAt: string;
  reason: string;
  idempotencyKey?: string;
};

export function parsePaymentAdjustmentInput(raw: unknown): PaymentAdjustmentInput {
  if (!isPlain(raw)) {
    throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
  }
  assertKeys(
    raw,
    [
      "originalPaymentId",
      "kind",
      "amountMinor",
      "adjustedAt",
      "reason",
      "idempotencyKey",
      "ifUpdatedAt",
    ],
    "возврате/сторнировании"
  );
  const originalPaymentId = parseEntityId(raw.originalPaymentId, "originalPaymentId");
  const kind = raw.kind;
  if (kind !== "refund" && kind !== "storno") {
    bad("kind", "Тип корректировки: refund (возврат) или storno (сторнирование)");
  }
  const amountMinor = safeInt(raw.amountMinor, "amountMinor", 1, MAX_UNIT_PRICE_MINOR);
  if (typeof raw.adjustedAt !== "string" || !validateIsoDate(raw.adjustedAt)) {
    bad("adjustedAt", "Дата корректировки должна быть в формате ГГГГ-ММ-ДД");
  }
  const reason = safeText(raw.reason, "reason", MAX_ADJUSTMENT_REASON_CHARS, {
    required: true,
  });
  const idempotencyKey =
    raw.idempotencyKey !== undefined && raw.idempotencyKey !== null
      ? parseIdempotencyKey(raw.idempotencyKey)
      : undefined;

  return {
    originalPaymentId,
    kind,
    amountMinor,
    adjustedAt: raw.adjustedAt,
    reason,
    ...(idempotencyKey ? { idempotencyKey } : {}),
  };
}
