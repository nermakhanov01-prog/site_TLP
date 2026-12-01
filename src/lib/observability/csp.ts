/**
 * Next.js 15 compatible Content-Security-Policy builder.
 *
 * By default (`CSP_MODE=report-only`), keeps `Content-Security-Policy: frame-ancestors 'self'`
 * enforced for clickjacking protection while emitting the full policy via
 * `Content-Security-Policy-Report-Only` so it can be verified safely without breaking
 * Next.js hydration scripts or inline styles.
 * Once verified, set `CSP_MODE=enforce` to promote the full policy to enforcement.
 */

export type CspMode = "report-only" | "enforce";

export function buildNextJsCspPolicy(options?: {
  isDev?: boolean;
}): string {
  const isDev = options?.isDev ?? process.env.NODE_ENV !== "production";

  const scriptSrc = isDev
    ? "'self' 'unsafe-inline' 'unsafe-eval'"
    : "'self' 'unsafe-inline'";

  const directives = [
    "default-src 'self'",
    `script-src ${scriptSrc}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "frame-src 'self' blob:",
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self'",
  ];

  return directives.join("; ");
}

export function buildCspHeaders(options?: {
  mode?: string;
  isDev?: boolean;
}): Array<{ key: string; value: string }> {
  const rawMode = (options?.mode ?? process.env.CSP_MODE ?? "report-only")
    .trim()
    .toLowerCase();
  const mode: CspMode = rawMode === "enforce" ? "enforce" : "report-only";
  const fullPolicy = buildNextJsCspPolicy({ isDev: options?.isDev });

  if (mode === "enforce") {
    return [{ key: "Content-Security-Policy", value: fullPolicy }];
  }

  return [
    { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
    { key: "Content-Security-Policy-Report-Only", value: fullPolicy },
  ];
}
