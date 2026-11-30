import type { Content, DynamicContent } from "pdfmake/interfaces";
import { PDF_COLORS, type PdfCompanyBrand } from "../branding";
import type { PdfDictionary } from "../dictionary";

export type PdfLetterheadInput = {
  brand: PdfCompanyBrand;
  dict: PdfDictionary;
  title: string;
  subtitle?: string;
  badge?: {
    text: string;
    tone: "internal" | "neutral" | "gold";
  };
  generatedAtFormatted: string;
  /** Overrides the default "document date" caption above the date on the right. */
  dateLabel?: string;
};

const LOGO_BG_NAVY = "#0B1F3A";

/**
 * Full corporate letterhead placed at the top of page 1.
 * `public/logo.jpg` has a solid `#0B1F3A` background, so placing it inside a
 * matching `#0B1F3A` navy band integrates it cleanly with zero visible seam.
 */
export function buildLetterhead(input: PdfLetterheadInput): Content {
  const { brand, dict, title, subtitle, badge, generatedAtFormatted } = input;

  const leftBrandBlock: Content = brand.logoDataUrl
    ? {
        columns: [
          {
            image: brand.logoDataUrl,
            fit: [48, 48],
            width: 52,
          },
          {
            width: "*",
            margin: [10, 8, 0, 0],
            stack: [
              {
                text: brand.name.toUpperCase(),
                font: "NotoSerif",
                fontSize: 12.5,
                bold: true,
                color: PDF_COLORS.goldLight,
                characterSpacing: 0.5,
                noWrap: true,
              },
              {
                text: dict.brandSubtitle,
                fontSize: 8.5,
                color: "#CBD5E1",
                margin: [0, 3, 0, 0],
              },
            ],
          },
        ],
      }
    : {
        margin: [2, 4, 0, 4],
        stack: [
          {
            text: brand.name.toUpperCase(),
            font: "NotoSerif",
            fontSize: 14,
            bold: true,
            color: PDF_COLORS.goldLight,
            characterSpacing: 0.8,
          },
          {
            text: dict.brandSubtitle,
            fontSize: 8.5,
            color: "#CBD5E1",
            margin: [0, 3, 0, 0],
          },
        ],
      };

  const rightContactsBlock: Content = {
    alignment: "right",
    margin: [0, 3, 0, 0],
    stack: [
      {
        text: brand.phoneDisplay,
        fontSize: 9.2,
        bold: true,
        color: PDF_COLORS.white,
      },
      {
        text: `${brand.email}  ·  ${brand.domainDisplay}`,
        fontSize: 7.8,
        color: "#CBD5E1",
        margin: [0, 2, 0, 0],
      },
      {
        text: brand.address,
        fontSize: 7.2,
        color: "#94A3B8",
        margin: [0, 2, 0, 0],
      },
    ],
  };

  const headerBand: Content = {
    table: {
      widths: ["*"],
      body: [
        [
          {
            fillColor: LOGO_BG_NAVY,
            margin: [12, 10, 12, 10],
            columns: [
              { width: "57%", ...leftBrandBlock },
              { width: "43%", ...rightContactsBlock },
            ],
          },
        ],
      ],
    },
    layout: {
      hLineWidth: (i, node) => (i === node.table.body.length ? 2.2 : 0),
      vLineWidth: () => 0,
      hLineColor: () => PDF_COLORS.gold,
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
    margin: [0, 0, 0, 13],
  };

  const badgeNode: Content | null = badge
    ? {
        table: {
          widths: ["auto"],
          body: [
            [
              {
                text: badge.text,
                fontSize: 7.5,
                bold: true,
                characterSpacing: 0.3,
                color:
                  badge.tone === "internal"
                    ? PDF_COLORS.danger
                    : badge.tone === "gold"
                      ? PDF_COLORS.goldDim
                      : PDF_COLORS.muted,
                fillColor:
                  badge.tone === "internal"
                    ? PDF_COLORS.dangerBg
                    : PDF_COLORS.ivory,
                margin: [8, 3, 8, 3],
              },
            ],
          ],
        },
        layout: {
          hLineWidth: () => 0.6,
          vLineWidth: () => 0.6,
          hLineColor: () =>
            badge.tone === "internal"
              ? PDF_COLORS.dangerBorder
              : PDF_COLORS.line,
          vLineColor: () =>
            badge.tone === "internal"
              ? PDF_COLORS.dangerBorder
              : PDF_COLORS.line,
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: () => 0,
          paddingBottom: () => 0,
        },
        margin: [0, 0, 0, 8],
      }
    : null;

  const titleRow: Content = {
    columns: [
      {
        width: "*",
        stack: [
          ...(badgeNode ? [badgeNode] : []),
          {
            text: title,
            font: "NotoSerif",
            fontSize: 20,
            bold: true,
            color: PDF_COLORS.navy,
          },
          ...(subtitle
            ? [
                {
                  text: subtitle,
                  fontSize: 9,
                  color: PDF_COLORS.muted,
                  margin: [0, 2, 0, 0] as [number, number, number, number],
                },
              ]
            : []),
        ],
      },
      {
        width: "auto",
        alignment: "right",
        margin: [12, 4, 0, 0],
        stack: [
          {
            text: (input.dateLabel ?? dict.documentDate).toUpperCase(),
            fontSize: 7.2,
            color: PDF_COLORS.muted,
            characterSpacing: 0.5,
          },
          {
            text: generatedAtFormatted,
            fontSize: 9.2,
            bold: true,
            color: PDF_COLORS.ink,
            margin: [0, 2, 0, 0],
          },
        ],
      },
    ],
    margin: [0, 0, 0, 7],
  };

  const accentDivider: Content = {
    canvas: [
      {
        type: "line",
        x1: 0,
        y1: 0,
        x2: 52,
        y2: 0,
        lineWidth: 1.8,
        lineColor: PDF_COLORS.gold,
      },
    ],
    margin: [0, 0, 0, 11],
  };

  return {
    stack: [headerBand, titleRow, accentDivider],
  };
}

/**
 * Slim running header rendered automatically on pages 2+.
 */
export function buildRunningHeader(
  brandName: string,
  documentTitle: string
): DynamicContent {
  return (currentPage: number): Content => {
    if (currentPage <= 1) {
      return { text: "" };
    }
    return {
      margin: [40, 14, 40, 0],
      stack: [
        {
          columns: [
            {
              text: brandName.toUpperCase(),
              font: "NotoSerif",
              fontSize: 8.5,
              bold: true,
              color: PDF_COLORS.navy,
              characterSpacing: 0.6,
              width: "*",
            },
            {
              text: documentTitle,
              fontSize: 8,
              color: PDF_COLORS.muted,
              alignment: "right",
              width: "auto",
            },
          ],
        },
        {
          table: {
            widths: ["*"],
            body: [[{ text: "", margin: [0, 4, 0, 0] }]],
          },
          layout: {
            hLineWidth: (i) => (i === 1 ? 0.6 : 0),
            vLineWidth: () => 0,
            hLineColor: () => PDF_COLORS.line,
            paddingLeft: () => 0,
            paddingRight: () => 0,
            paddingTop: () => 0,
            paddingBottom: () => 0,
          },
        },
      ],
    };
  };
}
