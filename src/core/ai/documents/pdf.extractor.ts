import { AIAbortError } from "../errors";
import { PDF_MIME } from "../limits";
import { DocumentError } from "./errors";
import { clipText, normalizeText } from "./text";
import type { DocumentExtractor } from "./types";

export const MAX_PDF_PAGES = 25;
const SCANNED_TEXT_THRESHOLD = 40;

/**
 * PDF → text via unpdf (pdf.js). PDFs without a text layer are reported as `scanned`, so the
 * OpenAI provider can pass the original file to the model for visual reading.
 */
export const pdfExtractor: DocumentExtractor = {
  id: "pdf",
  mimeTypes: [PDF_MIME],

  matches(buf) {
    return buf.subarray(0, 1024).toString("latin1").includes("%PDF-");
  },

  async extract(buf, { maxChars, signal }) {
    if (signal?.aborted) throw new AIAbortError();
    const { getDocumentProxy } = await import("unpdf");

    let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
    try {
      pdf = await getDocumentProxy(new Uint8Array(buf));
    } catch (error) {
      const name = (error as { name?: string })?.name;
      throw new DocumentError(
        name === "PasswordException" ? "encrypted" : "corrupt"
      );
    }

    try {
      const totalPages = pdf.numPages;
      if (!totalPages || totalPages <= 0) {
        throw new DocumentError("empty");
      }
      const pagesToRead = Math.min(totalPages, MAX_PDF_PAGES);
      const chunks: string[] = [];
      let length = 0;
      let truncated = totalPages > pagesToRead;

      for (let pageNumber = 1; pageNumber <= pagesToRead; pageNumber++) {
        if (signal?.aborted) throw new AIAbortError();
        const page = await pdf.getPage(pageNumber);
        const content = await page.getTextContent();
        let pageText = "";
        for (const item of content.items) {
          if ("str" in item) {
            pageText += item.str;
            pageText += item.hasEOL ? "\n" : " ";
          }
        }
        const normalized = normalizeText(pageText);
        if (normalized) {
          chunks.push(normalized);
          length += normalized.length + 2;
        }
        if (length > maxChars * 1.2) {
          truncated = truncated || pageNumber < pagesToRead;
          break;
        }
      }

      const full = normalizeText(chunks.join("\n\n"));
      const clipped = clipText(full, maxChars);
      const scanned = full.length < SCANNED_TEXT_THRESHOLD;

      return {
        text: scanned ? "" : clipped.text,
        pages: totalPages,
        truncated: !scanned && (truncated || clipped.truncated),
        scanned,
      };
    } finally {
      await pdf.loadingTask.destroy().catch(() => undefined);
    }
  },
};
