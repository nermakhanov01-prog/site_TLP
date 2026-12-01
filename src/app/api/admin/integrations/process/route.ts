import { NextRequest } from "next/server";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { getOutboxSummary } from "@/lib/integrations/outbox";
import { getDefaultOutboxWorker } from "@/lib/integrations/worker";
import { resolveClientIp } from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/integrations/process:POST",
      rateLimit: {
        prefix: "admin-integrations-process",
        limit: 20,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
      onUnauthorized: ({ ip, requestId }) => {
        console.warn(
          "[admin:integrations:unauthorized]",
          JSON.stringify({
            method: "POST",
            path: "/api/admin/integrations/process",
            ip,
            requestId,
            at: new Date().toISOString(),
          })
        );
      },
    },
    async ({ requestId }) => {
      const worker = getDefaultOutboxWorker();
      const { recovered, processed } = await worker.drainDue(5);
      const summary = getOutboxSummary();

      console.info(
        "[admin:integrations:audit]",
        JSON.stringify({
          requestId,
          action: "process_due",
          recovered,
          processed,
          ip: resolveClientIp(request),
          at: new Date().toISOString(),
        })
      );

      return apiJsonOk({ ok: true, recovered, processed, summary }, 200, {
        requestId,
      });
    }
  );
}
