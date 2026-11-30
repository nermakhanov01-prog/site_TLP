/**
 * Shared limits and supported file formats of the AI core.
 *
 * This module must stay free of server-only imports: the browser chat widget imports it,
 * so the client and the server can never drift apart on limits or accepted formats.
 */

export const MAX_ATTACHMENTS = 3;
export const MAX_MESSAGE_CHARS = 4_000;
export const MAX_HISTORY_MESSAGES = 10;

/** Max base64 length of a single image/document data URL */
export const MAX_DATA_CHARS = 6_000_000;
/**
 * Total base64 budget for all attachments of one request.
 * Keeps the whole JSON body safely below the 10 MB Next.js middleware body limit.
 */
export const MAX_TOTAL_DATA_CHARS = 6_500_000;
/** Budget the browser stays under (a bit lower than the server's, to leave room for text) */
export const CLIENT_TOTAL_DATA_CHARS = 6_000_000;

/** Raw size limits applied before a file is uploaded */
export const MAX_DOCUMENT_BYTES = 4 * 1024 * 1024;
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** Text limits */
export const MAX_TEXT_ATTACHMENT_CHARS = 15_000;
export const MAX_DOCUMENT_TEXT_CHARS = 15_000;
export const MAX_TOTAL_DOCUMENT_TEXT_CHARS = 24_000;

/** History keeps only a few recent images/texts so follow-up questions stay in context. */
export const MAX_HISTORY_IMAGES = 2;
export const MAX_HISTORY_TEXT_ATTACHMENTS = 4;
export const MAX_HISTORY_DATA_CHARS = 2_500_000;

export const PDF_MIME = "application/pdf";
export const DOCX_MIME =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

export type DocumentFormat = {
  id: string;
  mime: string;
  extensions: string[];
};

/**
 * Document formats the platform can read. To support a new format add it here AND register
 * a matching `DocumentExtractor` (see `documents/`) — the widget picks it up automatically.
 */
export const DOCUMENT_FORMATS: readonly DocumentFormat[] = [
  { id: "pdf", mime: PDF_MIME, extensions: [".pdf"] },
  { id: "docx", mime: DOCX_MIME, extensions: [".docx"] },
];

export const DOCUMENT_MIME_TYPES: string[] = DOCUMENT_FORMATS.map((f) => f.mime);

/** Matches a browser `File` (MIME type and/or file name) to a supported document format. */
export function findDocumentFormat(
  mime: string,
  fileName: string
): DocumentFormat | null {
  const type = mime.toLowerCase();
  const name = fileName.toLowerCase();
  return (
    DOCUMENT_FORMATS.find(
      (f) => f.mime === type || f.extensions.some((ext) => name.endsWith(ext))
    ) ?? null
  );
}

/** Value for `<input type="file" accept="...">` */
export const FILE_INPUT_ACCEPT = [
  "image/*",
  ".heic",
  ".heif",
  ...DOCUMENT_FORMATS.flatMap((f) => f.extensions),
  ".txt",
  ".md",
  ".csv",
  ".json",
  ".xml",
  ".html",
].join(",");
