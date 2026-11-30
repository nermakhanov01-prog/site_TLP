import { createPdfEngine } from "./engine";
import { invoicePdfTemplate } from "./templates/invoice.template";
import { leadBriefPdfTemplate } from "./templates/lead-brief.template";
import { orderPdfTemplate } from "./templates/order.template";
import { ordersSummaryPdfTemplate } from "./templates/orders-summary.template";
import { priceListPdfTemplate } from "./templates/price-list.template";
import { quotePdfTemplate } from "./templates/quote.template";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/index.ts is server-only");
}

export { createPdfEngine, PdfDocumentEngine } from "./engine";
export { isPdfError, PdfError, type PdfErrorCode } from "./errors";
export { assertPdfAccess, assertSameOriginRequest } from "./permissions";
export { definePdfTemplate, PdfTemplateRegistry } from "./registry";
export { PdfMakeRenderer } from "./renderers/pdfmake.renderer";
export type { PdfRenderer, PdfRenderInput } from "./renderers/renderer.interface";
export { validatePdfGenerateRequest } from "./validation";
export { orderPdfTemplate } from "./templates/order.template";
export { quotePdfTemplate } from "./templates/quote.template";
export { priceListPdfTemplate } from "./templates/price-list.template";
export { leadBriefPdfTemplate } from "./templates/lead-brief.template";
export { ordersSummaryPdfTemplate } from "./templates/orders-summary.template";
export { invoicePdfTemplate } from "./templates/invoice.template";

/**
 * Singleton PDF Document Engine with all 6 templates (incl. invoice) registered.
 */
export const pdfEngine = createPdfEngine({
  templates: [
    orderPdfTemplate,
    quotePdfTemplate,
    priceListPdfTemplate,
    leadBriefPdfTemplate,
    ordersSummaryPdfTemplate,
    invoicePdfTemplate,
  ],
});
