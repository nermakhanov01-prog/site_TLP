import { AIAbortError, isAbortError, logSafeAIDiagnostic } from "../errors";
import {
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_TOTAL_DOCUMENT_TEXT_CHARS,
} from "../limits";
import type {
  AIAttachment,
  AIDocumentError,
  AIExtractedDocument,
} from "../types";
import { docxExtractor } from "./docx.extractor";
import { DocumentError } from "./errors";
import { pdfExtractor } from "./pdf.extractor";
import { withTimeout } from "./text";
import type { DocumentExtractor } from "./types";

const EXTRACT_TIMEOUT_MS = 15_000;

export const builtinExtractors: DocumentExtractor[] = [
  pdfExtractor,
  docxExtractor,
];

function decodeDataUrl(dataUrl: string): Buffer {
  const comma = dataUrl.indexOf(",");
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Buffer.from(base64, "base64");
}

/**
 * Holds the document extractors of an engine and runs them for `document` attachments.
 * Same idea as `ToolRegistry`/`ProviderRouter`: the engine knows the interface, not the formats.
 */
export class DocumentExtractorRegistry {
  private readonly extractors = new Map<string, DocumentExtractor>();

  constructor(extractors: DocumentExtractor[] = builtinExtractors) {
    for (const extractor of extractors) this.register(extractor);
  }

  register(extractor: DocumentExtractor): this {
    this.extractors.set(extractor.id, extractor);
    return this;
  }

  unregister(id: string): boolean {
    return this.extractors.delete(id);
  }

  list(): DocumentExtractor[] {
    return [...this.extractors.values()];
  }

  /** MIME types accepted for `document` attachments (used to validate data URLs) */
  mimeTypes(): string[] {
    return this.list().flatMap((e) => e.mimeTypes);
  }

  /**
   * Extracts text from a document data URL.
   * Propagates `AIAbortError` on client abort; document format/parse failures are returned via `error`.
   */
  async extract(
    attachment: Pick<AIAttachment, "data">,
    maxChars = MAX_DOCUMENT_TEXT_CHARS,
    signal?: AbortSignal
  ): Promise<AIExtractedDocument> {
    if (signal?.aborted) {
      throw new AIAbortError();
    }
    try {
      const buf = decodeDataUrl(attachment.data);
      if (buf.length === 0) throw new DocumentError("empty");
      if (buf.length > MAX_DOCUMENT_BYTES) throw new DocumentError("too_large");

      const extractor = this.list().find((e) => e.matches(buf));
      if (!extractor) throw new DocumentError("unsupported");

      return await withTimeout(
        extractor.extract(buf, { maxChars, signal }),
        EXTRACT_TIMEOUT_MS,
        signal
      );
    } catch (error) {
      if (isAbortError(error) || signal?.aborted) {
        throw error instanceof AIAbortError ? error : new AIAbortError();
      }
      const code: AIDocumentError =
        error instanceof DocumentError ? error.code : "corrupt";
      if (!(error instanceof DocumentError) && process.env.AI_DEBUG === "1") {
        // Log only safe metadata — never document contents or filename PII
        logSafeAIDiagnostic("documents", error, { code });
      }
      return { text: "", truncated: false, scanned: false, error: code };
    }
  }

  /**
   * Runs extraction for every `document` attachment and returns a new attachment list.
   * Raw data is dropped after extraction, except for scanned PDFs (kept for native PDF vision input).
   */
  async resolve(
    attachments: AIAttachment[],
    signal?: AbortSignal
  ): Promise<AIAttachment[]> {
    if (signal?.aborted) {
      throw new AIAbortError();
    }
    const documentCount = attachments.filter((a) => a.kind === "document").length;
    if (documentCount === 0) return attachments;

    const perDocLimit = Math.min(
      MAX_DOCUMENT_TEXT_CHARS,
      Math.floor(MAX_TOTAL_DOCUMENT_TEXT_CHARS / documentCount)
    );

    return Promise.all(
      attachments.map(async (attachment): Promise<AIAttachment> => {
        if (signal?.aborted) throw new AIAbortError();
        if (attachment.kind !== "document" || attachment.extracted) {
          return attachment;
        }
        const extracted = await this.extract(attachment, perDocLimit, signal);
        const keepRaw =
          extracted.scanned && /^data:application\/pdf;/i.test(attachment.data);
        return {
          ...attachment,
          data: keepRaw ? attachment.data : "[document]",
          extracted,
        };
      })
    );
  }
}

/** Builds a validator for `data:<mime>;base64,...` document URLs from the allowed MIME types. */
export function createDocumentDataUrlValidator(
  mimeTypes: string[]
): (value: string, maxChars: number) => boolean {
  const escaped = mimeTypes.map((m) => m.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&"));
  const re = new RegExp(
    `^data:(${escaped.join("|")});base64,[A-Za-z0-9+/=\\r\\n]+$`,
    "i"
  );
  return (value, maxChars) =>
    Boolean(value) && value.length <= maxChars && mimeTypes.length > 0 && re.test(value);
}
