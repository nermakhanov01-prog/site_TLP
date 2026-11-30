import { PdfError } from "./errors";
import type { PdfActorContext, PdfTemplateMeta } from "./types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/permissions.ts is server-only");
}

/**
 * Deny-by-default authorization guard for PDF generation (MVP: admin only).
 */
export function assertPdfAccess(
  actor: PdfActorContext | null | undefined,
  template: Pick<PdfTemplateMeta, "id" | "requiresAdmin">
): void {
  if (!actor || !actor.isAdmin) {
    throw new PdfError(
      "unauthorized",
      401,
      "Требуется авторизация администратора"
    );
  }
  if (!template.requiresAdmin) {
    throw new PdfError("forbidden", 403, "Доступ к шаблону запрещён");
  }
}

function resolveExpectedHost(request: Request): string {
  const trustedProxyHost =
    process.env.TRUST_PROXY_HEADERS === "1"
      ? request.headers.get("x-forwarded-host")
      : null;
  const hostHeader = trustedProxyHost || request.headers.get("host");
  if (!hostHeader) {
    throw new PdfError("forbidden", 403, "Не удалось определить хост запроса");
  }
  const host = hostHeader.split(",")[0].trim().toLowerCase();
  if (!host || /\s/.test(host)) {
    throw new PdfError("forbidden", 403, "Некорректный заголовок Host");
  }
  return host;
}

function parseOriginUrl(raw: string, label: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new PdfError("forbidden", 403, `Некорректный заголовок ${label}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new PdfError("forbidden", 403, `Недопустимая схема в ${label}`);
  }
  return parsed;
}

/**
 * Validates that state-changing requests originate strictly from the same origin,
 * mitigating cross-site & subdomain CSRF triggers against cookie-authenticated endpoints.
 */
export function assertSameOriginRequest(request: Request): void {
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const fetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();

  // Strictly permit only "same-origin" when Sec-Fetch-Site is sent.
  // "same-site" (subdomain escalation), "cross-site", and "none" on mutations are rejected.
  if (fetchSite && fetchSite !== "same-origin") {
    throw new PdfError(
      "forbidden",
      403,
      "Запрос с внешнего источника запрещён"
    );
  }

  const expectedHost = resolveExpectedHost(request);

  if (origin) {
    const parsedOrigin = parseOriginUrl(origin, "Origin");
    if (parsedOrigin.host.toLowerCase() !== expectedHost) {
      throw new PdfError(
        "forbidden",
        403,
        "Кросс-доменный запрос запрещён"
      );
    }

    if (process.env.TRUST_PROXY_HEADERS === "1") {
      const forwardedProto = request.headers
        .get("x-forwarded-proto")
        ?.split(",")[0]
        .trim()
        .toLowerCase();
      if (
        (forwardedProto === "http" || forwardedProto === "https") &&
        parsedOrigin.protocol !== `${forwardedProto}:`
      ) {
        throw new PdfError(
          "forbidden",
          403,
          "Несовпадение протокола Origin"
        );
      }
    }
    return;
  }

  if (referer) {
    const parsedReferer = parseOriginUrl(referer, "Referer");
    if (parsedReferer.host.toLowerCase() !== expectedHost) {
      throw new PdfError(
        "forbidden",
        403,
        "Кросс-доменный запрос запрещён"
      );
    }
    return;
  }

  // If neither Origin nor Referer is present:
  // - Reject any cookie-bearing or browser-initiated request that lacks `Sec-Fetch-Site: same-origin`
  // - Pure programmatic server-to-server requests without cookies or browser fetch headers remain allowed
  const hasCookie = Boolean(request.headers.get("cookie")?.trim());
  const looksLikeBrowser =
    request.headers.has("sec-ch-ua") ||
    request.headers.has("sec-fetch-mode") ||
    request.headers.has("sec-fetch-dest");

  if (fetchSite !== "same-origin" && (hasCookie || looksLikeBrowser)) {
    throw new PdfError(
      "forbidden",
      403,
      "Отсутствует заголовок Origin или подтверждение same-origin"
    );
  }
}
