import { NextRequest, NextResponse } from "next/server";
import { pdfEngine } from "@/core/pdf";
import {
  MAX_REQUEST_BYTES,
  PDF_RATE_LIMIT_MAX,
  PDF_RATE_LIMIT_WINDOW_MS,
} from "@/core/pdf/limits";
import { runApiRoute } from "@/lib/api/handler";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/documents/pdf",
      rateLimit: {
        prefix: "pdf-gen",
        limit: PDF_RATE_LIMIT_MAX,
        windowMs: PDF_RATE_LIMIT_WINDOW_MS,
        message:
          "Превышен лимит запросов на генерацию PDF. Подождите минуту.",
      },
      requireAdmin: true,
      mutation: true,
      body: { maxBytes: MAX_REQUEST_BYTES, requireObject: true },
    },
    async ({ body, requestId }) => {
      const generated = await pdfEngine.generate(
        body as Record<string, unknown>,
        { isAdmin: true }
      );
      const encodedName = encodeURIComponent(generated.filename);
      const bytes = new Uint8Array(generated.buffer);

      return new NextResponse(bytes, {
        status: 200,
        headers: {
          "Content-Type": generated.contentType,
          "Content-Disposition": `attachment; filename="${generated.filename}"; filename*=UTF-8''${encodedName}`,
          "Content-Length": String(generated.byteLength),
          "Cache-Control": "private, no-store",
          "X-Content-Type-Options": "nosniff",
          "X-Pdf-Filename": generated.filename,
          "X-Request-Id": requestId,
        },
      });
    }
  );
}
