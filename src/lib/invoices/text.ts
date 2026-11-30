import { assertSafeUserText } from "@/core/pdf/validation";
import { isPdfError } from "@/core/pdf/errors";
import { InvoiceError } from "./errors";

/**
 * User text validation shared with the PDF engine (control chars, markup, length).
 * URLs are rejected (no arbitrary links in documents) unless explicitly allowed.
 */
export function safeText(
  raw: unknown,
  field: string,
  maxChars: number,
  options?: { required?: boolean; allowUrls?: boolean }
): string {
  let value: string;
  try {
    value = assertSafeUserText(raw, field, maxChars, {
      allowUrls: options?.allowUrls,
    });
  } catch (error) {
    if (isPdfError(error)) {
      throw new InvoiceError("invalid_request", 400, error.publicMessage, {
        fields: [field],
      });
    }
    throw error;
  }
  if (options?.required && !value) {
    throw new InvoiceError("invalid_request", 400, `Поле «${field}» обязательно`, {
      fields: [field],
    });
  }
  return value;
}
