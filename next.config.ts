import type { NextConfig } from "next";
import { buildCspHeaders } from "./src/lib/observability/csp";

const securityHeaders = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  ...buildCspHeaders(),
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=()",
  },
  ...(process.env.NODE_ENV === "production"
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]
    : []),
];

const nextConfig: NextConfig = {
  poweredByHeader: false,
  serverExternalPackages: ["better-sqlite3", "pdfmake"],
  images: {
    formats: ["image/avif", "image/webp"],
  },
  experimental: {
    // Required for multiple root layouts ((site) / (admin))
    globalNotFound: true,
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
