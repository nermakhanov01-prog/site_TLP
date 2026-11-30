import type {
  Content,
  ContentText,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import {
  currencySign,
  formatBp,
  formatMinor,
  formatMinorPlain,
  formatQtyMilli,
} from "@/lib/invoices/money";
import { amountInWords } from "@/lib/invoices/words";
import { PDF_COLORS } from "../branding";
import type { PdfDictionary } from "../dictionary";
import { formatPdfDate } from "../formatters";
import {
  loadInvoicePdfData,
  type InvoicePdfData,
} from "../providers/invoice.provider";
import { definePdfTemplate, type PdfTemplateBuildContext } from "../registry";
import { buildRunningFooter } from "../shared/footer";
import { buildLetterhead, buildRunningHeader } from "../shared/header";
import {
  buildCommentBox,
  buildMetaGrid,
  buildNoticeBox,
} from "../shared/sections";
import { buildStyledTable, headerCell } from "../shared/table";
import { buildTotalsCard } from "../shared/totals";
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/templates/invoice.template.ts is server-only");
}

/** YYYY-MM-DD (a calendar date, no time) -> localized dd.mm.yyyy. */
function formatCalendarDate(isoDate: string, locale: "ru" | "kk"): string {
  return formatPdfDate(new Date(`${isoDate}T12:00:00Z`), locale);
}

function line(label: string, value: string): ContentText {
  return {
    text: [
      { text: `${label}: `, color: PDF_COLORS.muted, fontSize: 8 },
      { text: value, color: PDF_COLORS.ink, fontSize: 9, bold: true },
    ],
    margin: [0, 0, 0, 1],
  };
}

function partyBlock(
  title: string,
  name: string,
  lines: Array<[string, string] | [string, string, "keepEmpty"]>,
  fallback: string
): { stack: Content[] } {
  return {
    stack: [
      {
        text: title.toUpperCase(),
        fontSize: 7.5,
        bold: true,
        color: PDF_COLORS.goldDim,
        characterSpacing: 0.6,
        margin: [0, 0, 0, 4],
      },
      {
        text: name || fallback,
        font: "NotoSerif",
        fontSize: 10.5,
        bold: true,
        color: PDF_COLORS.navy,
        margin: [0, 0, 0, 4],
      },
      ...lines.map((entry) => {
        const [label, value, keep] = entry as [string, string, "keepEmpty"?];
        if (!value && !keep) return null;
        return value
          ? line(label, value)
          : ({
              text: label,
              fontSize: 8,
              bold: true,
              color: PDF_COLORS.ink,
              margin: [0, 0, 0, 1],
            } as Content);
      }).filter((entry): entry is Content => entry !== null),
    ],
  };
}

function buildItemCell(
  item: InvoicePdfData["snapshot"]["items"][number]
): TableCell {
  const stack: Content[] = [
    {
      text: item.name,
      fontSize: 9.4,
      bold: true,
      color: PDF_COLORS.navy,
      lineHeight: 1.28,
    },
  ];
  if (item.description) {
    stack.push({
      text: item.description,
      fontSize: 8.2,
      color: PDF_COLORS.muted,
      lineHeight: 1.28,
      margin: [0, 2, 0, 0],
    });
  }
  return { stack };
}

function buildTotals(
  data: InvoicePdfData["snapshot"],
  dict: PdfDictionary
): Content {
  const inv = dict.invoice;
  const money = (minor: number) => formatMinor(minor, data.currency);
  const lines: Array<{ label: string; value: string; emphasis?: boolean; muted?: boolean }> = [
    { label: inv.subtotal, value: money(data.subtotalMinor) },
  ];
  if (data.discountMinor > 0) {
    lines.push({
      label:
        data.discountType === "percent"
          ? inv.discountPercent(formatBp(data.discountValue))
          : inv.discount,
      value: `-${money(data.discountMinor)}`,
    });
  }
  if (data.vatMode === "none") {
    lines.push({ label: inv.vatNone, value: money(0), muted: true });
  } else if (data.vatMode === "included") {
    lines.push({
      label: inv.vatIncluded(formatBp(data.vatRateBp)),
      value: money(data.vatMinor),
    });
  } else {
    lines.push({
      label: inv.vatAdded(formatBp(data.vatRateBp)),
      value: money(data.vatMinor),
    });
  }
  lines.push({
    label: inv.totalToPay,
    value: money(data.totalMinor),
    emphasis: true,
  });
  return buildTotalsCard({ lines, width: 300 });
}

function buildInvoiceDocument(
  data: InvoicePdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { brand, dict } = context;
  const locale = context.options.locale;
  const inv = dict.invoice;
  const snap = data.snapshot;
  const dash = inv.notSpecified;

  const issueDateText = snap.issueDate
    ? formatCalendarDate(snap.issueDate, locale)
    : dash;
  const dueDateText = snap.dueDate ? formatCalendarDate(snap.dueDate, locale) : dash;

  const titleText = snap.number
    ? `${inv.title} ${inv.numberLabel} ${snap.number}`
    : inv.title;
  const subtitleText = snap.issueDate
    ? `${inv.dateFrom} ${issueDateText}`
    : undefined;

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: titleText,
      subtitle: subtitleText,
      badge: data.isDraft
        ? { text: inv.draftBadge, tone: "internal" }
        : undefined,
      dateLabel: inv.issueDate,
      generatedAtFormatted: issueDateText,
    }),
  ];

  if (data.isDraft) {
    content.push(buildNoticeBox(inv.draftNotice, "warning"));
  }

  const seller = snap.seller;
  const sellerLines: Array<[string, string] | [string, string, "keepEmpty"]> = [
    [inv.binIin, seller.bin],
    [inv.address, seller.legalAddress],
    [inv.phone, seller.phone],
    [inv.email, seller.email],
    seller.vatPayer
      ? [
          inv.vatPayerYes,
          seller.vatCertificate ? `${inv.vatCertificate}: ${seller.vatCertificate}` : "",
          "keepEmpty",
        ]
      : [inv.vatPayerNo, "", "keepEmpty"],
  ];
  const sellerBlock = partyBlock(
    inv.seller,
    seller.legalName || seller.shortName,
    sellerLines,
    dash
  );

  const customer = snap.customer;
  const buyerBlock = partyBlock(
    inv.buyer,
    customer.name,
    [
      [inv.binIin, customer.binIin],
      [inv.address, customer.address],
      [inv.phone, customer.phone],
      [inv.email, customer.email],
      [inv.contactPerson, customer.contact],
    ],
    dash
  );

  content.push({
    columns: [
      { width: "*", stack: sellerBlock.stack },
      { width: 18, text: "" },
      { width: "*", stack: buyerBlock.stack },
    ],
    margin: [0, 0, 0, 10],
    unbreakable: true,
  });

  content.push(
    buildMetaGrid(
      [
        { label: inv.bank, value: seller.bankName || dash },
        { label: inv.bik, value: seller.bik || dash },
        { label: inv.iban, value: seller.iban || dash },
        { label: inv.kbe, value: seller.kbe || dash },
        { label: inv.knp, value: seller.knp || dash },
        { label: inv.currency, value: `${snap.currency} (${currencySign(snap.currency)})` },
      ],
      3
    ),
    buildMetaGrid(
      [
        { label: inv.issueDate, value: issueDateText },
        { label: inv.dueDate, value: dueDateText, accent: true },
        {
          label: inv.paymentPurpose,
          value: snap.purpose || inv.purposeDefault(snap.number),
        },
      ],
      3
    )
  );

  const headers: TableCell[] = [
    headerCell(inv.columns.num, "center"),
    headerCell(inv.columns.name, "left"),
    headerCell(inv.columns.unit, "center"),
    headerCell(inv.columns.qty, "center"),
    headerCell(inv.columns.price, "right"),
    headerCell(inv.columns.sum, "right"),
  ];

  const rows: TableCell[][] = snap.items.map((item) => [
    {
      text: String(item.position),
      fontSize: 9,
      color: PDF_COLORS.muted,
      alignment: "center",
    },
    buildItemCell(item),
    {
      text: item.unit || dash,
      fontSize: 8.6,
      color: PDF_COLORS.ink,
      alignment: "center",
    },
    {
      text: formatQtyMilli(item.qtyMilli),
      fontSize: 9.2,
      bold: true,
      color: PDF_COLORS.navy,
      alignment: "center",
    },
    {
      text: formatMinorPlain(item.unitPriceMinor),
      fontSize: 9,
      color: PDF_COLORS.ink,
      alignment: "right",
      noWrap: true,
    },
    {
      text: formatMinorPlain(item.lineTotalMinor),
      fontSize: 9.4,
      bold: true,
      color: PDF_COLORS.navy,
      alignment: "right",
      noWrap: true,
    },
  ]);

  content.push(
    buildStyledTable({
      widths: [22, "*", 50, 44, 74, 84],
      headers,
      rows,
    }),
    {
      text: inv.itemsCountLine(snap.items.length),
      fontSize: 8,
      color: PDF_COLORS.muted,
      margin: [0, -4, 0, 8],
    },
    buildTotals(snap, dict),
    buildCommentBox(
      inv.inWords,
      amountInWords(snap.totalMinor, snap.currency, locale)
    )
  );

  if (snap.terms) content.push(buildCommentBox(inv.terms, snap.terms));
  if (snap.note) content.push(buildCommentBox(inv.note, snap.note));

  // Plain signature line for a human to sign: no stamp, no signature image, no e-signature.
  if (seller.directorName || seller.directorPosition) {
    content.push({
      unbreakable: true,
      margin: [0, 14, 0, 0],
      columns: [
        {
          width: "*",
          text: [
            { text: `${inv.director}: `, color: PDF_COLORS.muted, fontSize: 8.5 },
            {
              text: seller.directorPosition || dash,
              fontSize: 9,
              bold: true,
              color: PDF_COLORS.ink,
            },
          ],
          margin: [0, 10, 0, 0],
        },
        {
          width: 190,
          stack: [
            {
              canvas: [
                {
                  type: "line",
                  x1: 0,
                  y1: 0,
                  x2: 190,
                  y2: 0,
                  lineWidth: 0.7,
                  lineColor: PDF_COLORS.ink,
                },
              ],
              margin: [0, 18, 0, 2],
            },
            {
              text: `${seller.directorName || dash}  (${inv.signatureHint})`,
              fontSize: 7.8,
              color: PDF_COLORS.muted,
              alignment: "center",
            },
          ],
        },
      ],
    });
  }

  return {
    pageSize: "A4",
    pageOrientation: "portrait",
    pageMargins: [40, 36, 40, 48],
    background: (_currentPage, pageSize) => ({
      canvas: [
        {
          type: "rect",
          x: 0,
          y: 0,
          w: pageSize.width,
          h: pageSize.height,
          color: PDF_COLORS.white,
        },
      ],
    }),
    ...(data.isDraft
      ? {
          watermark: {
            text: inv.watermark,
            color: PDF_COLORS.danger,
            opacity: 0.07,
            bold: true,
            fontSize: 96,
            angle: -35,
            font: "NotoSans",
          },
        }
      : {}),
    defaultStyle: {
      font: "NotoSans",
      fontSize: 9.6,
      color: PDF_COLORS.ink,
      lineHeight: 1.3,
    },
    info: {
      title: titleText,
      author: seller.legalName || brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(
      brand.name,
      snap.number ? `${inv.title} ${inv.numberLabel} ${snap.number}` : inv.title
    ),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const invoicePdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.invoice,
    id: "invoice",
  },
  loadData: loadInvoicePdfData,
  buildDocument: buildInvoiceDocument,
});
