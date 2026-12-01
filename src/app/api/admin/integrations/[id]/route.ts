import { NextRequest } from "next/server";
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { getOutboxTaskDetail } from "@/lib/integrations/outbox";

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/integrations/[id]:GET",
      rateLimit: {
        prefix: "admin-integrations-detail",
        limit: 120,
        windowMs: 60_000,
      },
      requireAdmin: true,
      onUnauthorized: ({ ip, requestId }) => {
        console.warn(
          "[admin:integrations:unauthorized]",
          JSON.stringify({
            method: "GET",
            path: "/api/admin/integrations/[id]",
            ip,
            requestId,
            at: new Date().toISOString(),
          })
        );
      },
    },
    async ({ requestId }) => {
      const { id } = await context.params;
      const detail = getOutboxTaskDetail(id);
      if (!detail) {
        throw new ApiError("not_found", 404, "Задача интеграции не найдена.");
      }
      return apiJsonOk(detail, 200, { requestId });
    }
  );
}
