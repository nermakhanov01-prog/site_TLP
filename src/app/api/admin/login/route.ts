import { NextRequest } from "next/server";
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
import { ApiError } from "@/lib/api/errors";
import { apiJsonOk, runApiRoute } from "@/lib/api/handler";
import { logger } from "@/lib/observability/logger";
import { recordAuthSecurityEvent } from "@/lib/observability/metrics";
import {
  checkAdminLoginGuard,
  recordAdminLoginFailure,
  resetAdminLoginFailures,
  resolveClientIp,
} from "@/lib/rate-limit";

export async function POST(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/login:POST",
      mutation: true,
      beforeBody: () => {
        const guard = checkAdminLoginGuard(request);
        if (!guard.allowed) {
          recordAuthSecurityEvent({
            ipBucket: resolveClientIp(request),
            reason: "rate_limited",
          });
          throw new ApiError(
            "rate_limited",
            429,
            guard.retryAfterSec > 0
              ? `Слишком много попыток входа. Повторите через ${guard.retryAfterSec} сек.`
              : "Слишком много попыток входа. Подождите немного.",
            { retryAfterSec: guard.retryAfterSec, retryable: true }
          );
        }
      },
      body: { maxBytes: 16_384, requireObject: true },
    },
    ({ body, requestId }) => {
      const payload = body as Record<string, unknown>;
      const password = String(payload.password || "");

      let passwordOk = false;
      try {
        passwordOk = verifyAdminPassword(password);
      } catch (error) {
        if (error instanceof AdminAuthConfigError) {
          logger.error({
            module: "auth",
            operation: "admin.login",
            status: 503,
            errorCode: error.code,
            errorMessage: "Admin authentication environment variables are not configured.",
          });
          throw new ApiError(
            "auth_misconfigured",
            503,
            "Параметры входа администратора не настроены на сервере.",
            { retryable: true }
          );
        }
        throw error;
      }

      if (!passwordOk) {
        const failure = recordAdminLoginFailure(request);
        recordAuthSecurityEvent({
          ipBucket: resolveClientIp(request),
          reason: "invalid_password",
          requestId,
        });
        throw new ApiError("invalid_password", 401, "Неверный пароль.", {
          retryable: false,
          fieldErrors: { password: "Неверный пароль." },
          ...(failure.retryAfterSec > 0
            ? { retryAfterSec: failure.retryAfterSec }
            : {}),
        });
      }

      try {
        const session = createAdminSession({
          ipAddress: resolveClientIp(request),
          userAgent: request.headers.get("user-agent") || "",
        });
        resetAdminLoginFailures(request);

        logger.info({
          module: "auth",
          operation: "admin.login",
          status: 200,
        });

        const response = apiJsonOk({ ok: true }, 200, { requestId });
        response.cookies.set(ADMIN_COOKIE, session.token, adminCookieOptions());
        return response;
      } catch (error) {
        if (
          error instanceof AdminSessionStorageError ||
          error instanceof AdminAuthConfigError
        ) {
          logger.error({
            module: "auth",
            operation: "admin.login.session_storage",
            status: 503,
            errorCode: error.code,
            errorMessage: "Admin session storage is unavailable.",
          });
          throw new ApiError(
            error.code,
            503,
            "Хранилище сессий администратора недоступно. Примените миграцию безопасности.",
            { retryable: true }
          );
        }
        throw error;
      }
    }
  );
}

export async function DELETE(request: NextRequest) {
  return runApiRoute(
    request,
    {
      routeName: "api/admin/login:DELETE",
      rateLimit: {
        prefix: "admin-logout",
        limit: 30,
        windowMs: 60_000,
      },
      mutation: true,
    },
    async ({ requestId }) => {
      const revokeAll = request.nextUrl.searchParams.get("all") === "1";
      if (revokeAll) {
        const authed = await isAdminAuthenticated(request);
        if (!authed) {
          throw new ApiError(
            "unauthorized",
            401,
            "Требуется авторизация администратора."
          );
        }
        revokeAllAdminSessions("logout_all");
      } else {
        const token = request.cookies.get(ADMIN_COOKIE)?.value;
        if (token) {
          revokeAdminSessionByToken(token, "logout");
        }
      }

      const response = apiJsonOk({ ok: true }, 200, { requestId });
      response.cookies.set(ADMIN_COOKIE, "", adminCookieOptions(0));
      return response;
    }
  );
}
