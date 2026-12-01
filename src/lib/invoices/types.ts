import type { DiscountType, InvoiceCurrency, VatMode } from "./money";

export type InvoiceStatus =
  | "draft"
  | "issued"
  | "partially_paid"
  | "paid"
  | "cancelled";

/** Display-only status: "overdue" is derived (never stored). */
export type InvoiceDisplayStatus = InvoiceStatus | "overdue";

export type InvoiceLocale = "ru" | "kk";

export type PaymentMethod = "bank_transfer" | "cash" | "card" | "other";

export type CompanySettings = {
  legalName: string;
  shortName: string;
  bin: string;
  legalAddress: string;
  phone: string;
  email: string;
  website: string;
  bankName: string;
  bik: string;
  iban: string;
  kbe: string;
  knp: string;
  directorName: string;
  directorPosition: string;
  vatPayer: boolean;
  /** Basis points (1200 = 12.00 %). Comes only from settings, never hardcoded. */
  vatRateBp: number;
  vatCertificate: string;
  invoicePrefix: string;
  defaultDueDays: number;
  defaultCurrency: InvoiceCurrency;
  defaultPurpose: string;
  defaultTerms: string;
  updatedAt: string;
};

export type InvoiceItem = {
  position: number;
  productId: string | null;
  name: string;
  description: string;
  unit: string;
  qtyMilli: number;
  unitPriceMinor: number;
  lineTotalMinor: number;
};

export type InvoicePayment = {
  id: string;
  invoiceId: string;
  amountMinor: number;
  paidAt: string;
  method: PaymentMethod;
  reference: string;
  note: string;
  createdAt: string;
};

export type PaymentAdjustmentKind = "refund" | "storno";

/**
 * Append-only accounting adjustment (refund or storno) linked to an original payment.
 * Records a ledger/accounting event without deleting or altering the original payment.
 */
export type InvoicePaymentAdjustment = {
  id: string;
  invoiceId: string;
  originalPaymentId: string;
  kind: PaymentAdjustmentKind;
  amountMinor: number;
  reason: string;
  adjustedAt: string;
  adminActor: string;
  createdAt: string;
};

export type InvoiceCustomer = {
  name: string;
  binIin: string;
  address: string;
  phone: string;
  email: string;
  contact: string;
};

export type InvoicePdfStatus = "none" | "pending" | "ready" | "failed";

export type Invoice = {
  id: string;
  number: string | null;
  status: InvoiceStatus;
  /** "overdue" when issued/partially paid and past the due date (Asia/Almaty). */
  displayStatus: InvoiceDisplayStatus;
  locale: InvoiceLocale;
  currency: InvoiceCurrency;
  orderId: string | null;
  duplicatedFromId: string | null;
  customer: InvoiceCustomer;
  issueDate: string | null;
  dueDate: string | null;
  discountType: DiscountType;
  discountValue: number;
  vatMode: VatMode;
  vatRateBp: number;
  purpose: string;
  terms: string;
  note: string;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  totalMinor: number;
  paidMinor: number;
  adjustedMinor: number;
  remainingMinor: number;
  items: InvoiceItem[];
  payments: InvoicePayment[];
  adjustments: InvoicePaymentAdjustment[];
  pdfStatus: InvoicePdfStatus;
  pdfSha256: string | null;
  pdfSize: number | null;
  issuedAt: string | null;
  cancelledAt: string | null;
  cancelReason: string | null;
  createdAt: string;
  updatedAt: string;
};

export type InvoiceListRow = Pick<
  Invoice,
  | "id"
  | "number"
  | "status"
  | "displayStatus"
  | "currency"
  | "orderId"
  | "issueDate"
  | "dueDate"
  | "totalMinor"
  | "paidMinor"
  | "remainingMinor"
  | "pdfStatus"
  | "createdAt"
  | "updatedAt"
> & { customerName: string; itemsCount: number };

/** Immutable record of everything printed on the issued PDF. */
export type InvoiceSnapshot = {
  version: 1;
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  issuedAt: string | null;
  locale: InvoiceLocale;
  currency: InvoiceCurrency;
  seller: {
    legalName: string;
    shortName: string;
    bin: string;
    legalAddress: string;
    phone: string;
    email: string;
    website: string;
    bankName: string;
    bik: string;
    iban: string;
    kbe: string;
    knp: string;
    directorName: string;
    directorPosition: string;
    vatPayer: boolean;
    vatCertificate: string;
  };
  customer: InvoiceCustomer;
  items: InvoiceItem[];
  discountType: DiscountType;
  discountValue: number;
  vatMode: VatMode;
  vatRateBp: number;
  subtotalMinor: number;
  discountMinor: number;
  vatMinor: number;
  amountExVatMinor: number;
  totalMinor: number;
  purpose: string;
  terms: string;
  note: string;
};

export type InvoiceDraftInput = {
  locale: InvoiceLocale;
  currency: InvoiceCurrency;
  orderId: string | null;
  customer: InvoiceCustomer;
  dueDate: string | null;
  discountType: DiscountType;
  discountValue: number;
  vatMode: VatMode;
  purpose: string;
  terms: string;
  note: string;
  items: Array<{
    productId: string | null;
    name: string;
    description: string;
    unit: string;
    qtyMilli: number;
    unitPriceMinor: number;
  }>;
};

export const MAX_INVOICE_ITEMS = 50;
export const MAX_ITEM_NAME_CHARS = 300;
export const MAX_ITEM_DESCRIPTION_CHARS = 1000;
export const MAX_ITEM_UNIT_CHARS = 20;
export const MAX_TERMS_CHARS = 2000;
export const MAX_NOTE_CHARS = 1000;
export const MAX_PURPOSE_CHARS = 300;
export const MAX_CANCEL_REASON_CHARS = 300;
export const MAX_ADJUSTMENT_REASON_CHARS = 300;
export const MAX_ADMIN_ACTOR_CHARS = 120;
export const MAX_PAYMENT_REFERENCE_CHARS = 120;
export const MAX_PAYMENT_NOTE_CHARS = 300;
export const MAX_PAYMENTS_PER_INVOICE = 200;
export const MAX_ADJUSTMENTS_PER_INVOICE = 200;
export const INVOICE_REQUEST_MAX_BYTES = 128 * 1024;
