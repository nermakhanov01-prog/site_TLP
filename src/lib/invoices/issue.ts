import type Database from "better-sqlite3";
import { pdfEngine } from "@/core/pdf";
import { getDb, nextMonotonicIso, resolveDbPath, withImmediateTransaction } from "@/lib/db";
import { logger } from "@/lib/observability/logger";
import { recordPdfOutcome } from "@/lib/observability/metrics";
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
import {
  deleteStoredPdf,
  readInvoicePdf,
  saveInvoicePdf,
  verifyStoredPdf,
} from "./storage";
import { safeText } from "./text";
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
  now: Date = new Date(),
  options?: { ifUpdatedAt?: string }
): { invoice: Invoice; alreadyIssued: boolean } {
  assertInvoiceSchemaReady();
  return withImmediateTransaction((db) => {
    const current = db
      .prepare("SELECT status, updated_at FROM invoices WHERE id = ?")
      .get(id) as { status: InvoiceStatus; updated_at: string } | undefined;
    if (!current) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (current.status !== "draft") {
      // Idempotent: a repeated click / retry returns the already issued invoice.
      return { invoice: loadInvoiceTx(db, id) as Invoice, alreadyIssued: true };
    }
    if (options?.ifUpdatedAt && options.ifUpdatedAt !== current.updated_at) {
      throw new InvoiceError(
        "conflict",
        409,
        "Черновик был изменён в другом окне. Обновите страницу перед выставлением."
      );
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
    const nextUpdated = nextMonotonicIso(current.updated_at);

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
         WHERE id = ? AND status = 'draft' AND updated_at = ?`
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
        nextUpdated,
        id,
        current.updated_at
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
  updated_at: string;
};

function readPdfRow(id: string): PdfRow {
  const row = getDb()
    .prepare(
      "SELECT status, number, number_year, pdf_status, pdf_path, pdf_sha256, updated_at FROM invoices WHERE id = ?"
    )
    .get(id) as PdfRow | undefined;
  if (!row) throw new InvoiceError("not_found", 404, "Счёт не найден");
  return row;
}

export type EnsurePdfResult = {
  invoice: Invoice;
  pdfOk: boolean;
  integrityError?: "missing" | "empty" | "hash_mismatch" | "invalid_path" | "requires_repair";
};

const inFlightPdfOps = new Map<string, Promise<EnsurePdfResult>>();

function pdfFlightKey(id: string): string {
  return `${resolveDbPath()}::${id}`;
}

async function runEnsureInvoicePdf(id: string): Promise<EnsurePdfResult> {
  assertInvoiceSchemaReady();
  const row = readPdfRow(id);
  if (row.status === "draft") {
    throw new InvoiceError("conflict", 409, "Черновик не имеет сохранённого PDF");
  }

  // If a PDF was previously recorded as ready, verify BOTH file existence AND SHA-256.
  // Never silently replace a missing or corrupted issued document!
  if (row.pdf_status === "ready") {
    const check = verifyStoredPdf(row.pdf_path, row.pdf_sha256);
    if (check.ok) {
      return { invoice: requireInvoice(id), pdfOk: true };
    }
    withImmediateTransaction((db) => {
      const latest = db
        .prepare("SELECT pdf_status, pdf_sha256, updated_at FROM invoices WHERE id = ?")
        .get(id) as
        | { pdf_status: string; pdf_sha256: string | null; updated_at: string }
        | undefined;
      if (!latest || latest.pdf_status !== "ready") return;
      const nextUpdated = nextMonotonicIso(latest.updated_at);
      const info = db
        .prepare(
          "UPDATE invoices SET pdf_status = 'failed', updated_at = ? WHERE id = ? AND pdf_status = 'ready' AND updated_at = ?"
        )
        .run(nextUpdated, id, latest.updated_at);
      if (info.changes === 1) {
        const expected = latest.pdf_sha256 ? latest.pdf_sha256.slice(0, 12) : "none";
        const actual = check.actualSha256 ? check.actualSha256.slice(0, 12) : "none";
        logInvoiceEvent(
          db,
          id,
          "pdf_integrity_failed",
          `${check.reason}:exp=${expected}:got=${actual}`
        );
      }
    });
    recordPdfOutcome({
      ok: false,
      templateId: "invoice",
      errorCode: `pdf_integrity_${check.reason}`,
      errorMessage: `Stored invoice PDF integrity failed: ${check.reason}`,
      isIntegrityFailure: true,
      entityId: id,
    });
    logger.error({
      module: "pdf",
      operation: "invoice.pdf.integrity_check",
      status: "error",
      entityId: id,
      errorCode: `pdf_integrity_${check.reason}`,
      errorMessage: "Issued invoice PDF file missing or SHA-256 mismatch.",
    });
    return {
      invoice: requireInvoice(id),
      pdfOk: false,
      integrityError: check.reason,
    };
  }

  // If a previously stored PDF failed integrity verification (pdf_path already recorded),
  // require explicit audited recovery via `repairInvoicePdf` rather than silent overwrite.
  if (row.pdf_status === "failed" && row.pdf_path && row.pdf_sha256) {
    return {
      invoice: requireInvoice(id),
      pdfOk: false,
      integrityError: "requires_repair",
    };
  }

  // Initial generation (or retry after initial generation failure before any PDF was ever stored)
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
      const latest = db
        .prepare("SELECT pdf_status, pdf_path, updated_at FROM invoices WHERE id = ?")
        .get(id) as
        | { pdf_status: string; pdf_path: string | null; updated_at: string }
        | undefined;
      if (
        !latest ||
        latest.pdf_path !== null ||
        !["none", "pending", "failed"].includes(latest.pdf_status)
      ) {
        return false;
      }
      const nextUpdated = nextMonotonicIso(latest.updated_at);
      const info = db
        .prepare(
          `UPDATE invoices
           SET pdf_status = 'ready', pdf_path = ?, pdf_sha256 = ?, pdf_size = ?, updated_at = ?
           WHERE id = ? AND pdf_path IS NULL AND pdf_status IN ('none', 'pending', 'failed') AND updated_at = ?`
        )
        .run(stored.relPath, stored.sha256, stored.size, nextUpdated, id, latest.updated_at);
      if (info.changes === 1) {
        logInvoiceEvent(db, id, "pdf_ready", stored.sha256.slice(0, 12));
      }
      return info.changes === 1;
    });
    if (!won) {
      // A concurrent process already recorded its file; drop ours unless it is identical.
      const winner = readPdfRow(id);
      if (winner.pdf_path !== stored.relPath) deleteStoredPdf(stored.relPath);
    }
    return { invoice: requireInvoice(id), pdfOk: true };
  } catch (error) {
    logger.error({
      module: "pdf",
      operation: "invoice.pdf.ensure",
      status: "error",
      entityId: id,
      errorCode: "invoice_pdf_failed",
      errorMessage: error instanceof Error ? error.name : typeof error,
    });
    recordPdfOutcome({
      ok: false,
      templateId: "invoice",
      errorCode: "invoice_pdf_failed",
      errorMessage: error instanceof Error ? error.name : "PDF generation failed",
      entityId: id,
    });
    withImmediateTransaction((db) => {
      const latest = db
        .prepare("SELECT pdf_status, updated_at FROM invoices WHERE id = ?")
        .get(id) as { pdf_status: string; updated_at: string } | undefined;
      if (!latest || !["none", "pending", "failed"].includes(latest.pdf_status)) return;
      const nextUpdated = nextMonotonicIso(latest.updated_at);
      db.prepare(
        "UPDATE invoices SET pdf_status = 'failed', updated_at = ? WHERE id = ? AND pdf_status IN ('none', 'pending', 'failed') AND updated_at = ?"
      ).run(nextUpdated, id, latest.updated_at);
      logInvoiceEvent(db, id, "pdf_failed");
    });
    return { invoice: requireInvoice(id), pdfOk: false };
  }
}

/**
 * Phase 2+3: render through the shared PDF Document Engine (immutable snapshot only),
 * store the file atomically with its SHA-256, and verify existing stored files on re-checks.
 * Deduplicates concurrent calls per invoice in-process and never silently replaces
 * a missing/corrupted issued document.
 */
export async function ensureInvoicePdf(id: string): Promise<EnsurePdfResult> {
  assertInvoiceSchemaReady();
  const key = pdfFlightKey(id);
  const existing = inFlightPdfOps.get(key);
  if (existing) {
    return existing;
  }
  const op = runEnsureInvoicePdf(id).finally(() => {
    if (inFlightPdfOps.get(key) === op) {
      inFlightPdfOps.delete(key);
    }
  });
  inFlightPdfOps.set(key, op);
  return op;
}

export type RepairInvoicePdfResult = {
  invoice: Invoice;
  previousSha256: string | null;
  newSha256: string;
  repaired: boolean;
};

/**
 * Explicit, audited recovery of a missing or corrupted issued invoice PDF.
 * Re-renders strictly from the immutable `snapshot_json` (preserving all legal fields,
 * invoice number, dates, totals, and event history) and records a `pdf_repaired` event.
 */
export async function repairInvoicePdf(
  id: string,
  options: { reason: string; adminActor?: string; ifUpdatedAt?: string }
): Promise<RepairInvoicePdfResult> {
  assertInvoiceSchemaReady();
  const reason = safeText(options.reason, "reason", 200, { required: true });
  const adminActor = safeText(options.adminActor ?? "admin", "adminActor", 80, {
    required: true,
  });

  const row = readPdfRow(id);
  if (row.status === "draft") {
    throw new InvoiceError("conflict", 409, "Черновик не подлежит восстановлению PDF");
  }
  if (options.ifUpdatedAt && options.ifUpdatedAt !== row.updated_at) {
    throw new InvoiceError(
      "conflict",
      409,
      "Счёт был изменён в другом окне. Обновите страницу."
    );
  }

  // If the stored file is already valid and ready, do not rewrite it unnecessarily.
  if (row.pdf_status === "ready" && row.pdf_path && row.pdf_sha256) {
    const check = verifyStoredPdf(row.pdf_path, row.pdf_sha256);
    if (check.ok) {
      return {
        invoice: requireInvoice(id),
        previousSha256: row.pdf_sha256,
        newSha256: row.pdf_sha256,
        repaired: false,
      };
    }
  }

  const invoice = requireInvoice(id);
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

  const oldPathToCleanup = withImmediateTransaction((db) => {
    const latest = db
      .prepare("SELECT status, pdf_path, pdf_sha256, updated_at FROM invoices WHERE id = ?")
      .get(id) as
      | {
          status: InvoiceStatus;
          pdf_path: string | null;
          pdf_sha256: string | null;
          updated_at: string;
        }
      | undefined;
    if (!latest) throw new InvoiceError("not_found", 404, "Счёт не найден");
    if (latest.status === "draft") {
      throw new InvoiceError("conflict", 409, "Черновик не подлежит восстановлению PDF");
    }
    if (options.ifUpdatedAt && options.ifUpdatedAt !== latest.updated_at) {
      throw new InvoiceError(
        "conflict",
        409,
        "Счёт был изменён конкурентным запросом. Повторите попытку."
      );
    }

    const nextUpdated = nextMonotonicIso(latest.updated_at);
    const info = db
      .prepare(
        `UPDATE invoices
         SET pdf_status = 'ready', pdf_path = ?, pdf_sha256 = ?, pdf_size = ?, updated_at = ?
         WHERE id = ? AND updated_at = ?`
      )
      .run(stored.relPath, stored.sha256, stored.size, nextUpdated, id, latest.updated_at);
    if (info.changes !== 1) {
      throw new InvoiceError(
        "conflict",
        409,
        "Счёт был изменён конкурентным запросом. Повторите попытку."
      );
    }

    const oldHash = latest.pdf_sha256 ? latest.pdf_sha256.slice(0, 12) : "none";
    logInvoiceEvent(
      db,
      id,
      "pdf_repaired",
      `old=${oldHash}:new=${stored.sha256.slice(0, 12)}:actor=${adminActor.slice(0, 30)}:reason=${reason.slice(0, 80)}`
    );

    return latest.pdf_path && latest.pdf_path !== stored.relPath
      ? latest.pdf_path
      : null;
  });

  if (oldPathToCleanup) {
    deleteStoredPdf(oldPathToCleanup);
  }

  return {
    invoice: requireInvoice(id),
    previousSha256: row.pdf_sha256,
    newSha256: stored.sha256,
    repaired: true,
  };
}

export type IssueResult = {
  invoice: Invoice;
  alreadyIssued: boolean;
  pdfOk: boolean;
  integrityError?: EnsurePdfResult["integrityError"];
};

export async function issueInvoice(
  id: string,
  now: Date = new Date(),
  options?: { ifUpdatedAt?: string }
): Promise<IssueResult> {
  const frozen = freezeAndNumber(id, now, options);
  const pdf = await ensureInvoicePdf(id);
  return {
    invoice: pdf.invoice,
    alreadyIssued: frozen.alreadyIssued,
    pdfOk: pdf.pdfOk,
    ...(pdf.integrityError ? { integrityError: pdf.integrityError } : {}),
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
  if (info.pdf_status === "failed" && info.pdf_path && info.pdf_sha256) {
    throw new InvoiceError(
      "integrity_failed",
      500,
      "Файл выставленного счёта повреждён или отсутствует. Требуется явное восстановление документа (repairInvoicePdf)."
    );
  }
  if (!(info.pdf_status === "ready" && info.pdf_path && info.pdf_sha256)) {
    const retried = await ensureInvoicePdf(id);
    if (!retried.pdfOk) {
      if (retried.integrityError) {
        throw new InvoiceError(
          "integrity_failed",
          500,
          "Файл выставленного счёта повреждён или отсутствует. Требуется явное восстановление документа."
        );
      }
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
