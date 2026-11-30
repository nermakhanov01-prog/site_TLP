import type {
  CompanySettings,
  InvoiceCustomer,
  InvoiceItem,
  InvoiceLocale,
  InvoiceSnapshot,
} from "./types";
import type {
  DiscountType,
  InvoiceCurrency,
  InvoiceTotals,
  VatMode,
} from "./money";

/**
 * Pure composition of the immutable record printed on the PDF.
 * Everything the PDF shows (seller requisites, VAT rate, numbers, texts) is copied here
 * at issue time, so later changes to company settings or the catalog never alter it.
 */
export function composeSnapshot(args: {
  number: string | null;
  issueDate: string | null;
  dueDate: string | null;
  issuedAt: string | null;
  locale: InvoiceLocale;
  currency: InvoiceCurrency;
  company: CompanySettings;
  customer: InvoiceCustomer;
  items: InvoiceItem[];
  discountType: DiscountType;
  discountValue: number;
  vatMode: VatMode;
  totals: InvoiceTotals;
  purpose: string;
  terms: string;
  note: string;
}): InvoiceSnapshot {
  const { company, totals } = args;
  return {
    version: 1,
    number: args.number,
    issueDate: args.issueDate,
    dueDate: args.dueDate,
    issuedAt: args.issuedAt,
    locale: args.locale,
    currency: args.currency,
    seller: {
      legalName: company.legalName,
      shortName: company.shortName,
      bin: company.bin,
      legalAddress: company.legalAddress,
      phone: company.phone,
      email: company.email,
      website: company.website,
      bankName: company.bankName,
      bik: company.bik,
      iban: company.iban,
      kbe: company.kbe,
      knp: company.knp,
      directorName: company.directorName,
      directorPosition: company.directorPosition,
      vatPayer: company.vatPayer,
      vatCertificate: company.vatCertificate,
    },
    customer: { ...args.customer },
    items: args.items.map((item, index) => ({
      position: index + 1,
      productId: item.productId,
      name: item.name,
      description: item.description,
      unit: item.unit,
      qtyMilli: item.qtyMilli,
      unitPriceMinor: item.unitPriceMinor,
      lineTotalMinor: totals.lineTotalsMinor[index],
    })),
    discountType: args.discountType,
    discountValue: args.discountValue,
    vatMode: args.vatMode,
    vatRateBp: totals.vatRateBp,
    subtotalMinor: totals.subtotalMinor,
    discountMinor: totals.discountMinor,
    vatMinor: totals.vatMinor,
    amountExVatMinor: totals.amountExVatMinor,
    totalMinor: totals.totalMinor,
    purpose: args.purpose,
    terms: args.terms,
    note: args.note,
  };
}
