import { NextRequest, NextResponse } from "next/server";
import {
  ADMIN_COOKIE,
  AdminAuthConfigError,
  AdminSessionStorageError,
  adminCookieOptions,
  createAdminSession,
  isAdminAuthenticated,
  revokeAdminSessionByToken,
  revokeAllAdminSessions,
  verifyAdminPassword,
} from "@/lib/admin-auth";
import {
  InvalidJsonError,
  enforceRateLimit,
  invalidJsonResponse,
  readJsonObject,
  rejectCrossOrigin,
} from "@/lib/http";
import {
  checkAdminLoginGuard,
  recordAdminLoginFailure,
  resetAdminLoginFailures,
  resolveClientIp,
} from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const guard = checkAdminLoginGuard(request);
  if (!guard.allowed) {
    return NextResponse.json(
      { error: "rate_limited", retryAfterSec: guard.retryAfterSec },
      {
        status: 429,
        headers: {
          "Retry-After": String(guard.retryAfterSec),
          "Cache-Control": "no-store",
        },
      }
    );
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(request, { maxBytes: 16_384 });
  } catch (err) {
    if (err instanceof InvalidJsonError) return invalidJsonResponse();
    throw err;
  }

  const password = String(body.password || "");

  let passwordOk = false;
  try {
    passwordOk = verifyAdminPassword(password);
  } catch (error) {
    if (error instanceof AdminAuthConfigError) {
      console.error("[security:admin_auth_misconfigured]", error.message);
      return NextResponse.json(
        { error: "auth_misconfigured" },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw error;
  }

  if (!passwordOk) {
    const failure = recordAdminLoginFailure(request);
    if (failure.retryAfterSec > 0) {
      return NextResponse.json(
        {
          error: "invalid_password",
          retryAfterSec: failure.retryAfterSec,
        },
        {
          status: 401,
          headers: {
            "Retry-After": String(failure.retryAfterSec),
            "Cache-Control": "no-store",
          },
        }
      );
    }
    return NextResponse.json(
      { error: "invalid_password" },
      { status: 401, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const session = createAdminSession({
      ipAddress: resolveClientIp(request),
      userAgent: request.headers.get("user-agent") || "",
    });
    resetAdminLoginFailures(request);

    const response = NextResponse.json(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } }
    );
    response.cookies.set(ADMIN_COOKIE, session.token, adminCookieOptions());
    return response;
  } catch (error) {
    if (
      error instanceof AdminSessionStorageError ||
      error instanceof AdminAuthConfigError
    ) {
      console.error("[security:admin_login_storage_unavailable]", error.code);
      return NextResponse.json(
        { error: error.code },
        { status: 503, headers: { "Cache-Control": "no-store" } }
      );
    }
    throw error;
  }
}

export async function DELETE(request: NextRequest) {
  const forbidden = rejectCrossOrigin(request);
  if (forbidden) return forbidden;

  const limited = enforceRateLimit(request, "admin-logout", 30, 60_000);
  if (limited) return limited;

  const revokeAll = request.nextUrl.searchParams.get("all") === "1";
  if (revokeAll) {
    const authed = await isAdminAuthenticated(request);
    if (!authed) {
      return NextResponse.json(
        { error: "unauthorized" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    revokeAllAdminSessions("logout_all");
  } else {
    const token = request.cookies.get(ADMIN_COOKIE)?.value;
    if (token) {
      revokeAdminSessionByToken(token, "logout");
    }
  }

  const response = NextResponse.json(
    { ok: true },
    { headers: { "Cache-Control": "no-store" } }
  );
  response.cookies.set(ADMIN_COOKIE, "", adminCookieOptions(0));
  return response;
}
