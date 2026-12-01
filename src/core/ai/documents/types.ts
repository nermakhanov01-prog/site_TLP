import type { AIExtractedDocument } from "../types";

export type DocumentExtractOptions = {
  /** Max characters of text to return */
  maxChars: number;
  /** Aborted when the client disconnects */
  signal?: AbortSignal;
};

/**
 * Plugin that turns one document format into plain text for the model.
 * Register it with `engine.registerExtractor()` (or pass `extractors` to `createAIEngine`).
 *
 * Contract:
 * - `matches` checks the file's magic bytes, so a renamed/forged file never reaches the parser;
 * - `extract` may throw `DocumentError` (or any error → reported as "corrupt"); it must not hang —
 *   the registry enforces a timeout, but parsers should still bound their own work.
 */
export type DocumentExtractor = {
  id: string;
  /** MIME types accepted for this extractor in `data:` URLs (see `DOCUMENT_FORMATS`) */
  mimeTypes: string[];
  matches(buf: Buffer): boolean;
  extract(
    buf: Buffer,
    options: DocumentExtractOptions
  ): Promise<AIExtractedDocument>;
};
