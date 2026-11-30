import type {
  Content,
  CustomTableLayout,
  Size,
  TableCell,
} from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";

export function createEditorialTableLayout(): CustomTableLayout {
  return {
    fillColor: (rowIndex) => {
      if (rowIndex === 0) return PDF_COLORS.navy;
      return rowIndex % 2 === 0 ? PDF_COLORS.tableAlt : PDF_COLORS.white;
    },
    hLineWidth: (i, node) => {
      if (i === 0) return 0;
      if (i === 1) return 1.2;
      if (i === node.table.body.length) return 1;
      return 0.5;
    },
    vLineWidth: () => 0,
    hLineColor: (i, node) => {
      if (i === 1) return PDF_COLORS.gold;
      if (i === node.table.body.length) return PDF_COLORS.navy;
      return PDF_COLORS.line;
    },
    paddingLeft: () => 8,
    paddingRight: () => 8,
    paddingTop: (i) => (i === 0 ? 7 : 6),
    paddingBottom: (i) => (i === 0 ? 7 : 6),
  };
}

export function headerCell(
  text: string,
  alignment: "left" | "center" | "right" = "left"
): TableCell {
  return {
    text: text.toUpperCase(),
    fontSize: 7.8,
    bold: true,
    color: PDF_COLORS.white,
    characterSpacing: 0.4,
    alignment,
  };
}

export function buildStyledTable(params: {
  widths: Size[];
  headers: TableCell[];
  rows: TableCell[][];
  margin?: [number, number, number, number];
}): Content {
  return {
    margin: params.margin ?? [0, 4, 0, 10],
    table: {
      headerRows: 1,
      dontBreakRows: true,
      widths: params.widths,
      body: [params.headers, ...params.rows],
    },
    layout: createEditorialTableLayout(),
  };
}
