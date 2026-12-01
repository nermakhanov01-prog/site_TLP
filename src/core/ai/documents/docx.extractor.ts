import { AIAbortError } from "../errors";
import { DOCX_MIME } from "../limits";
import { DocumentError } from "./errors";
import { clipText, normalizeText } from "./text";
import type { DocumentExtractor } from "./types";
import { assertSafeZip, isZip } from "./zip";

/** DOCX → plain text via mammoth, with a zip-bomb check before the archive is inflated. */
export const docxExtractor: DocumentExtractor = {
  id: "docx",
  mimeTypes: [DOCX_MIME],

  matches: isZip,

  async extract(buf, { maxChars, signal }) {
    if (signal?.aborted) throw new AIAbortError();
    assertSafeZip(buf);

    const mammothModule = await import("mammoth");
    if (signal?.aborted) throw new AIAbortError();
    const extractRawText =
      mammothModule.extractRawText ??
      (mammothModule as unknown as { default: typeof mammothModule }).default
        ?.extractRawText;

    let value = "";
    try {
      const result = await extractRawText({ buffer: buf });
      value = result.value;
    } catch {
      throw new DocumentError("corrupt");
    }

    const full = normalizeText(value);
    if (!full) throw new DocumentError("empty");
    const clipped = clipText(full, maxChars);
    return { text: clipped.text, truncated: clipped.truncated, scanned: false };
  },
};
