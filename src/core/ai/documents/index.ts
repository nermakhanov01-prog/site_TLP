import { DocumentExtractorRegistry } from "./registry";

export { DocumentError } from "./errors";
export { docxExtractor } from "./docx.extractor";
export { MAX_PDF_PAGES, pdfExtractor } from "./pdf.extractor";
export {
  builtinExtractors,
  createDocumentDataUrlValidator,
  DocumentExtractorRegistry,
} from "./registry";
export type { DocumentExtractOptions, DocumentExtractor } from "./types";

const defaultRegistry = new DocumentExtractorRegistry();

/** Convenience helpers that use the built-in extractors (PDF, DOCX). */
export const extractDocument = defaultRegistry.extract.bind(defaultRegistry);
export const resolveDocumentAttachments =
  defaultRegistry.resolve.bind(defaultRegistry);
