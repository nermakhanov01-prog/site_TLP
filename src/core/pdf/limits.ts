/**
 * Centralized limits for the PDF Document Engine (MVP).
 * Kept free of server-only imports so UI components can display exact limits.
 */

export const MAX_QUOTE_ITEMS = 30;
export const MAX_QUOTE_QTY_PER_ITEM = 20;
export const MAX_SUMMARY_ORDERS = 50;
export const MAX_PRICE_LIST_ITEMS = 100;
export const MAX_COMMENT_CHARS = 1000;
export const MAX_CUSTOMER_NAME_CHARS = 120;
export const MAX_ENTITY_ID_CHARS = 128;

/** HTTP JSON request body limit (64 KiB). */
export const MAX_REQUEST_BYTES = 64 * 1024;

/** Maximum generated PDF buffer size (10 MiB). */
export const MAX_PDF_BYTES = 10 * 1024 * 1024;

/** Maximum concurrent PDF renders per Node.js process (no unbounded queue). */
export const MAX_CONCURRENT_RENDERS = 2;

/** Per-IP rate limit for POST /api/documents/pdf. */
export const PDF_RATE_LIMIT_MAX = 20;
export const PDF_RATE_LIMIT_WINDOW_MS = 60_000;

/** Soft render time budget in milliseconds. */
export const PDF_RENDER_TIMEOUT_MS = 15_000;

/** Invoice module: per-IP limits for invoice API routes. */
export const INVOICE_READ_RATE_LIMIT_MAX = 240;
export const INVOICE_WRITE_RATE_LIMIT_MAX = 60;
export const INVOICE_ISSUE_RATE_LIMIT_MAX = 20;
export const INVOICE_RATE_LIMIT_WINDOW_MS = 60_000;
