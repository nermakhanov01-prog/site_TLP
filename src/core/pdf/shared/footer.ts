import type { Content, DynamicContent } from "pdfmake/interfaces";
import { PDF_COLORS, type PdfCompanyBrand } from "../branding";
import type { PdfDictionary } from "../dictionary";

export function buildRunningFooter(
  brand: PdfCompanyBrand,
  dict: PdfDictionary
): DynamicContent {
  return (currentPage: number, pageCount: number): Content => ({
    margin: [40, 8, 40, 0],
    stack: [
      {
        table: {
          widths: ["*"],
          body: [[{ text: "", margin: [0, 0, 0, 5] }]],
        },
        layout: {
          hLineWidth: (i) => (i === 0 ? 0.7 : 0),
          vLineWidth: () => 0,
          hLineColor: () => PDF_COLORS.line,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
      },
      {
        columns: [
          {
            text: `${brand.name}  ·  ${brand.phoneDisplay}  ·  ${brand.domainDisplay}`,
            fontSize: 7.5,
            color: PDF_COLORS.muted,
            width: "*",
          },
          {
            text: dict.pageCounter(currentPage, pageCount),
            fontSize: 7.5,
            bold: true,
            color: PDF_COLORS.navy,
            alignment: "right",
            width: "auto",
          },
        ],
      },
    ],
  });
}
