import { NextRequest } from "next/server";
import { isAdminAuthenticated } from "@/lib/admin-auth";
import { apiJsonOk } from "@/lib/api/handler";
import { deriveRequestTrace } from "@/lib/observability/context";
import { collectSystemHealthSnapshot } from "@/lib/observability/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Readiness probe.
 * - Strictly read-only (never writes business rows to SQLite or calls paid AI APIs).
 * - Public callers receive minimal status ONLY (`status`, `timestamp`, `requestId`) without config details.
 * - Authorized administrators may request `?details=1` for full system diagnostics.
 */
export async function GET(request: NextRequest) {
  const { requestId, correlationId } = deriveRequestTrace(request);
  const snapshot = collectSystemHealthSnapshot({ evaluateAlerts: true });
  const httpStatus = snapshot.ready ? 200 : 503;

  const wantsDetails = request.nextUrl.searchParams.get("details") === "1";
  if (wantsDetails && (await isAdminAuthenticated(request))) {
    return apiJsonOk(
      {
        status: snapshot.ready ? "ready" : "not_ready",
        requestId,
        diagnostics: snapshot,
      },
      httpStatus,
      { requestId, correlationId }
    );
  }

  return apiJsonOk(
    {
      status: snapshot.ready ? "ready" : "not_ready",
      timestamp: snapshot.timestamp,
      requestId,
    },
    httpStatus,
    { requestId, correlationId }
  );
}
