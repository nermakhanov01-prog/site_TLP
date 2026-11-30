import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { getOrderById } from "@/lib/orders";
import { getCompanySettings } from "./company";
import { InvoiceError } from "./errors";
import {
  calcInvoiceTotals,
  legacyCurrencyToInvoiceCurrency,
  majorToMinor,
  MoneyError,
  type DiscountType,
  type InvoiceCurrency,
  type InvoiceTotals,
  type VatMode,
} from "./money";
import type { PaymentInput } from "./input";
import { assertInvoiceSchemaReady } from "./schema";
import { composeSnapshot } from "./snapshot";
import {
  MAX_PAYMENTS_PER_INVOICE,
  type CompanySettings,
  type Invoice,
  type InvoiceDisplayStatus,
  type InvoiceDraftInput,
  type InvoiceItem,
  type InvoiceListRow,
  type InvoiceLocale,
  type InvoicePayment,
  type InvoicePdfStatus,
  type InvoiceSnapshot,
  type InvoiceStatus,
  type PaymentMethod,
} from "./types";
import { todayInAlmaty } from "./validators";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/repository.ts is server-only");
}

type InvoiceRow = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  locale: InvoiceLocale;
  currency: InvoiceCurrency;
  order_id: string | null;
  duplicated_from_id: string | null;
  customer_name: string;
  customer_bin: string;
  customer_address: string;
  customer_phone: string;
  customer_email: string;
  customer_contact: string;
  issue_date: string | null;
  due_date: string | null;
  discount_type: DiscountType;
  discount_value: number;
  vat_mode: VatMode;
  vat_rate_bp: number;
  purpose: string;
  terms: string;
  note: string;
  subtotal_minor: number;
  discount_minor: number;
  vat_minor: number;
  total_minor: number;
  paid_minor: number;
  snapshot_json: string | null;
  pdf_status: InvoicePdfStatus;
  pdf_path: string | null;
  pdf_sha256: string | null;
  pdf_size: number | null;
  issued_at: string | null;
  cancelled_at: string | null;
  cancel_reason: string | null;
  created_at: string;
  updated_at: string;
};

type ItemRow = {
  position: number;
  product_id: string | null;
  name: string;
  description: string;
  unit: string;
  qty_milli: number;
  unit_price_minor: number;
  line_total_minor: number;
};

type PaymentRow = {
  id: string;
  invoice_id: string;
  amount_minor: number;
  paid_at: string;
  method: PaymentMethod;
  reference: string;
  note: string;
  created_at: string;
};

export function deriveDisplayStatus(
  status: InvoiceStatus,
  dueDate: string | null,
  today: string
): InvoiceDisplayStatus {
  if ((status === "issued" || status === "partially_paid") && dueDate && dueDate < today) {
    return "overdue";
  }
  return status;
}

function mapItems(rows: ItemRow[]): InvoiceItem[] {
  return rows.map((row) => ({
    position: row.position,
    productId: row.product_id,
    name: row.name,
    description: row.description,
    unit: row.unit,
    qtyMilli: row.qty_milli,
    unitPriceMinor: row.unit_price_minor,
    lineTotalMinor: row.line_total_minor,
  }));
}

function mapPayments(rows: PaymentRow[]): InvoicePayment[] {
  return rows.map((row) => ({
    id: row.id,
    invoiceId: row.invoice_id,
    amountMinor: row.amount_minor,
    paidAt: row.paid_at,
    method: row.method,
    reference: row.reference,
    note: row.note,
    createdAt: row.created_at,
  }));
}

function mapInvoice(row: InvoiceRow, items: ItemRow[], payments: PaymentRow[]): Invoice {
  const today = todayInAlmaty();
  return {
    id: row.id,
    number: row.number,
    status: row.status,
    displayStatus: deriveDisplayStatus(row.status, row.due_date, today),
    locale: row.locale,
    currency: row.currency,
    orderId: row.order_id,
    duplicatedFromId: row.duplicated_from_id,
    customer: {
      name: row.customer_name,
      binIin: row.customer_bin,
      address: row.customer_address,
      phone: row.customer_phone,
      email: row.customer_email,
      contact: row.customer_contact,
    },
    issueDate: row.issue_date,
    dueDate: row.due_date,
    discountType: row.discount_type,
    discountValue: row.discount_value,
    vatMode: row.vat_mode,
    vatRateBp: row.vat_rate_bp,
    purpose: row.purpose,
    terms: row.terms,
    note: row.note,
    subtotalMinor: row.subtotal_minor,
    discountMinor: row.discount_minor,
    vatMinor: row.vat_minor,
    totalMinor: row.total_minor,
    paidMinor: row.paid_minor,
    remainingMinor: Math.max(0, row.total_minor - row.paid_minor),
    items: mapItems(items),
    payments: mapPayments(payments),
    pdfStatus: row.pdf_status,
    pdfSha256: row.pdf_sha256,
    pdfSize: row.pdf_size,
    issuedAt: row.issued_at,
    cancelledAt: row.cancelled_at,
    cancelReason: row.cancel_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function loadInvoiceTx(db: Database.Database, id: string): Invoice | null {
  const row = db.prepare("SELECT * FROM invoices WHERE id = ?").get(id) as InvoiceRow | undefined;
  if (!row) return null;
  const items = db
    .prepare("SELECT * FROM invoice_items WHERE invoice_id = ? ORDER BY position ASC")
    .all(id) as ItemRow[];
  const payments = db
    .prepare("SELECT * FROM invoice_payments WHERE invoice_id = ? ORDER BY paid_at ASC, created_at ASC")
    .all(id) as PaymentRow[];
  return mapInvoice(row, items, payments);
}

export function getInvoice(id: string): Invoice | null {
  assertInvoiceSchemaReady();
  const db = getDb();
  return db.transaction(() => loadInvoiceTx(db, id))();
}

export function requireInvoice(id: string): Invoice {
  const invoice = getInvoice(id);
  if (!invoice) throw new InvoiceError("not_found", 404, "Счёт не найден");
  return invoice;
}

export function logInvoiceEvent(
  db: Database.Database,
  invoiceId: string,
  type: string,
  meta = ""
) {
  // Meta must never contain customer PII or bank details.
  db.prepare(
    "INSERT INTO invoice_events (invoice_id, type, meta, created_at) VALUES (?, ?, ?, ?)"
  ).run(invoiceId, type, meta.slice(0, 200), new Date().toISOString());
}

export function listInvoiceEvents(
  id: string
): Array<{ type: string; meta: string; createdAt: string }> {
  assertInvoiceSchemaReady();
  const rows = getDb()
    .prepare("SELECT type, meta, created_at FROM invoice_events WHERE invoice_id = ? ORDER BY id ASC LIMIT 500")
    .all(id) as Array<{ type: string; meta: string; created_at: string }>;
  return rows.map((r) => ({ type: r.type, meta: r.meta, createdAt: r.created_at }));
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

export function computeTotals(
  input: Pick<InvoiceDraftInput, "items" | "discountType" | "discountValue" | "vatMode">,
  company: CompanySettings
): InvoiceTotals {
  if (input.vatMode !== "none" && !company.vatPayer) {
    throw new InvoiceError(
      "invalid_request",
      400,
      "Компания не отмечена как плательщик НДС в настройках — выберите режим «без НДС»",
      { fields: ["vatMode"] }
    );
  }
  try {
    return calcInvoiceTotals({
      items: input.items,
      discountType: input.discountType,
      discountValue: input.discountValue,
      vatMode: input.vatMode,
      vatRateBp: company.vatRateBp,
    });
  } catch (error) {
    if (error instanceof MoneyError) {
      throw new InvoiceError(
        error.code === "limit_exceeded" ? "limit_exceeded" : "invalid_request",
        400,
        error.message,
        {
          fields: [
            error.code === "invalid_discount"
              ? "discountValue"
              : error.code === "invalid_vat"
                ? "vatMode"
                : "items",
          ],
        }
      );
    }
    throw error;
  }
}

function insertItems(
  db: Database.Database,
  invoiceId: string,
  items: InvoiceDraftInput["items"],
  totals: InvoiceTotals
) {
  const stmt = db.prepare(
    `INSERT INTO invoice_items
       (invoice_id, position, product_id, name, description, unit, qty_milli, unit_price_minor, line_total_minor)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );
  items.forEach((item, index) => {
    stmt.run(
      invoiceId,
      index + 1,
      item.productId,
      item.name,
      item.description,
      item.unit,
      item.qtyMilli,
      item.unitPriceMinor,
      totals.lineTotalsMinor[index]
    );
  });
}

// ---------------------------------------------------------------------------
// Draft CRUD
// ---------------------------------------------------------------------------

function companyFromDb(): CompanySettings {
  return getCompanySettings();
}

export function createDraft(input: InvoiceDraftInput): Invoice {
  assertInvoiceSchemaReady();
  const company = companyFromDb();
  const totals = computeTotals(input, company);
  const id = randomUUID();
  const now = new Date().toISOString();

  return withImmediateTransaction((db) => {
    db.prepare(
      `INSERT INTO invoices (
         id, status, locale, currency, order_id, duplicated_from_id,
         customer_name, customer_bin, customer_address, customer_phone, customer_email, customer_contact,
         due_date, discount_type, discount_value, vat_mode, vat_rate_bp,
         purpose, terms, note,
         subtotal_minor, discount_minor, vat_minor, total_minor, created_at, updated_at
       ) VALUES (?, 'draft', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      id,
      input.locale,
      input.currency,
      input.orderId,
      null,
      input.customer.name,
      input.customer.binIin,
      input.customer.address,
      input.customer.phone,
      input.customer.email,
      input.customer.contact,
      input.dueDate,
      input.discountType,
      input.discountValue,
      input.vatMode,
      totals.vatRateBp,
      input.purpose,
      input.terms,
      input.note,
      totals.subtotalMinor,
      totals.discountMinor,
      totals.vatMinor,
      totals.totalMinor,
      now,
      now
    );
    insertItems(db, id, input.items, totals);
    logInvoiceEvent(db, id, "draft_created");
    return loadInvoiceTx(db, id) as Invoice;
  });
}

export function updateDraft(
  id: string,
  input: InvoiceDraftInput,
  options?: { ifUpdatedAt?: string }
): Invoice {
  assertInvoiceSchemaReady();
  const company = companyFromDb();
  const totals = computeTotals(input, company);

  return withImmediateTransaction((db) => {
    const current = db
      .prepare("SELECT status, updated_at FROM invoices WHERE id = ?")
      .get(id) as { status: InvoiceStatus; updated_at: string } | undefined;
    if (!current) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (current.status !== "draft") {
      throw new InvoiceError(
        "conflict",
        409,
        "Выставленный счёт нельзя изменить. Создайте копию и внесите правки в ней."
      );
    }
    if (options?.ifUpdatedAt && options.ifUpdatedAt !== current.updated_at) {
      throw new InvoiceError(
        "conflict",
        409,
        "Черновик был изменён в другом окне. Обновите страницу."
      );
    }

    const nextUpdated = new Date().toISOString();
    db.prepare(
      `UPDATE invoices SET
         locale = ?, currency = ?, order_id = ?,
         customer_name = ?, customer_bin = ?, customer_address = ?, customer_phone = ?,
         customer_email = ?, customer_contact = ?,
         due_date = ?, discount_type = ?, discount_value = ?, vat_mode = ?, vat_rate_bp = ?,
         purpose = ?, terms = ?, note = ?,
         subtotal_minor = ?, discount_minor = ?, vat_minor = ?, total_minor = ?, updated_at = ?
       WHERE id = ? AND status = 'draft'`
    ).run(
      input.locale,
      input.currency,
      input.orderId,
      input.customer.name,
      input.customer.binIin,
      input.customer.address,
      input.customer.phone,
      input.customer.email,
      input.customer.contact,
      input.dueDate,
      input.discountType,
      input.discountValue,
      input.vatMode,
      totals.vatRateBp,
      input.purpose,
      input.terms,
      input.note,
      totals.subtotalMinor,
      totals.discountMinor,
      totals.vatMinor,
      totals.totalMinor,
      nextUpdated,
      id
    );
    db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(id);
    insertItems(db, id, input.items, totals);
    logInvoiceEvent(db, id, "draft_updated");
    return loadInvoiceTx(db, id) as Invoice;
  });
}

export function deleteDraft(id: string): void {
  assertInvoiceSchemaReady();
  withImmediateTransaction((db) => {
    const row = db.prepare("SELECT status FROM invoices WHERE id = ?").get(id) as
      | { status: InvoiceStatus }
      | undefined;
    if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (row.status !== "draft") {
      throw new InvoiceError(
        "conflict",
        409,
        "Выставленный счёт удалить нельзя — его можно только аннулировать."
      );
    }
    db.prepare("DELETE FROM invoices WHERE id = ? AND status = 'draft'").run(id);
    logInvoiceEvent(db, id, "draft_deleted");
  });
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export type InvoiceListParams = {
  q?: string;
  status?: InvoiceStatus | "overdue";
  orderId?: string;
  limit?: number;
  offset?: number;
};

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (m) => `\\${m}`);
}

export function listInvoices(params: InvoiceListParams = {}): {
  rows: InvoiceListRow[];
  total: number;
} {
  assertInvoiceSchemaReady();
  const db = getDb();
  const where: string[] = [];
  const values: Array<string | number> = [];
  const today = todayInAlmaty();

  if (params.q) {
    const like = `%${escapeLike(params.q.trim().slice(0, 100))}%`;
    where.push("(i.number LIKE ? ESCAPE '\\' OR i.customer_name LIKE ? ESCAPE '\\')");
    values.push(like, like);
  }
  if (params.status === "overdue") {
    where.push("i.status IN ('issued', 'partially_paid') AND i.due_date IS NOT NULL AND i.due_date < ?");
    values.push(today);
  } else if (params.status) {
    where.push("i.status = ?");
    values.push(params.status);
  }
  if (params.orderId) {
    where.push("i.order_id = ?");
    values.push(params.orderId);
  }

  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(Math.max(params.limit ?? 50, 1), 200);
  const offset = Math.max(params.offset ?? 0, 0);

  return db.transaction(() => {
    const total = (
      db.prepare(`SELECT COUNT(*) AS c FROM invoices i ${whereSql}`).get(...values) as { c: number }
    ).c;
    const rows = db
      .prepare(
        `SELECT i.id, i.number, i.status, i.currency, i.order_id, i.issue_date, i.due_date,
                i.total_minor, i.paid_minor, i.pdf_status, i.created_at, i.updated_at, i.customer_name,
                (SELECT COUNT(*) FROM invoice_items it WHERE it.invoice_id = i.id) AS items_count
         FROM invoices i ${whereSql}
         ORDER BY i.created_at DESC, i.id DESC
         LIMIT ? OFFSET ?`
      )
      .all(...values, limit, offset) as Array<{
      id: string;
      number: string | null;
      status: InvoiceStatus;
      currency: InvoiceCurrency;
      order_id: string | null;
      issue_date: string | null;
      due_date: string | null;
      total_minor: number;
      paid_minor: number;
      pdf_status: InvoicePdfStatus;
      created_at: string;
      updated_at: string;
      customer_name: string;
      items_count: number;
    }>;
    return {
      total,
      rows: rows.map(
        (row): InvoiceListRow => ({
          id: row.id,
          number: row.number,
          status: row.status,
          displayStatus: deriveDisplayStatus(row.status, row.due_date, today),
          currency: row.currency,
          orderId: row.order_id,
          issueDate: row.issue_date,
          dueDate: row.due_date,
          totalMinor: row.total_minor,
          paidMinor: row.paid_minor,
          remainingMinor: Math.max(0, row.total_minor - row.paid_minor),
          pdfStatus: row.pdf_status,
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          customerName: row.customer_name,
          itemsCount: row.items_count,
        })
      ),
    };
  })();
}

export function countInvoicesByOrder(orderIds: string[]): Record<string, number> {
  assertInvoiceSchemaReady();
  const unique = [...new Set(orderIds)].slice(0, 200);
  if (unique.length === 0) return {};
  const rows = getDb()
    .prepare(
      `SELECT order_id, COUNT(*) AS c FROM invoices
       WHERE order_id IN (${unique.map(() => "?").join(",")}) AND status != 'cancelled'
       GROUP BY order_id`
    )
    .all(...unique) as Array<{ order_id: string; c: number }>;
  return Object.fromEntries(rows.map((r) => [r.order_id, r.c]));
}

// ---------------------------------------------------------------------------
// Duplicate / from order
// ---------------------------------------------------------------------------

export function duplicateInvoice(id: string): Invoice {
  assertInvoiceSchemaReady();
  const source = requireInvoice(id);
  const company = companyFromDb();

  // Items are copied from the invoice's own rows (never re-read from the catalog), and rows
  // of a non-draft invoice are immutable (DB triggers), so the copy reflects what was issued.
  const items: InvoiceDraftInput["items"] = source.items.map((item) => ({
    productId: item.productId,
    name: item.name,
    description: item.description,
    unit: item.unit,
    qtyMilli: item.qtyMilli,
    unitPriceMinor: item.unitPriceMinor,
  }));

  const vatMode: VatMode =
    source.vatMode !== "none" && !company.vatPayer ? "none" : source.vatMode;

  const input: InvoiceDraftInput = {
    locale: source.locale,
    currency: source.currency,
    orderId: null,
    customer: { ...source.customer },
    dueDate: null,
    discountType: source.discountType,
    discountValue: source.discountValue,
    vatMode,
    purpose: source.purpose,
    terms: source.terms,
    note: source.note,
    items,
  };
  const totals = computeTotals(input, company);
  const newId = randomUUID();
  const now = new Date().toISOString();

  return withImmediateTransaction((db) => {
    db.prepare(
      `INSERT INTO invoices (
         id, status, locale, currency, order_id, duplicated_from_id,
         customer_name, customer_bin, customer_address, customer_phone, customer_email, customer_contact,
         due_date, discount_type, discount_value, vat_mode, vat_rate_bp,
         purpose, terms, note,
         subtotal_minor, discount_minor, vat_minor, total_minor, created_at, updated_at
       ) VALUES (?, 'draft', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      newId,
      input.locale,
      input.currency,
      source.id,
      input.customer.name,
      input.customer.binIin,
      input.customer.address,
      input.customer.phone,
      input.customer.email,
      input.customer.contact,
      input.discountType,
      input.discountValue,
      input.vatMode,
      totals.vatRateBp,
      input.purpose,
      input.terms,
      input.note,
      totals.subtotalMinor,
      totals.discountMinor,
      totals.vatMinor,
      totals.totalMinor,
      now,
      now
    );
    insertItems(db, newId, input.items, totals);
    logInvoiceEvent(db, newId, "draft_duplicated", `from:${source.number ?? "draft"}`);
    return loadInvoiceTx(db, newId) as Invoice;
  });
}

export async function createDraftsFromOrder(
  orderId: string,
  locale: InvoiceLocale = "ru"
): Promise<Invoice[]> {
  assertInvoiceSchemaReady();
  const order = await getOrderById(orderId);
  if (!order) throw new InvoiceError("not_found", 404, "Заказ не найден");
  if (order.status === "cancelled") {
    throw new InvoiceError("conflict", 409, "Для отменённого заказа счёт не выставляется");
  }
  if (order.items.length === 0) {
    throw new InvoiceError("conflict", 409, "В заказе нет позиций");
  }

  const company = companyFromDb();
  const db = getDb();
  const productIds = [...new Set(order.items.map((i) => i.productId))];
  const typeRows = productIds.length
    ? (db
        .prepare(`SELECT id, type FROM products WHERE id IN (${productIds.map(() => "?").join(",")})`)
        .all(...productIds) as Array<{ id: string; type: string }>)
    : [];
  const typeById = new Map(typeRows.map((r) => [r.id, r.type]));

  // Mixed-currency orders are split: one draft per currency, never silently converted.
  const groups = new Map<InvoiceCurrency, InvoiceDraftInput["items"]>();
  for (const item of order.items) {
    const currency = legacyCurrencyToInvoiceCurrency(item.currency);
    if (!currency) {
      throw new InvoiceError(
        "conflict",
        409,
        "В заказе есть позиция с неподдерживаемой валютой"
      );
    }
    let priceMinor: number;
    try {
      priceMinor = majorToMinor(item.price);
    } catch {
      throw new InvoiceError("conflict", 409, "В заказе некорректная цена позиции");
    }
    const list = groups.get(currency) ?? [];
    list.push({
      productId: item.productId,
      name: item.title.slice(0, 300),
      description: "",
      unit:
        typeById.get(item.productId) === "product"
          ? locale === "kk"
            ? "дана"
            : "шт."
          : locale === "kk"
            ? "қызмет"
            : "услуга",
      qtyMilli: item.qty * 1000,
      unitPriceMinor: priceMinor,
    });
    groups.set(currency, list);
  }

  const created: Invoice[] = [];
  for (const [currency, items] of groups) {
    const input: InvoiceDraftInput = {
      locale,
      currency,
      orderId: order.id,
      customer: {
        name: order.customerName.slice(0, 200),
        binIin: "",
        address: "",
        phone: order.customerPhone.slice(0, 40),
        email: "",
        contact: "",
      },
      dueDate: null,
      discountType: "none",
      discountValue: 0,
      vatMode: "none",
      purpose: company.defaultPurpose,
      terms: company.defaultTerms,
      note: "",
      items,
    };
    created.push(createDraft(input));
  }
  return created;
}

// ---------------------------------------------------------------------------
// Payments and cancellation
// ---------------------------------------------------------------------------

function computePaymentRequestHash(invoiceId: string, input: PaymentInput): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        invoiceId,
        input.amountMinor,
        input.paidAt,
        input.method,
        input.reference,
        input.note,
      ]),
      "utf8"
    )
    .digest("hex");
}

export type RecordPaymentResult = {
  invoice: Invoice;
  replayed: boolean;
};

/**
 * Atomically verifies idempotency key + parameter hash, checks payable status and remaining balance,
 * appends the immutable payment row, and updates invoice totals within a single IMMEDIATE transaction.
 */
export function recordPayment(id: string, input: PaymentInput): RecordPaymentResult {
  assertInvoiceSchemaReady();
  const idempotencyKey = input.idempotencyKey?.trim() || null;
  const requestHash = computePaymentRequestHash(id, input);

  return withImmediateTransaction((db) => {
    const row = db
      .prepare(
        "SELECT status, total_minor, paid_minor, issue_date, updated_at FROM invoices WHERE id = ?"
      )
      .get(id) as
      | {
          status: InvoiceStatus;
          total_minor: number;
          paid_minor: number;
          issue_date: string | null;
          updated_at: string;
        }
      | undefined;
    if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");

    if (idempotencyKey) {
      const existing = db
        .prepare(
          `SELECT id, request_hash
           FROM invoice_payments
           WHERE invoice_id = ? AND idempotency_key = ?`
        )
        .get(id, idempotencyKey) as
        | { id: string; request_hash: string | null }
        | undefined;
      if (existing) {
        if (existing.request_hash !== requestHash) {
          throw new InvoiceError(
            "conflict",
            409,
            "Ключ идемпотентности уже использован с другими параметрами оплаты",
            { fields: ["idempotencyKey"] }
          );
        }
        return { invoice: loadInvoiceTx(db, id) as Invoice, replayed: true };
      }
    }

    const today = todayInAlmaty();
    if (input.paidAt > today) {
      throw new InvoiceError("invalid_request", 400, "Дата оплаты не может быть в будущем", {
        fields: ["paidAt"],
      });
    }

    if (row.status !== "issued" && row.status !== "partially_paid") {
      throw new InvoiceError(
        "conflict",
        409,
        row.status === "paid"
          ? "Счёт уже оплачен полностью"
          : row.status === "cancelled"
            ? "Счёт аннулирован — оплату внести нельзя"
            : "Оплата вносится только по выставленному счёту"
      );
    }
    if (row.issue_date && input.paidAt < row.issue_date) {
      throw new InvoiceError("invalid_request", 400, "Дата оплаты раньше даты выставления счёта", {
        fields: ["paidAt"],
      });
    }
    const count = (
      db.prepare("SELECT COUNT(*) AS c FROM invoice_payments WHERE invoice_id = ?").get(id) as {
        c: number;
      }
    ).c;
    if (count >= MAX_PAYMENTS_PER_INVOICE) {
      throw new InvoiceError("limit_exceeded", 400, "Достигнут лимит платежей по счёту");
    }
    const remaining = row.total_minor - row.paid_minor;
    if (input.amountMinor > remaining) {
      throw new InvoiceError(
        "invalid_request",
        400,
        "Сумма оплаты превышает остаток по счёту",
        { fields: ["amountMinor"] }
      );
    }

    const now = nextMonotonicIso(row.updated_at);
    db.prepare(
      `INSERT INTO invoice_payments (
         id, invoice_id, amount_minor, paid_at, method, reference, note,
         idempotency_key, request_hash, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      randomUUID(),
      id,
      input.amountMinor,
      input.paidAt,
      input.method,
      input.reference,
      input.note,
      idempotencyKey,
      idempotencyKey ? requestHash : null,
      now
    );

    const paid = row.paid_minor + input.amountMinor;
    const nextStatus: InvoiceStatus = paid >= row.total_minor ? "paid" : "partially_paid";
    db.prepare("UPDATE invoices SET paid_minor = ?, status = ?, updated_at = ? WHERE id = ?").run(
      paid,
      nextStatus,
      now,
      id
    );
    logInvoiceEvent(db, id, "payment_added", `${input.amountMinor}`);
    return { invoice: loadInvoiceTx(db, id) as Invoice, replayed: false };
  });
}

export function addPayment(id: string, input: PaymentInput): Invoice {
  return recordPayment(id, input).invoice;
}

export function cancelInvoice(id: string, reason: string): Invoice {
  assertInvoiceSchemaReady();
  return withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT status, paid_minor FROM invoices WHERE id = ?")
      .get(id) as { status: InvoiceStatus; paid_minor: number } | undefined;
    if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (row.status === "cancelled") {
      return loadInvoiceTx(db, id) as Invoice; // idempotent
    }
    if (row.status === "draft") {
      throw new InvoiceError(
        "conflict",
        409,
        "Черновик не аннулируется — удалите его. Номер ещё не присвоен."
      );
    }
    if (row.paid_minor > 0) {
      throw new InvoiceError(
        "conflict",
        409,
        "По счёту есть оплаты. Аннулирование оплаченного счёта выполняется отдельной процедурой (не реализована)."
      );
    }
    const now = new Date().toISOString();
    db.prepare(
      "UPDATE invoices SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?"
    ).run(now, reason, now, id);
    logInvoiceEvent(db, id, "cancelled");
    return loadInvoiceTx(db, id) as Invoice;
  });
}

// ---------------------------------------------------------------------------
// PDF source data (draft -> live, otherwise -> immutable snapshot)
// ---------------------------------------------------------------------------

export function getInvoiceSnapshotForPdf(id: string): {
  snapshot: InvoiceSnapshot;
  isDraft: boolean;
} {
  assertInvoiceSchemaReady();
  const db = getDb();
  const row = db
    .prepare("SELECT status, snapshot_json FROM invoices WHERE id = ?")
    .get(id) as { status: InvoiceStatus; snapshot_json: string | null } | undefined;
  if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");

  if (row.status !== "draft") {
    if (!row.snapshot_json) {
      throw new InvoiceError("integrity_failed", 500, "У выставленного счёта отсутствует снимок данных");
    }
    let parsed: InvoiceSnapshot;
    try {
      parsed = JSON.parse(row.snapshot_json) as InvoiceSnapshot;
    } catch {
      throw new InvoiceError("integrity_failed", 500, "Снимок счёта повреждён");
    }
    if (parsed.version !== 1) {
      throw new InvoiceError("integrity_failed", 500, "Неподдерживаемая версия снимка счёта");
    }
    return { snapshot: parsed, isDraft: false };
  }

  const invoice = requireInvoice(id);
  const company = companyFromDb();
  let totals: InvoiceTotals;
  try {
    totals = computeTotals(
      {
        items: invoice.items,
        discountType: invoice.discountType,
        discountValue: invoice.discountValue,
        vatMode: invoice.vatMode,
      },
      company
    );
  } catch {
    // Settings changed since the draft was saved: preview with stored totals.
    totals = {
      lineTotalsMinor: invoice.items.map((i) => i.lineTotalMinor),
      subtotalMinor: invoice.subtotalMinor,
      discountMinor: invoice.discountMinor,
      netMinor: invoice.subtotalMinor - invoice.discountMinor,
      vatMode: invoice.vatMode,
      vatRateBp: invoice.vatRateBp,
      vatMinor: invoice.vatMinor,
      amountExVatMinor: invoice.totalMinor - (invoice.vatMode === "added" ? 0 : invoice.vatMinor),
      totalMinor: invoice.totalMinor,
    };
  }
  const snapshot = composeSnapshot({
    number: null,
    issueDate: null,
    dueDate: invoice.dueDate,
    issuedAt: null,
    locale: invoice.locale,
    currency: invoice.currency,
    company,
    customer: invoice.customer,
    items: invoice.items,
    discountType: invoice.discountType,
    discountValue: invoice.discountValue,
    vatMode: invoice.vatMode,
    totals,
    purpose: invoice.purpose,
    terms: invoice.terms,
    note: invoice.note,
  });
  return { snapshot, isDraft: true };
}
