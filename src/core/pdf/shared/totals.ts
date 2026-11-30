import type { Content, TableCell } from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";

export type TotalLineItem = {
  label: string;
  value: string;
  emphasis?: boolean;
  muted?: boolean;
};

export function buildTotalsCard(params: {
  lines: TotalLineItem[];
  note?: string;
  width?: number;
}): Content {
  const boxWidth = params.width ?? 255;

  const body: TableCell[][] = params.lines.map((line) => [
    {
      text: line.label,
      fontSize: line.emphasis ? 10 : 9,
      bold: Boolean(line.emphasis),
      color: line.muted
        ? PDF_COLORS.muted
        : line.emphasis
          ? PDF_COLORS.navy
          : PDF_COLORS.muted,
      margin: [12, line.emphasis ? 7 : 5, 6, line.emphasis ? 7 : 5],
    },
    {
      text: line.value,
      font: line.emphasis ? "NotoSerif" : "NotoSans",
      fontSize: line.emphasis ? 14.5 : 9.8,
      bold: true,
      color: line.muted ? PDF_COLORS.muted : PDF_COLORS.navy,
      alignment: "right",
      margin: [6, line.emphasis ? 6 : 5, 12, line.emphasis ? 6 : 5],
    },
  ]);

  const card: Content = {
    columns: [
      { width: "*", text: "" },
      {
        width: boxWidth,
        table: {
          widths: ["*", "auto"],
          body,
        },
        layout: {
          fillColor: () => PDF_COLORS.paper,
          hLineWidth: (i, node) => {
            if (i === 0) return 1.8;
            if (i === node.table.body.length) return 0.7;
            return 0.5;
          },
          vLineWidth: (i, node) =>
            i === 0 || i === node.table.widths?.length ? 0.6 : 0,
          hLineColor: (i) => (i === 0 ? PDF_COLORS.gold : PDF_COLORS.line),
          vLineColor: () => PDF_COLORS.line,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
      },
    ],
    unbreakable: true,
    margin: [0, 2, 0, params.note ? 6 : 10],
  };

  if (!params.note) {
    return card;
  }

  return {
    stack: [
      card,
      {
        text: params.note,
        fontSize: 8,
        italics: true,
        color: PDF_COLORS.muted,
        alignment: "right",
        margin: [60, 0, 0, 12],
      },
    ],
    unbreakable: true,
  };
}
