import type { TDocumentDefinitions } from "pdfmake/interfaces";

/**
 * Renderer abstraction: allows swapping pdfmake for another PDF engine
 * in the future without touching Data Providers, Templates API, or routes.
 */
export type PdfRenderInput = {
  documentDefinition: TDocumentDefinitions;
};

export interface PdfRenderer {
  readonly name: string;
  render(input: PdfRenderInput): Promise<Buffer>;
}
