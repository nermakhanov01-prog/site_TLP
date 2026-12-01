import { NextRequest } from "next/server";
import {
  getCompanySettings,
  missingCompanyFields,
  parseCompanySettingsInput,
  updateCompanySettings,
} from "@/lib/invoices/company";
import { extractIfUpdatedAt, jsonOk, runInvoiceRoute } from "@/lib/invoices/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  return runInvoiceRoute(request, { kind: "read", mutation: false }, () => {
    const settings = getCompanySettings();
    return jsonOk({ settings, missing: missingCompanyFields(settings) });
  });
}

export async function PUT(request: NextRequest) {
  return runInvoiceRoute(
    request,
    { kind: "write", mutation: true, body: true },
    ({ body }) => {
      const { ifUpdatedAt, payload } = extractIfUpdatedAt(request, body);
      const settings = updateCompanySettings(
        parseCompanySettingsInput(payload),
        { ifUpdatedAt }
      );
      return jsonOk({ settings, missing: missingCompanyFields(settings) });
    }
  );
}
