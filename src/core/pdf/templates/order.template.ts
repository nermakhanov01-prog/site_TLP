import type { Content, Size, TableCell, TDocumentDefinitions } from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";
import { formatPdfDateTime, formatPdfMoney } from "../formatters";
import { loadOrderPdfData, type OrderPdfData } from "../providers/order.provider";
import { definePdfTemplate, type PdfTemplateBuildContext } from "../registry";
import { buildRunningFooter } from "../shared/footer";
import { buildLetterhead, buildRunningHeader } from "../shared/header";
import {
  buildCommentBox,
  buildMetaGrid,
  buildSectionHeading,
  type KeyValueItem,
} from "../shared/sections";
import { buildStyledTable, headerCell } from "../shared/table";
import { buildTotalsCard } from "../shared/totals";
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/templates/order.template.ts is server-only");
}

function buildOrderDocument(
  data: OrderPdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { options, brand, dict, generatedAt } = context;

  const generatedAtFormatted = formatPdfDateTime(generatedAt, options.locale);
  const orderDateFormatted = formatPdfDateTime(data.createdAt, options.locale);

  const metaItems: KeyValueItem[] = [
    { label: dict.orderNumber, value: data.id },
    { label: dict.orderDate, value: orderDateFormatted },
    { label: dict.orderChannel, value: dict.orderChannels[data.channel] },
  ];

  if (data.status) {
    metaItems.push({
      label: dict.orderStatus,
      value: dict.orderStatuses[data.status],
      accent: data.status === "processing" || data.status === "new",
    });
  }

  if (data.customerName) {
    metaItems.push({
      label: dict.customer,
      value: data.customerName,
    });
  }

  if (data.customerPhone) {
    metaItems.push({
      label: dict.customerPhone,
      value: data.customerPhone,
    });
  }

  const widths: Size[] = options.showPrices
    ? [28, "*", 52, 92, 98]
    : [32, "*", 72];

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
    const baseRow: TableCell[] = [
      {
        text: String(item.index),
        fontSize: 9.5,
        color: PDF_COLORS.muted,
        alignment: "center",
      },
      {
        text: item.title,
        fontSize: 10,
        color: PDF_COLORS.ink,
        lineHeight: 1.35,
      },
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
      baseRow.push(
        {
          text: formatPdfMoney(item.unitPrice, item.currency),
          fontSize: 9.5,
          color: PDF_COLORS.ink,
          alignment: "right",
          noWrap: true,
        },
        {
          text: formatPdfMoney(item.lineTotal, item.currency),
          fontSize: 9.8,
          bold: true,
          color: PDF_COLORS.navy,
          alignment: "right",
          noWrap: true,
        }
      );
    }

    return baseRow;
  });

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: dict.orderTitle,
      subtitle: `${dict.orderNumber}: ${data.id}`,
      generatedAtFormatted,
    }),
    buildMetaGrid(metaItems, options.orientation === "landscape" ? 3 : 2),
    buildSectionHeading(dict.orderItemsHeading),
    buildStyledTable({
      widths,
      headers,
      rows,
    }),
  ];

  if (
    options.showPrices &&
    options.showTotal &&
    data.total !== undefined &&
    data.currency !== undefined
  ) {
    content.push(
      buildTotalsCard({
        lines: [
          {
            label: dict.totals.itemsCount,
            value: String(data.itemsTotalQty),
          },
          {
            label: dict.totals.total,
            value: formatPdfMoney(data.total, data.currency),
            emphasis: true,
          },
        ],
        note: data.mixedCurrencies ? dict.totals.mixedCurrencyNote : undefined,
      })
    );
  }

  if (options.comment) {
    content.push(buildCommentBox(dict.commentTitle, options.comment));
  }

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
      fontSize: 9.8,
      color: PDF_COLORS.ink,
      lineHeight: 1.32,
    },
    info: {
      // Strictly non-sensitive metadata: never leak hidden prices or PII here.
      title: `${dict.orderTitle} ${data.id}`,
      author: brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(brand.name, `${dict.orderTitle} · ${data.id}`),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const orderPdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.order,
    id: "order",
  },
  loadData: loadOrderPdfData,
  buildDocument: buildOrderDocument,
});
