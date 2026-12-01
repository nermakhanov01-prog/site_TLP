import type {
  Content,
  Size,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";
import { formatPdfDate, formatPdfMoney } from "../formatters";
import {
  loadQuotePdfData,
  type QuotePdfData,
  type QuotePdfLine,
} from "../providers/quote.provider";
import { definePdfTemplate, type PdfTemplateBuildContext } from "../registry";
import { buildRunningFooter } from "../shared/footer";
import { buildLetterhead, buildRunningHeader } from "../shared/header";
import {
  buildCommentBox,
  buildMetaGrid,
  buildNoticeBox,
  buildSectionHeading,
} from "../shared/sections";
import { buildStyledTable, headerCell } from "../shared/table";
import { buildTotalsCard } from "../shared/totals";
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/templates/quote.template.ts is server-only");
}

function buildItemDetailsCell(
  item: QuotePdfLine,
  dict: PdfTemplateBuildContext["dict"]
): TableCell {
  const stack: Content[] = [
    {
      text: item.title,
      fontSize: 9.8,
      bold: true,
      color: PDF_COLORS.navy,
      lineHeight: 1.3,
    },
  ];

  const metaParts: string[] = [];
  if (item.format) metaParts.push(`${dict.quoteFormat}: ${item.format}`);
  if (item.duration) metaParts.push(`${dict.quoteDuration}: ${item.duration}`);
  if (metaParts.length > 0) {
    stack.push({
      text: metaParts.join("  ·  "),
      fontSize: 8,
      color: PDF_COLORS.goldDim,
      margin: [0, 2, 0, 0],
    });
  }

  if (item.description) {
    stack.push({
      text: item.description,
      fontSize: 8.6,
      color: PDF_COLORS.muted,
      lineHeight: 1.32,
      margin: [0, 3, 0, 0],
    });
  }

  if (item.includes && item.includes.length > 0) {
    stack.push({
      text: `${dict.quoteIncludes}:`,
      fontSize: 7.8,
      bold: true,
      color: PDF_COLORS.ink,
      margin: [0, 4, 0, 1.5],
    });
    stack.push({
      ul: item.includes.map((point) => ({
        text: point,
        fontSize: 8.2,
        color: PDF_COLORS.ink,
        lineHeight: 1.28,
      })),
      margin: [2, 0, 0, 0],
    });
  }

  return { stack };
}

function buildQuoteDocument(
  data: QuotePdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { options, brand, dict, generatedAt } = context;
  const generatedDateFormatted = formatPdfDate(generatedAt, options.locale);

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: dict.quoteTitle,
      generatedAtFormatted: generatedDateFormatted,
    }),
  ];

  if (data.customerName) {
    content.push(
      buildMetaGrid(
        [
          { label: dict.quotePreparedFor, value: data.customerName },
          { label: dict.documentDate, value: generatedDateFormatted },
        ],
        2
      )
    );
  }

  content.push({
    text: dict.quoteIntro,
    fontSize: 9.5,
    color: PDF_COLORS.ink,
    lineHeight: 1.4,
    margin: [0, 0, 0, 10],
  });

  const widths: Size[] = options.showPrices
    ? [26, "*", 46, 88, 94]
    : [28, "*", 60];

  const headers: TableCell[] = options.showPrices
    ? [
        headerCell(dict.columns.num, "center"),
        headerCell(dict.columns.title, "left"),
        headerCell(dict.columns.qty, "center"),
        headerCell(dict.columns.price, "right"),
        headerCell(dict.columns.sum, "right"),
      ]
    : [
        headerCell(dict.columns.num, "center"),
        headerCell(dict.columns.title, "left"),
        headerCell(dict.columns.qty, "center"),
      ];

  const rows: TableCell[][] = data.items.map((item) => {
    const row: TableCell[] = [
      {
        text: String(item.index),
        fontSize: 9.2,
        color: PDF_COLORS.muted,
        alignment: "center",
      },
      buildItemDetailsCell(item, dict),
      {
        text: String(item.qty),
        fontSize: 9.5,
        bold: true,
        color: PDF_COLORS.navy,
        alignment: "center",
      },
    ];

    if (
      options.showPrices &&
      item.unitPrice !== undefined &&
      item.lineTotal !== undefined &&
      item.currency !== undefined
    ) {
      row.push(
        {
          text: formatPdfMoney(item.unitPrice, item.currency),
          fontSize: 9.2,
          color: PDF_COLORS.ink,
          alignment: "right",
          noWrap: true,
        },
        {
          text: formatPdfMoney(item.lineTotal, item.currency),
          fontSize: 9.5,
          bold: true,
          color: PDF_COLORS.navy,
          alignment: "right",
          noWrap: true,
        }
      );
    }

    return row;
  });

  content.push(
    buildSectionHeading(
      options.locale === "kk" ? "Ұсынылатын қызметтер" : "Предлагаемые услуги"
    ),
    buildStyledTable({ widths, headers, rows })
  );

  if (
    options.showPrices &&
    options.showTotal &&
    data.totalsByCurrency.length > 0
  ) {
    const multiCurrency = data.totalsByCurrency.length > 1;
    content.push(
      buildTotalsCard({
        lines: [
          {
            label: dict.totals.itemsCount,
            value: String(data.itemsTotalQty),
          },
          ...data.totalsByCurrency.map((bucket) => ({
            label: multiCurrency
              ? `${dict.totals.total} (${bucket.currency})`
              : dict.totals.total,
            value: formatPdfMoney(bucket.total, bucket.currency),
            emphasis: true,
          })),
        ],
        note: data.mixedCurrencies ? dict.totals.mixedCurrencyNote : undefined,
      })
    );
  }

  if (options.comment) {
    content.push(buildCommentBox(dict.commentTitle, options.comment));
  }

  content.push(buildNoticeBox(dict.quoteNote, "neutral"));

  return {
    pageSize: "A4",
    pageOrientation: options.orientation,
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
    defaultStyle: {
      font: "NotoSans",
      fontSize: 9.6,
      color: PDF_COLORS.ink,
      lineHeight: 1.32,
    },
    info: {
      title: dict.quoteTitle,
      author: brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(
      brand.name,
      `${dict.quoteTitle} · ${generatedDateFormatted}`
    ),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const quotePdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.quote,
    id: "quote",
  },
  loadData: loadQuotePdfData,
  buildDocument: buildQuoteDocument,
});
