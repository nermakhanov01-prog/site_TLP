import { NextRequest } from "next/server";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { collectSystemHealthSnapshot } from "@/lib/observability/health";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Admin-only detailed System Health snapshot for the «Состояние системы» tab.
 * Read-only: never writes business records to SQLite and never invokes OpenAI.
 */
export async function GET(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/system/health:GET",
      requireAdmin: true,
      mutation: false,
      rateLimit: {
        prefix: "admin-system-health",
        limit: 120,
        windowMs: 60_000,
      },
    },
    ({ requestId, correlationId }) => {
      const snapshot = collectSystemHealthSnapshot({ evaluateAlerts: true });
      return apiJsonOk(snapshot, 200, { requestId, correlationId });
    }
  );
}
