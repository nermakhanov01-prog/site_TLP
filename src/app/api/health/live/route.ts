import { NextRequest } from "next/server";
import { apiJsonOk } from "@/lib/api/handler";
import { deriveRequestTrace } from "@/lib/observability/context";
import { isProcessShuttingDown } from "@/lib/observability/shutdown";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Public liveness probe.
 * Returns minimal status with zero configuration disclosure and never writes to SQLite.
 */
export async function GET(request: NextRequest) {
  const { requestId, correlationId } = deriveRequestTrace(request);
  const shuttingDown = isProcessShuttingDown();

  return apiJsonOk(
    {
      status: shuttingDown ? "shutting_down" : "ok",
      timestamp: new Date().toISOString(),
    },
    shuttingDown ? 503 : 200,
    { requestId, correlationId }
  );
}
