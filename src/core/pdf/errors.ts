export type PdfErrorCode =
  | "invalid_json"
  | "invalid_request"
  | "unsupported_template"
  | "incompatible_source"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "payload_too_large"
  | "limit_exceeded"
  | "rate_limited"
  | "busy"
  | "pdf_too_large"
  | "render_failed";

export class PdfError extends Error {
  readonly code: PdfErrorCode;
  readonly status: number;
  readonly publicMessage: string;
  readonly retryAfterSec?: number;

  constructor(
    code: PdfErrorCode,
    status: number,
    publicMessage: string,
    options?: { retryAfterSec?: number; cause?: unknown }
  ) {
    super(publicMessage);
    this.name = "PdfError";
    this.code = code;
    this.status = status;
    this.publicMessage = publicMessage;
    this.retryAfterSec = options?.retryAfterSec;
    if (options?.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

export function isPdfError(error: unknown): error is PdfError {
  return error instanceof PdfError;
}
