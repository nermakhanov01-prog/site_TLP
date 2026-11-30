import type { Content, TableCell } from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";

export type KeyValueItem = {
  label: string;
  value: string;
  accent?: boolean;
};

export function buildSectionHeading(
  title: string,
  margin: [number, number, number, number] = [0, 8, 0, 5]
): Content {
  return {
    margin,
    stack: [
      {
        text: title,
        font: "NotoSerif",
        fontSize: 12.5,
        bold: true,
        color: PDF_COLORS.navy,
      },
    ],
  };
}

/**
 * Clean 2-column executive metadata grid with subtle ivory fill and hairline border.
 */
export function buildMetaGrid(
  items: KeyValueItem[],
  columnsCount: 2 | 3 = 2
): Content {
  if (items.length === 0) return { text: "" };

  const rows: TableCell[][] = [];
  for (let i = 0; i < items.length; i += columnsCount) {
    const slice = items.slice(i, i + columnsCount);
    const row: TableCell[] = slice.map((item) => ({
      stack: [
        {
          text: item.label.toUpperCase(),
          fontSize: 7,
          color: PDF_COLORS.muted,
          characterSpacing: 0.5,
        },
        {
          text: item.value,
          fontSize: 9.5,
          bold: true,
          color: item.accent ? PDF_COLORS.goldDim : PDF_COLORS.ink,
          margin: [0, 2, 0, 0],
        },
      ],
      margin: [10, 5.5, 10, 5.5],
    }));

    while (row.length < columnsCount) {
      row.push({ text: "", margin: [10, 5.5, 10, 5.5] });
    }
    rows.push(row);
  }

  return {
    margin: [0, 0, 0, 10],
    table: {
      widths: Array.from({ length: columnsCount }, () => "*"),
      body: rows,
    },
    layout: {
      fillColor: () => PDF_COLORS.paper,
      hLineWidth: () => 0.6,
      vLineWidth: () => 0.6,
      hLineColor: () => PDF_COLORS.line,
      vLineColor: () => PDF_COLORS.line,
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
    unbreakable: true,
  };
}

export function buildCommentBox(title: string, comment: string): Content {
  if (!comment.trim()) return { text: "" };
  return {
    margin: [0, 6, 0, 12],
    unbreakable: true,
    table: {
      widths: ["*"],
      body: [
        [
          {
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
                text: comment,
                fontSize: 9.5,
                color: PDF_COLORS.ink,
                lineHeight: 1.4,
              },
            ],
            margin: [12, 9, 12, 9],
          },
        ],
      ],
    },
    layout: {
      fillColor: () => PDF_COLORS.ivory,
      hLineWidth: () => 0.5,
      vLineWidth: (i) => (i === 0 ? 2.5 : 0.5),
      hLineColor: () => PDF_COLORS.line,
      vLineColor: (i) => (i === 0 ? PDF_COLORS.gold : PDF_COLORS.line),
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
  };
}

export function buildNoticeBox(
  text: string,
  tone: "neutral" | "warning" | "confidential" = "neutral"
): Content {
  const accentColor =
    tone === "confidential"
      ? PDF_COLORS.danger
      : tone === "warning"
        ? PDF_COLORS.warning
        : PDF_COLORS.navySoft;
  const fillColor =
    tone === "confidential"
      ? PDF_COLORS.dangerBg
      : tone === "warning"
        ? PDF_COLORS.warningBg
        : PDF_COLORS.ivory;
  const borderColor =
    tone === "confidential"
      ? PDF_COLORS.dangerBorder
      : tone === "warning"
        ? PDF_COLORS.warningBorder
        : PDF_COLORS.line;

  return {
    margin: [0, 6, 0, 10],
    unbreakable: true,
    table: {
      widths: ["*"],
      body: [
        [
          {
            text,
            fontSize: 8.5,
            color: tone === "neutral" ? PDF_COLORS.muted : accentColor,
            lineHeight: 1.38,
            margin: [10, 7, 10, 7],
          },
        ],
      ],
    },
    layout: {
      fillColor: () => fillColor,
      hLineWidth: () => 0.5,
      vLineWidth: (i) => (i === 0 ? 2.2 : 0.5),
      hLineColor: () => borderColor,
      vLineColor: (i) => (i === 0 ? accentColor : borderColor),
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
  };
}
