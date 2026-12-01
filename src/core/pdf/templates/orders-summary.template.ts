import type {
  Content,
  Size,
  TableCell,
  TDocumentDefinitions,
} from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";
import { formatPdfDateTime, formatPdfMoney } from "../formatters";
import {
  loadOrdersSummaryPdfData,
  type OrdersSummaryPdfData,
} from "../providers/orders-summary.provider";
import { definePdfTemplate, type PdfTemplateBuildContext } from "../registry";
import { buildRunningFooter } from "../shared/footer";
import { buildLetterhead, buildRunningHeader } from "../shared/header";
import {
  buildCommentBox,
  buildMetaGrid,
  buildNoticeBox,
  buildSectionHeading,
  type KeyValueItem,
} from "../shared/sections";
import { buildStyledTable, headerCell } from "../shared/table";
import { buildTotalsCard, type TotalLineItem } from "../shared/totals";
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/core/pdf/templates/orders-summary.template.ts is server-only"
  );
}

function buildOrdersSummaryDocument(
  data: OrdersSummaryPdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { options, brand, dict, generatedAt } = context;
  const generatedAtFormatted = formatPdfDateTime(generatedAt, options.locale);

  const kpiItems: KeyValueItem[] = [
    { label: dict.ordersSummaryCount, value: String(data.totalOrdersCount) },
    {
      label:
        options.locale === "kk"
          ? "Белсенді және аяқталған"
          : "Активные и завершённые",
      value: String(data.activeOrdersCount),
      accent: true,
    },
    {
      label: options.locale === "kk" ? "Бас тартылған" : "Отменённые",
      value: String(data.cancelledOrdersCount),
    },
  ];

  const widths: Size[] = [24, 92, 78];
  const headers: TableCell[] = [
    headerCell(dict.columns.num, "center"),
    headerCell(dict.columns.orderId, "left"),
    headerCell(dict.columns.date, "left"),
  ];

  if (options.showCustomer) {
    widths.push(105);
    headers.push(headerCell(dict.columns.client, "left"));
  }

  widths.push("*");
  headers.push(headerCell(dict.columns.services, "left"));

  if (options.showStatus) {
    widths.push(74);
    headers.push(headerCell(dict.columns.status, "center"));
  }

  if (options.showPrices) {
    widths.push(88);
    headers.push(headerCell(dict.columns.sum, "right"));
  }

  const rows: TableCell[][] = data.rows.map((item) => {
    const textColor = item.isCancelled ? PDF_COLORS.muted : PDF_COLORS.ink;
    const row: TableCell[] = [
      {
        text: String(item.index),
        fontSize: 8.6,
        color: PDF_COLORS.muted,
        alignment: "center",
      },
      {
        text: item.id,
        fontSize: 8.4,
        bold: !item.isCancelled,
        color: item.isCancelled ? PDF_COLORS.muted : PDF_COLORS.navy,
      },
      {
        text: formatPdfDateTime(item.createdAt, options.locale),
        fontSize: 8.4,
        color: textColor,
        noWrap: true,
      },
    ];

    if (options.showCustomer) {
      row.push({
        text: item.customerName || "—",
        fontSize: 8.8,
        color: textColor,
      });
    }

    row.push({
      text: item.servicesSummary || "—",
      fontSize: 8.6,
      color: textColor,
      lineHeight: 1.3,
    });

    if (options.showStatus && item.status) {
      row.push({
        text: dict.orderStatuses[item.status],
        fontSize: 8.2,
        bold: true,
        alignment: "center",
        color: item.isCancelled
          ? PDF_COLORS.danger
          : item.status === "done"
            ? PDF_COLORS.navy
            : PDF_COLORS.goldDim,
      });
    }

    if (options.showPrices) {
      const priceText =
        item.totalsByCurrency && item.totalsByCurrency.length > 1
          ? item.totalsByCurrency
              .map((b) => formatPdfMoney(b.total, b.currency))
              .join("\n")
          : item.total !== undefined && item.currency !== undefined
            ? formatPdfMoney(item.total, item.currency)
            : "—";
      row.push({
        text: priceText,
        fontSize: 9,
        bold: !item.isCancelled,
        color: item.isCancelled ? PDF_COLORS.muted : PDF_COLORS.navy,
        alignment: "right",
        noWrap: !(item.totalsByCurrency && item.totalsByCurrency.length > 1),
      });
    }

    return row;
  });

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: dict.ordersSummaryTitle,
      subtitle: `${dict.ordersSummaryCount}: ${data.totalOrdersCount}`,
      badge: { text: dict.internalUseBadge, tone: "gold" },
      generatedAtFormatted,
    }),
    buildMetaGrid(kpiItems, 3),
    buildSectionHeading(
      options.locale === "kk" ? "Тапсырыстар тізімі" : "Реестр заказов"
    ),
    buildStyledTable({ widths, headers, rows }),
  ];

  if (
    options.showPrices &&
    options.showTotal &&
    (data.activeTotalsByCurrency.length > 0 ||
      data.cancelledTotalsByCurrency.length > 0)
  ) {
    const totalLines: TotalLineItem[] = [];
    const multiActive = data.activeTotalsByCurrency.length > 1;
    for (const bucket of data.activeTotalsByCurrency) {
      totalLines.push({
        label: multiActive
          ? `${dict.ordersSummaryActiveTotal} (${bucket.currency})`
          : dict.ordersSummaryActiveTotal,
        value: formatPdfMoney(bucket.total, bucket.currency),
        emphasis: true,
      });
    }

    const multiCancelled = data.cancelledTotalsByCurrency.length > 1;
    for (const bucket of data.cancelledTotalsByCurrency) {
      totalLines.push({
        label: multiCancelled
          ? `${dict.ordersSummaryCancelledTotal} (${bucket.currency})`
          : dict.ordersSummaryCancelledTotal,
        value: formatPdfMoney(bucket.total, bucket.currency),
        muted: true,
      });
    }

    content.push(
      buildTotalsCard({
        lines: totalLines,
        width: 340,
        note: data.mixedCurrencies ? dict.totals.mixedCurrencyNote : undefined,
      })
    );
  }

  if (data.hasMissingItemDetails) {
    content.push(
      buildNoticeBox(
        options.locale === "kk"
          ? "Кейбір тарихи тапсырыстарда позициялар тізімі сақталмаған — олар бойынша тапсырыстың бекітілген қорытынды сомасы көрсетілген."
          : "Для части исторических заказов детализация позиций отсутствует — в сводке использован сохранённый итог заказа.",
        "neutral"
      )
    );
  }

  if (data.cancelledOrdersCount > 0) {
    content.push(buildNoticeBox(dict.ordersSummaryCancelledNote, "warning"));
  }

  content.push(buildNoticeBox(dict.ordersSummaryNotRevenueNote, "neutral"));

  if (options.comment) {
    content.push(buildCommentBox(dict.commentTitle, options.comment));
  }

  return {
    pageSize: "A4",
    pageOrientation: options.orientation,
    pageMargins: [36, 34, 36, 46],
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
      fontSize: 9.2,
      color: PDF_COLORS.ink,
      lineHeight: 1.3,
    },
    info: {
      title: dict.ordersSummaryTitle,
      author: brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(
      brand.name,
      `${dict.ordersSummaryTitle} · ${generatedAtFormatted}`
    ),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const ordersSummaryPdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.orders_summary,
    id: "orders_summary",
  },
  loadData: loadOrdersSummaryPdfData,
  buildDocument: buildOrdersSummaryDocument,
});
