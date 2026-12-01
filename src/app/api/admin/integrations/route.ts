import { NextRequest } from "next/server";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import {
  getOutboxSummary,
  listOutboxTasks,
  type OutboxFilter,
} from "@/lib/integrations/outbox";
import { inspectIntegrationsConfig } from "@/lib/integrations/sanitize";
import type { OutboxDestination } from "@/lib/integrations/types";

export async function GET(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/integrations:GET",
      rateLimit: {
        prefix: "admin-integrations-read",
        limit: 120,
        windowMs: 60_000,
      },
      requireAdmin: true,
      onUnauthorized: ({ ip, requestId }) => {
        console.warn(
          "[admin:integrations:unauthorized]",
          JSON.stringify({
            method: "GET",
            path: "/api/admin/integrations",
            ip,
            requestId,
            at: new Date().toISOString(),
          })
        );
      },
    },
    ({ requestId }) => {
      const url = new URL(request.url);
      const filter = (url.searchParams.get("filter") || "all") as OutboxFilter;
      const rawDest = url.searchParams.get("destination") || "";
      const destination =
        rawDest === "bitrix24" || rawDest === "telegram"
          ? (rawDest as OutboxDestination)
          : undefined;
      const entityId = url.searchParams.get("entityId") || undefined;
      const limitParam = Number(url.searchParams.get("limit") || "100");
      const limit = Number.isFinite(limitParam) ? limitParam : 100;

      const summary = getOutboxSummary();
      const tasks = listOutboxTasks({ filter, destination, entityId, limit });
      const config = inspectIntegrationsConfig();

      return apiJsonOk({ summary, config, tasks }, 200, { requestId });
    }
  );
}
