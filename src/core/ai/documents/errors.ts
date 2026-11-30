import type { AIDocumentError } from "../types";

export class DocumentError extends Error {
  readonly code: AIDocumentError;

  constructor(code: AIDocumentError) {
    super(code);
    this.name = "DocumentError";
    this.code = code;
  }
}
