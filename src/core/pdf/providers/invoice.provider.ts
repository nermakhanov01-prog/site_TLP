import { isInvoiceError } from "@/lib/invoices/errors";
import { getInvoiceSnapshotForPdf } from "@/lib/invoices/repository";
import type { InvoiceSnapshot } from "@/lib/invoices/types";
import { PdfError } from "../errors";
import type { PdfProviderResult } from "../registry";
import type { InvoicePdfRequest, PdfNormalizedOptions } from "../types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/providers/invoice.provider.ts is server-only");
}

export type InvoicePdfData = {
  snapshot: InvoiceSnapshot;
  /** Drafts render with a watermark and without a number. */
  isDraft: boolean;
};

/**
 * Issued invoices are rendered ONLY from their immutable snapshot (never from live
 * catalog, order or company data). Drafts are rendered from the current draft + settings.
 */
export async function loadInvoicePdfData(
  request: InvoicePdfRequest,
  options: PdfNormalizedOptions
): Promise<PdfProviderResult<InvoicePdfData>> {
  void options;
  try {
    const { snapshot, isDraft } = getInvoiceSnapshotForPdf(request.source.id);
    return {
      data: { snapshot, isDraft },
      filenameEntityId: snapshot.number ?? undefined,
    };
  } catch (error) {
    if (isInvoiceError(error)) {
      throw new PdfError(
        error.code === "not_found"
          ? "not_found"
          : error.status === 503
            ? "busy"
            : "render_failed",
        error.status,
        error.publicMessage
      );
    }
    throw error;
  }
}
