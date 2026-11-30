import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE,
  adminCookieOptions,
  isAdminAuthenticated,
  revokeAllAdminSessions,
} from "@/lib/admin-auth";
import { enforceRateLimit, rejectCrossOrigin } from "@/lib/http";

export async function POST(request: NextRequest) {
  const limited = enforceRateLimit(request, "admin-sessions-revoke", 20, 60_000);
  if (limited) return limited;

  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const authed = await isAdminAuthenticated(request);
  if (!authed) {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  const revokedCount = revokeAllAdminSessions("logout_all");
  const response = NextResponse.json(
    { ok: true, revokedCount },
    { headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(ADMIN_COOKIE, "", adminCookieOptions(0));
  return response;
}
