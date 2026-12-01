export type InvoiceErrorCode =
  | "invalid_request"
  | "invalid_json"
  | "payload_too_large"
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "rate_limited"
  | "busy"
  | "module_not_migrated"
  | "company_incomplete"
  | "limit_exceeded"
  | "pdf_failed"
  | "integrity_failed"
  | "internal";

export class InvoiceError extends Error {
  readonly code: InvoiceErrorCode;
  readonly status: number;
  readonly publicMessage: string;
  readonly fields?: string[];
  readonly retryAfterSec?: number;

  constructor(
    code: InvoiceErrorCode,
    status: number,
    publicMessage: string,
    options?: { fields?: string[]; retryAfterSec?: number }
  ) {
    super(publicMessage);
    this.name = "InvoiceError";
    this.code = code;
    this.status = status;
    this.publicMessage = publicMessage;
    this.fields = options?.fields;
    this.retryAfterSec = options?.retryAfterSec;
  }
}

export function isInvoiceError(error: unknown): error is InvoiceError {
  return error instanceof InvoiceError;
}
