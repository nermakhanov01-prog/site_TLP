import type {
  Content,
  Size,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";
import { formatPdfDate, formatPdfMoney } from "../formatters";
import {
  loadPriceListPdfData,
  type PriceListPdfData,
  type PriceListPdfItem,
} from "../providers/price-list.provider";
import { definePdfTemplate, type PdfTemplateBuildContext } from "../registry";
import { buildRunningFooter } from "../shared/footer";
import { buildLetterhead, buildRunningHeader } from "../shared/header";
import {
  buildCommentBox,
  buildNoticeBox,
  buildSectionHeading,
} from "../shared/sections";
import { buildStyledTable, headerCell } from "../shared/table";
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/core/pdf/templates/price-list.template.ts is server-only"
  );
}

function buildPriceTable(
  items: PriceListPdfItem[],
  context: PdfTemplateBuildContext
): Content {
  const { options, dict } = context;

  const widths: Size[] = options.showPrices
    ? [26, "*", 76, 68, 92]
    : [28, "*", 88, 82];

  const headers: TableCell[] = options.showPrices
    ? [
        headerCell(dict.columns.num, "center"),
        headerCell(dict.columns.title, "left"),
        headerCell(dict.columns.format, "left"),
        headerCell(dict.columns.duration, "left"),
        headerCell(dict.columns.price, "right"),
      ]
    : [
        headerCell(dict.columns.num, "center"),
        headerCell(dict.columns.title, "left"),
        headerCell(dict.columns.format, "left"),
        headerCell(dict.columns.duration, "left"),
      ];

  const rows: TableCell[][] = items.map((item) => {
    const titleCell: TableCell = item.description
      ? {
          stack: [
            {
              text: item.title,
              fontSize: 9.6,
              bold: true,
              color: PDF_COLORS.navy,
              lineHeight: 1.28,
            },
            {
              text: item.description,
              fontSize: 8.4,
              color: PDF_COLORS.muted,
              lineHeight: 1.3,
              margin: [0, 2.5, 0, 0],
            },
          ],
        }
      : {
          text: item.title,
          fontSize: 9.6,
          bold: true,
          color: PDF_COLORS.navy,
          lineHeight: 1.3,
        };

    const row: TableCell[] = [
      {
        text: String(item.index),
        fontSize: 9,
        color: PDF_COLORS.muted,
        alignment: "center",
      },
      titleCell,
      {
        text: item.format || "—",
        fontSize: 8.6,
        color: PDF_COLORS.ink,
      },
      {
        text: item.duration || "—",
        fontSize: 8.6,
        color: PDF_COLORS.ink,
      },
    ];

    if (
      options.showPrices &&
      item.price !== undefined &&
      item.currency !== undefined
    ) {
      row.push({
        text: formatPdfMoney(item.price, item.currency),
        fontSize: 9.5,
        bold: true,
        color: PDF_COLORS.navy,
        alignment: "right",
        noWrap: true,
      });
    }

    return row;
  });

  return buildStyledTable({ widths, headers, rows });
}

function buildPriceListDocument(
  data: PriceListPdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { options, brand, dict, generatedAt } = context;
  const generatedDateFormatted = formatPdfDate(generatedAt, options.locale);

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: dict.priceListTitle,
      subtitle: `${dict.priceListActualAsOf}: ${generatedDateFormatted}`,
      generatedAtFormatted: generatedDateFormatted,
    }),
  ];

  if (data.grouped) {
    for (const group of data.groups) {
      content.push(
        buildSectionHeading(dict.productTypes[group.type]),
        buildPriceTable(group.items, context)
      );
    }
  } else {
    content.push(buildPriceTable(data.flatItems, context));
  }

  if (options.comment) {
    content.push(buildCommentBox(dict.commentTitle, options.comment));
  }

  content.push(buildNoticeBox(dict.priceListNote, "neutral"));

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
      fontSize: 9.5,
      color: PDF_COLORS.ink,
      lineHeight: 1.32,
    },
    info: {
      title: `${dict.priceListTitle} ${generatedDateFormatted}`,
      author: brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(
      brand.name,
      `${dict.priceListTitle} · ${generatedDateFormatted}`
    ),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const priceListPdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.price_list,
    id: "price_list",
  },
  loadData: loadPriceListPdfData,
  buildDocument: buildPriceListDocument,
});
