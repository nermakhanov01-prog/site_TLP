import {
  currencySymbol,
  formatDisplayPrice,
  normalizeCurrencyCode,
  type DisplayCurrency,
} from "@/lib/currency";
import type { PdfLocale, PdfTemplateId } from "./types";

export const PDF_TIMEZONE = "Asia/Almaty";

function intlLocale(locale: PdfLocale): string {
  return locale === "kk" ? "kk-KZ" : "ru-RU";
}

export function formatPdfDate(isoOrDate: string | Date, locale: PdfLocale): string {
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return typeof isoOrDate === "string" ? isoOrDate : "";
  }
  return new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: PDF_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  }).format(date);
}

export function formatPdfDateTime(
  isoOrDate: string | Date,
  locale: PdfLocale
): string {
  const date = typeof isoOrDate === "string" ? new Date(isoOrDate) : isoOrDate;
  if (Number.isNaN(date.getTime())) {
    return typeof isoOrDate === "string" ? isoOrDate : "";
  }
  return new Intl.DateTimeFormat(intlLocale(locale), {
    timeZone: PDF_TIMEZONE,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
}

export function formatFilenameDate(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PDF_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/**
 * Formats a monetary value strictly via `src/lib/currency.ts` helpers,
 * replacing narrow/non-breaking spaces with regular NBSP for consistent PDF rendering.
 */
export function formatPdfMoney(amount: number, currency: string): string {
  const code: DisplayCurrency = normalizeCurrencyCode(currency);
  return formatDisplayPrice(amount, code, code).replace(/\u202f/g, "\u00a0");
}

export function hasMixedCurrencies(
  items: ReadonlyArray<{ currency?: string }>
): boolean {
  if (items.length <= 1) return false;
  const first = normalizeCurrencyCode(items[0].currency);
  return items.some((item) => normalizeCurrencyCode(item.currency) !== first);
}

export function normalizedCurrencyBadge(currency: string): {
  code: DisplayCurrency;
  symbol: string;
} {
  const code = normalizeCurrencyCode(currency);
  return { code, symbol: currencySymbol(code) };
}

function sanitizeFilenameSegment(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48);
  return cleaned || "document";
}

/**
 * Builds safe ASCII-clean filenames without PII (no phones, no IINs).
 */
export function buildPdfFilename(
  templateId: PdfTemplateId,
  params: { entityId?: string; generatedAt?: Date } = {}
): string {
  const dateStamp = formatFilenameDate(params.generatedAt);
  switch (templateId) {
    case "order":
      return `Turan_Order_${sanitizeFilenameSegment(params.entityId || dateStamp)}.pdf`;
    case "quote":
      return `Turan_Proposal_${dateStamp}.pdf`;
    case "price_list":
      return `Turan_Price_List_${dateStamp}.pdf`;
    case "lead_brief":
      return `Turan_Lead_${sanitizeFilenameSegment(params.entityId || dateStamp)}.pdf`;
    case "orders_summary":
      return `Turan_Orders_Summary_${dateStamp}.pdf`;
    case "invoice":
      return `Turan_Invoice_${sanitizeFilenameSegment(params.entityId || `Draft_${dateStamp}`)}.pdf`;
  }
}
