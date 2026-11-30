import { NextRequest, NextResponse } from "next/server";
import { defaultLocale, locales, type Locale } from "@/lib/site";

function nextWithLocale(request: NextRequest, locale: Locale) {
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-locale", locale);
  return NextResponse.next({
    request: { headers: requestHeaders },
  });
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname.startsWith("/api") ||
    pathname.startsWith("/admin") ||
    pathname.includes(".")
  ) {
    return nextWithLocale(request, defaultLocale);
  }

  const firstSegment = pathname.split("/").filter(Boolean)[0];
  const hasLocale = locales.some(
    (locale) => pathname === `/${locale}` || pathname.startsWith(`/${locale}/`)
  );

  // Unknown 2-letter codes (e.g. /en) → do not prefix with /ru;
  // let `[locale]` layout call notFound().
  if (
    firstSegment &&
    !locales.includes(firstSegment as Locale) &&
    /^[a-z]{2}$/i.test(firstSegment)
  ) {
    return nextWithLocale(request, defaultLocale);
  }

  if (!hasLocale) {
    const url = request.nextUrl.clone();
    url.pathname = `/${defaultLocale}${pathname === "/" ? "" : pathname}`;
    return NextResponse.redirect(url);
  }

  return nextWithLocale(request, firstSegment as Locale);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
