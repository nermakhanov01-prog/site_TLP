import type Database from "better-sqlite3";
import { pdfEngine } from "@/core/pdf";
import { getDb, withImmediateTransaction } from "@/lib/db";
import { getCompanySettings, missingCompanyFields } from "./company";
import { InvoiceError } from "./errors";
import {
  computeTotals,
  loadInvoiceTx,
  logInvoiceEvent,
  requireInvoice,
} from "./repository";
import { assertInvoiceSchemaReady } from "./schema";
import { composeSnapshot } from "./snapshot";
import { deleteStoredPdf, readInvoicePdf, saveInvoicePdf } from "./storage";
import type { Invoice, InvoiceStatus } from "./types";
import { addDaysIso, todayInAlmaty } from "./validators";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/issue.ts is server-only");
}

export function formatInvoiceNumber(prefix: string, year: number, seq: number): string {
  return `${prefix}-${year}-${String(seq).padStart(4, "0")}`;
}

/**
 * Atomically takes the next sequence number for `year`.
 * Must be called inside an IMMEDIATE transaction: a rollback also rolls the counter back,
 * so a number is consumed only when the invoice is actually issued (drafts never consume).
 */
export function reserveNextSequence(db: Database.Database, year: number): number {
  const row = db
    .prepare(
      `INSERT INTO invoice_number_counters (year, last_seq) VALUES (?, 1)
       ON CONFLICT(year) DO UPDATE SET last_seq = last_seq + 1
       RETURNING last_seq`
    )
    .get(year) as { last_seq: number };
  return row.last_seq;
}

/** Phase 1: validate, calculate, assign the number and freeze the snapshot — one transaction. */
export function freezeAndNumber(
  id: string,
  now: Date = new Date()
): { invoice: Invoice; alreadyIssued: boolean } {
  assertInvoiceSchemaReady();
  return withImmediateTransaction((db) => {
    const current = db.prepare("SELECT status FROM invoices WHERE id = ?").get(id) as
      | { status: InvoiceStatus }
      | undefined;
    if (!current) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (current.status !== "draft") {
      // Idempotent: a repeated click / retry returns the already issued invoice.
      return { invoice: loadInvoiceTx(db, id) as Invoice, alreadyIssued: true };
    }

    const invoice = loadInvoiceTx(db, id) as Invoice;
    const company = getCompanySettings();

    const missing = missingCompanyFields(company);
    if (missing.length > 0) {
      throw new InvoiceError(
        "company_incomplete",
        422,
        "Заполните реквизиты компании в настройках перед выставлением счёта.",
        { fields: missing }
      );
    }
    if (!invoice.customer.name.trim()) {
      throw new InvoiceError("invalid_request", 400, "Укажите покупателя", {
        fields: ["customer.name"],
      });
    }
    if (invoice.items.length === 0) {
      throw new InvoiceError("invalid_request", 400, "Добавьте хотя бы одну позицию", {
        fields: ["items"],
      });
    }

    const totals = computeTotals(
      {
        items: invoice.items,
        discountType: invoice.discountType,
        discountValue: invoice.discountValue,
        vatMode: invoice.vatMode,
      },
      company
    );
    if (totals.totalMinor <= 0) {
      throw new InvoiceError("invalid_request", 400, "Сумма счёта должна быть больше нуля", {
        fields: ["items"],
      });
    }

    const issueDate = todayInAlmaty(now);
    const dueDate = invoice.dueDate ?? addDaysIso(issueDate, company.defaultDueDays);
    if (dueDate < issueDate) {
      throw new InvoiceError(
        "invalid_request",
        400,
        "Срок оплаты не может быть раньше даты выставления",
        { fields: ["dueDate"] }
      );
    }

    const year = Number(issueDate.slice(0, 4));
    const seq = reserveNextSequence(db, year);
    const number = formatInvoiceNumber(company.invoicePrefix, year, seq);
    const issuedAt = now.toISOString();

    const snapshot = composeSnapshot({
      number,
      issueDate,
      dueDate,
      issuedAt,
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

    const info = db
      .prepare(
        `UPDATE invoices SET
           number = ?, number_year = ?, number_seq = ?, status = 'issued',
           issue_date = ?, due_date = ?, vat_rate_bp = ?,
           subtotal_minor = ?, discount_minor = ?, vat_minor = ?, total_minor = ?,
           snapshot_json = ?, pdf_status = 'pending', issued_at = ?, updated_at = ?
         WHERE id = ? AND status = 'draft'`
      )
      .run(
        number,
        year,
        seq,
        issueDate,
        dueDate,
        totals.vatRateBp,
        totals.subtotalMinor,
        totals.discountMinor,
        totals.vatMinor,
        totals.totalMinor,
        JSON.stringify(snapshot),
        issuedAt,
        issuedAt,
        id
      );
    if (info.changes !== 1) {
      throw new InvoiceError("conflict", 409, "Счёт уже обрабатывается");
    }
    logInvoiceEvent(db, id, "issued", number);
    return { invoice: loadInvoiceTx(db, id) as Invoice, alreadyIssued: false };
  });
}

type PdfRow = {
  status: InvoiceStatus;
  number: string | null;
  number_year: number | null;
  pdf_status: "none" | "pending" | "ready" | "failed";
  pdf_path: string | null;
  pdf_sha256: string | null;
};

function readPdfRow(id: string): PdfRow {
  const row = getDb()
    .prepare(
      "SELECT status, number, number_year, pdf_status, pdf_path, pdf_sha256 FROM invoices WHERE id = ?"
    )
    .get(id) as PdfRow | undefined;
  if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");
  return row;
}

/**
 * Phase 2+3: render through the shared PDF Document Engine (snapshot only), store the file
 * atomically with its SHA-256, then record it. Safe to call repeatedly (recovery / retries).
 * Never throws for rendering problems: the invoice stays validly issued with pdf_status "failed".
 */
export async function ensureInvoicePdf(id: string): Promise<{ invoice: Invoice; pdfOk: boolean }> {
  assertInvoiceSchemaReady();
  const row = readPdfRow(id);
  if (row.status === "draft") {
    throw new InvoiceError("conflict", 409, "Черновик не имеет сохранённого PDF");
  }
  if (row.pdf_status === "ready" && row.pdf_path) {
    return { invoice: requireInvoice(id), pdfOk: true };
  }

  const invoice = requireInvoice(id);
  try {
    const generated = await pdfEngine.generate(
      {
        templateId: "invoice",
        source: { type: "invoice", id },
        options: { locale: invoice.locale, showLogo: true },
      },
      { isAdmin: true }
    );
    const year = row.number_year ?? Number(todayInAlmaty().slice(0, 4));
    const stored = saveInvoicePdf(id, year, generated.buffer);

    const won = withImmediateTransaction((db) => {
      const info = db
        .prepare(
          `UPDATE invoices SET pdf_status = 'ready', pdf_path = ?, pdf_sha256 = ?, pdf_size = ?, updated_at = ?
           WHERE id = ? AND pdf_status IN ('none', 'pending', 'failed')`
        )
        .run(stored.relPath, stored.sha256, stored.size, new Date().toISOString(), id);
      if (info.changes === 1) logInvoiceEvent(db, id, "pdf_ready", stored.sha256.slice(0, 12));
      return info.changes === 1;
    });
    if (!won) {
      // A concurrent request already recorded its file; drop ours unless it is the same one.
      const winner = readPdfRow(id);
      if (winner.pdf_path !== stored.relPath) deleteStoredPdf(stored.relPath);
    }
    return { invoice: requireInvoice(id), pdfOk: true };
  } catch (error) {
    console.error(
      "[invoices] pdf generation failed:",
      error instanceof Error ? error.name : typeof error
    );
    withImmediateTransaction((db) => {
      db.prepare(
        "UPDATE invoices SET pdf_status = 'failed', updated_at = ? WHERE id = ? AND pdf_status IN ('none', 'pending')"
      ).run(new Date().toISOString(), id);
      logInvoiceEvent(db, id, "pdf_failed");
    });
    return { invoice: requireInvoice(id), pdfOk: false };
  }
}

export type IssueResult = {
  invoice: Invoice;
  alreadyIssued: boolean;
  pdfOk: boolean;
};

export async function issueInvoice(id: string, now: Date = new Date()): Promise<IssueResult> {
  const frozen = freezeAndNumber(id, now);
  const pdf = await ensureInvoicePdf(id);
  return {
    invoice: pdf.invoice,
    alreadyIssued: frozen.alreadyIssued,
    pdfOk: pdf.pdfOk,
  };
}

export type InvoicePdfFile = {
  buffer: Buffer;
  filename: string;
  stored: boolean;
};

/** Drafts: fresh watermarked preview. Issued: the stored original, verified by SHA-256. */
export async function getInvoicePdfFile(id: string): Promise<InvoicePdfFile> {
  assertInvoiceSchemaReady();
  const row = readPdfRow(id);

  if (row.status === "draft") {
    const invoice = requireInvoice(id);
    const generated = await pdfEngine.generate(
      {
        templateId: "invoice",
        source: { type: "invoice", id },
        options: { locale: invoice.locale, showLogo: true },
      },
      { isAdmin: true }
    );
    return { buffer: generated.buffer, filename: generated.filename, stored: false };
  }

  let info = row;
  if (!(info.pdf_status === "ready" && info.pdf_path && info.pdf_sha256)) {
    const retried = await ensureInvoicePdf(id);
    if (!retried.pdfOk) {
      throw new InvoiceError(
        "pdf_failed",
        502,
        "Не удалось сформировать PDF счёта. Повторите попытку позже."
      );
    }
    info = readPdfRow(id);
  }
  if (!info.pdf_path || !info.pdf_sha256 || !info.number) {
    throw new InvoiceError("integrity_failed", 500, "Нет данных о файле счёта");
  }
  const buffer = readInvoicePdf(info.pdf_path, info.pdf_sha256);
  const safeNumber = info.number.replace(/[^A-Za-z0-9_-]/g, "");
  return { buffer, filename: `Turan_Invoice_${safeNumber}.pdf`, stored: true };
}
