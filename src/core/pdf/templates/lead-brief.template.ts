import type { Content, TDocumentDefinitions } from "pdfmake/interfaces";
import { PDF_COLORS } from "../branding";
import { formatPdfDateTime } from "../formatters";
import {
  loadLeadBriefPdfData,
  type LeadBriefPdfData,
} from "../providers/lead-brief.provider";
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
import { PDF_TEMPLATE_CATALOG } from "../types";

if (typeof window !== "undefined") {
  throw new Error(
    "src/core/pdf/templates/lead-brief.template.ts is server-only"
  );
}

function buildAnswerCard(
  heading: string,
  value: string | undefined,
  fallback: string
): Content {
  const isPresent = Boolean(value && value.trim());
  return {
    margin: [0, 0, 0, 8],
    unbreakable: true,
    table: {
      widths: ["*"],
      body: [
        [
          {
            stack: [
              {
                text: heading,
                font: "NotoSerif",
                fontSize: 10.5,
                bold: true,
                color: PDF_COLORS.navy,
                margin: [0, 0, 0, 3],
              },
              {
                text: isPresent ? value! : fallback,
                fontSize: 9.5,
                italics: !isPresent,
                color: isPresent ? PDF_COLORS.ink : PDF_COLORS.muted,
                lineHeight: 1.38,
              },
            ],
            margin: [11, 7, 11, 7],
          },
        ],
      ],
    },
    layout: {
      fillColor: () => PDF_COLORS.paper,
      hLineWidth: () => 0.6,
      vLineWidth: (i) => (i === 0 ? 2.2 : 0.6),
      hLineColor: () => PDF_COLORS.line,
      vLineColor: (i) =>
        i === 0 ? (isPresent ? PDF_COLORS.navy : PDF_COLORS.line) : PDF_COLORS.line,
      paddingLeft: () => 0,
      paddingRight: () => 0,
      paddingTop: () => 0,
      paddingBottom: () => 0,
    },
  };
}

function buildLeadBriefDocument(
  data: LeadBriefPdfData,
  context: PdfTemplateBuildContext
): TDocumentDefinitions {
  const { options, brand, dict, generatedAt } = context;
  const generatedAtFormatted = formatPdfDateTime(generatedAt, options.locale);
  const createdAtFormatted = formatPdfDateTime(data.createdAt, options.locale);

  const generalItems: KeyValueItem[] = [
    { label: dict.leadFields.id, value: data.id },
    { label: dict.leadFields.createdAt, value: createdAtFormatted },
    { label: dict.leadFields.source, value: data.source },
    {
      label: dict.leadFields.status,
      value: dict.leadStatuses[data.status],
      accent: data.status === "new" || data.status === "contacted",
    },
    {
      label: dict.leadFields.locale,
      value: data.leadLocale === "kk" ? "Қазақша (KK)" : "Русский (RU)",
    },
  ];

  const contactItems: KeyValueItem[] = [];
  if (data.customerName) {
    contactItems.push({ label: dict.leadFields.name, value: data.customerName });
  }
  if (data.customerPhone) {
    contactItems.push({
      label: dict.leadFields.phone,
      value: data.customerPhone,
    });
  }

  const content: Content[] = [
    buildLetterhead({
      brand,
      dict,
      title: dict.leadBriefTitle,
      subtitle: `${dict.leadFields.id}: ${data.id}`,
      badge: { text: dict.internalUseBadge, tone: "internal" },
      generatedAtFormatted,
    }),
    buildNoticeBox(dict.leadBriefConfidentialNote, "confidential"),
    buildSectionHeading(dict.leadSections.general),
    buildMetaGrid(generalItems, options.orientation === "landscape" ? 3 : 2),
  ];

  if (contactItems.length > 0) {
    content.push(
      buildSectionHeading(dict.leadSections.contacts),
      buildMetaGrid(contactItems, 2)
    );
  }

  // Structured legal intake blocks (Sections 3–7)
  content.push(
    buildAnswerCard(
      dict.leadSections.debt,
      data.debtAmount,
      dict.needsClarification
    ),
    buildAnswerCard(
      dict.leadSections.creditors,
      data.creditors,
      dict.needsClarification
    ),
    buildAnswerCard(
      dict.leadSections.overdue,
      data.overdue,
      dict.needsClarification
    ),
    buildAnswerCard(
      dict.leadSections.employment,
      data.employment,
      dict.needsClarification
    ),
    buildAnswerCard(
      dict.leadSections.goal,
      data.goal,
      dict.needsClarification
    )
  );

  // Section 8: Additional info (client message + any unmapped quiz answers)
  const additionalLines: string[] = [];
  if (data.message) {
    additionalLines.push(`${dict.leadFields.message}: ${data.message}`);
  }
  for (const extra of data.extraAnswers) {
    additionalLines.push(`${extra.label}: ${extra.value}`);
  }
  content.push(
    buildAnswerCard(
      dict.leadSections.additional,
      additionalLines.length > 0 ? additionalLines.join("\n") : undefined,
      dict.notSpecified
    )
  );

  // Section 9: Manager comment (optional, only for this PDF)
  if (options.comment) {
    content.push(
      buildCommentBox(dict.leadSections.managerComment, options.comment)
    );
  }

  content.push(buildNoticeBox(dict.leadBriefNoLegalOpinionNote, "neutral"));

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
      // Strictly non-sensitive metadata: never include client PII here.
      title: `${dict.leadBriefTitle} ${data.id}`,
      author: brand.name,
      creator: "Turan PDF Document Engine",
    },
    header: buildRunningHeader(
      brand.name,
      `${dict.leadBriefTitle} · ${data.id}`
    ),
    footer: buildRunningFooter(brand, dict),
    content,
  };
}

export const leadBriefPdfTemplate = definePdfTemplate({
  meta: {
    ...PDF_TEMPLATE_CATALOG.lead_brief,
    id: "lead_brief",
  },
  loadData: loadLeadBriefPdfData,
  buildDocument: buildLeadBriefDocument,
});
