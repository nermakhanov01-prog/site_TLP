import { NextRequest } from "next/server";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { getClientsWithStats } from "@/lib/clients";

export async function GET(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/clients:GET",
      rateLimit: {
        prefix: "admin-clients-read",
        limit: 120,
        windowMs: 60_000,
      },
      requireAdmin: true,
    },
    async ({ requestId }) => {
      return apiJsonOk(await getClientsWithStats(), 200, { requestId });
    }
  );
}
