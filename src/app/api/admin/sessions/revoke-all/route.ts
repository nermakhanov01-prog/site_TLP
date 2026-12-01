import { NextRequest } from "next/server";
import {
  ADMIN_COOKIE,
  adminCookieOptions,
  revokeAllAdminSessions,
} from "@/lib/admin-auth";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/sessions/revoke-all",
      rateLimit: {
        prefix: "admin-sessions-revoke",
        limit: 20,
        windowMs: 60_000,
      },
      requireAdmin: true,
      mutation: true,
    },
    ({ requestId }) => {
      const revokedCount = revokeAllAdminSessions("logout_all");
      const response = apiJsonOk({ ok: true, revokedCount }, 200, { requestId });
      response.cookies.set(ADMIN_COOKIE, "", adminCookieOptions(0));
      return response;
    }
  );
}
