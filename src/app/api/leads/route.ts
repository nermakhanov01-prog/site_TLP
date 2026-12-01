import { NextRequest } from "next/server";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { getLeads } from "@/lib/leads";

export async function GET(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/leads:GET",
      rateLimit: {
        prefix: "admin-leads-read",
        limit: 120,
        windowMs: 60_000,
      },
      requireAdmin: true,
    },
    async ({ requestId }) => {
      return apiJsonOk(await getLeads(), 200, { requestId });
    }
  );
}
