import { isIP, isIPv4, isIPv6 } from "node:net";
import { withImmediateTransaction } from "@/lib/db";

const globalRateMeta = globalThis as unknown as {
  __turanRateLastSweep?: number;
  __turanProxyWarned?: boolean;
};

const MAX_BUCKETS = 20_000;
const SWEEP_INTERVAL_MS = 60_000;

export type RateLimitResult = {
  ok: boolean;
  remaining: number;
  retryAfterSec: number;
};

export type ClientIdentitySource =
  | "cloudflare"
  | "proxy-chain"
  | "runtime"
  | "unverified";

export type ClientIdentity = {
  key: string;
  ip: string | null;
  source: ClientIdentitySource;
};

type RateRow = {
  count: number;
  reset_at: number;
};

type CidrMatcher =
  | { version: 4; network: number; mask: number }
  | { version: 6; network: [number, number, number, number]; mask: [number, number, number, number] };

const ADMIN_LOGIN_WINDOW_MS = 15 * 60_000;
const ADMIN_LOGIN_MAX_FAILS = 10;
const ADMIN_LOGIN_BACKOFF_SECONDS = [0, 0, 0, 5, 15, 45, 120, 300, 900];

function sweepBucketsIfNeeded(
  db: ReturnType<typeof import("@/lib/db").getDb>,
  now: number
) {
  const lastSweep = globalRateMeta.__turanRateLastSweep ?? 0;
  if (now - lastSweep < SWEEP_INTERVAL_MS) return;

  globalRateMeta.__turanRateLastSweep = now;
  db.prepare("DELETE FROM rate_limits WHERE reset_at <= ?").run(now);
  const countRow = db
    .prepare("SELECT COUNT(*) AS c FROM rate_limits")
    .get() as { c: number };
  if (countRow.c >= MAX_BUCKETS) {
    const excess = countRow.c - Math.floor(MAX_BUCKETS * 0.8);
    db.prepare(
      `DELETE FROM rate_limits
       WHERE key IN (
         SELECT key FROM rate_limits ORDER BY reset_at ASC LIMIT ?
       )`
    ).run(excess);
  }
}

/**
 * Cross-process persistent rate limiter backed by SQLite `rate_limits` table.
 * All worker processes (e.g. PM2 cluster) share the exact same counters.
 */
export function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindow = Math.max(1_000, Math.floor(windowMs));

  return withImmediateTransaction((db) => {
    sweepBucketsIfNeeded(db, now);

    const row = db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .get(key) as RateRow | undefined;

    if (!row || now >= row.reset_at) {
      const nextReset = now + safeWindow;
      db.prepare(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = 1,
           reset_at = excluded.reset_at`
      ).run(key, nextReset);

      return {
        ok: true,
        remaining: Math.max(0, safeLimit - 1),
        retryAfterSec: Math.max(1, Math.ceil(safeWindow / 1000)),
      };
    }

    if (row.count >= safeLimit) {
      return {
        ok: false,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil((row.reset_at - now) / 1000)),
      };
    }

    const nextCount = row.count + 1;
    db.prepare("UPDATE rate_limits SET count = ? WHERE key = ?").run(
      nextCount,
      key
    );

    return {
      ok: true,
      remaining: Math.max(0, safeLimit - nextCount),
      retryAfterSec: Math.max(1, Math.ceil((row.reset_at - now) / 1000)),
    };
  });
}

/**
 * Non-mutating check to see if a bucket is already exhausted.
 */
export function checkRateLimit(
  key: string,
  limit: number
): { limited: boolean; retryAfterSec: number } {
  const now = Date.now();
  const safeLimit = Math.max(1, Math.floor(limit));
  return withImmediateTransaction((db) => {
    const row = db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .get(key) as RateRow | undefined;
    if (!row || now >= row.reset_at) {
      return { limited: false, retryAfterSec: 0 };
    }
    return {
      limited: row.count >= safeLimit,
      retryAfterSec: Math.max(1, Math.ceil((row.reset_at - now) / 1000)),
    };
  });
}

export function isRateLimited(key: string, limit: number): boolean {
  return checkRateLimit(key, limit).limited;
}

function stripZoneAndBrackets(raw: string): string {
  let s = raw.trim().slice(0, 64);
  if (!s) return "";
  if (s.startsWith("[") && s.endsWith("]")) {
    s = s.slice(1, -1);
  }
  const zoneIdx = s.indexOf("%");
  if (zoneIdx > 0) {
    s = s.slice(0, zoneIdx);
  }
  return s;
}

export function normalizeIp(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let candidate = stripZoneAndBrackets(raw);
  if (!candidate) return null;

  // Handle IPv4 with port (e.g. "203.0.113.5:54321") if proxy appended port
  if (/^\d{1,3}(?:\.\d{1,3}){3}:\d{1,5}$/.test(candidate)) {
    candidate = candidate.slice(0, candidate.lastIndexOf(":"));
  } else if (/^\[([0-9a-fA-F:]+)\]:\d{1,5}$/.test(candidate)) {
    const match = /^\[([0-9a-fA-F:]+)\]:\d{1,5}$/.exec(candidate);
    candidate = match ? match[1] : "";
  }

  const version = isIP(candidate);
  if (version === 0) return null;

  if (version === 6 && candidate.toLowerCase().startsWith("::ffff:")) {
    const mapped = candidate.slice(7);
    if (isIPv4(mapped)) return mapped;
  }

  return candidate.toLowerCase();
}

function ipv4ToUint32(ip: string): number {
  const parts = ip.split(".").map((n) => Number(n));
  return (
    (((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0)
  );
}

function expandIpv6ToWords32(ip: string): [number, number, number, number] | null {
  let target = ip.toLowerCase();
  if (target.includes(".")) {
    const lastColon = target.lastIndexOf(":");
    const v4Part = target.slice(lastColon + 1);
    if (!isIPv4(v4Part)) return null;
    const n = ipv4ToUint32(v4Part);
    const hi = ((n >>> 16) & 0xffff).toString(16);
    const lo = (n & 0xffff).toString(16);
    target = `${target.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = target.split("::");
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(":").filter(Boolean) : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) return null;
    groups = left;
  }

  const words16: number[] = [];
  for (const g of groups) {
    const val = Number.parseInt(g, 16);
    if (!Number.isFinite(val) || val < 0 || val > 0xffff) return null;
    words16.push(val);
  }
  return [
    (((words16[0] << 16) | words16[1]) >>> 0),
    (((words16[2] << 16) | words16[3]) >>> 0),
    (((words16[4] << 16) | words16[5]) >>> 0),
    (((words16[6] << 16) | words16[7]) >>> 0),
  ];
}

function buildIpv6Mask(bits: number): [number, number, number, number] {
  const mask: [number, number, number, number] = [0, 0, 0, 0];
  let rem = bits;
  for (let i = 0; i < 4; i += 1) {
    if (rem >= 32) {
      mask[i] = 0xffffffff >>> 0;
      rem -= 32;
    } else if (rem > 0) {
      mask[i] = (~0 << (32 - rem)) >>> 0;
      rem = 0;
    }
  }
  return mask;
}

function parseCidrRule(ruleRaw: string): CidrMatcher | null {
  const trimmed = ruleRaw.trim();
  if (!trimmed) return null;

  const slashIdx = trimmed.indexOf("/");
  const ipPart = slashIdx >= 0 ? trimmed.slice(0, slashIdx) : trimmed;
  const prefixPart = slashIdx >= 0 ? trimmed.slice(slashIdx + 1) : null;

  const ip = normalizeIp(ipPart);
  if (!ip) return null;

  if (isIPv4(ip)) {
    const bits = prefixPart === null ? 32 : Number(prefixPart);
    if (!Number.isInteger(bits) || bits < 0 || bits > 32) return null;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return {
      version: 4,
      network: (ipv4ToUint32(ip) & mask) >>> 0,
      mask,
    };
  }

  if (isIPv6(ip)) {
    const bits = prefixPart === null ? 128 : Number(prefixPart);
    if (!Number.isInteger(bits) || bits < 0 || bits > 128) return null;
    const words = expandIpv6ToWords32(ip);
    if (words === null) return null;
    const mask = buildIpv6Mask(bits);
    return {
      version: 6,
      network: [
        (words[0] & mask[0]) >>> 0,
        (words[1] & mask[1]) >>> 0,
        (words[2] & mask[2]) >>> 0,
        (words[3] & mask[3]) >>> 0,
      ],
      mask,
    };
  }

  return null;
}

function parseTrustedProxies(raw = process.env.TRUSTED_PROXY_IPS): CidrMatcher[] {
  if (!raw || !raw.trim()) return [];
  return raw
    .split(/[,\s]+/)
    .map(parseCidrRule)
    .filter((m): m is CidrMatcher => m !== null);
}

function isTrustedProxyIp(ip: string, matchers: CidrMatcher[]): boolean {
  if (matchers.length === 0) return false;
  if (isIPv4(ip)) {
    const n = ipv4ToUint32(ip);
    return matchers.some(
      (m) => m.version === 4 && ((n & m.mask) >>> 0) === m.network
    );
  }
  if (isIPv6(ip)) {
    const words = expandIpv6ToWords32(ip);
    if (words === null) return false;
    return matchers.some(
      (m) =>
        m.version === 6 &&
        ((words[0] & m.mask[0]) >>> 0) === m.network[0] &&
        ((words[1] & m.mask[1]) >>> 0) === m.network[1] &&
        ((words[2] & m.mask[2]) >>> 0) === m.network[2] &&
        ((words[3] & m.mask[3]) >>> 0) === m.network[3]
    );
  }
  return false;
}

function extractForwardedHops(request: Request): string[] {
  const forwarded = request.headers.get("x-forwarded-for");
  if (!forwarded) return [];
  return forwarded
    .split(",")
    .map((part) => normalizeIp(part))
    .filter((part): part is string => part !== null);
}

/**
 * Resolves verified client identity for rate limiting & security logging.
 *
 * Security invariants:
 * 1. NEVER hashes or trusts `User-Agent` or `Accept-Language` as a client ID.
 * 2. NEVER trusts `CF-Connecting-IP`, `X-Real-IP`, or `X-Forwarded-For` unless the
 *    deployment explicitly opts into `TRUST_CLOUDFLARE=1` or `TRUST_PROXY_HEADERS=1`.
 * 3. When `TRUSTED_PROXY_IPS` is configured (CIDR or IP list):
 *    - `TRUST_CLOUDFLARE=1` verifies the immediate proxy hop against `TRUSTED_PROXY_IPS`.
 *    - `TRUST_PROXY_HEADERS=1` walks `X-Forwarded-For` right-to-left, stripping only
 *      trusted proxy hops and returning the rightmost untrusted client IP.
 * 4. Without a verified IP (unconfigured proxy / missing runtime socket IP), collapses to
 *    the constant `"unverified"` bucket so rotating headers cannot bypass limits.
 */
export function resolveClientIdentity(request: Request): ClientIdentity {
  const trustCloudflare = process.env.TRUST_CLOUDFLARE === "1";
  const trustProxyHeaders = process.env.TRUST_PROXY_HEADERS === "1";
  const trustedProxies = parseTrustedProxies();
  const runtimeIp = normalizeIp(
    (request as { ip?: unknown }).ip as string | undefined
  );
  const hops = extractForwardedHops(request);

  if (trustCloudflare) {
    const cfIp = normalizeIp(request.headers.get("cf-connecting-ip"));
    if (cfIp) {
      if (trustedProxies.length > 0) {
        const immediateHop =
          runtimeIp ?? (hops.length > 0 ? hops[hops.length - 1] : null);
        if (immediateHop && isTrustedProxyIp(immediateHop, trustedProxies)) {
          return { key: cfIp, ip: cfIp, source: "cloudflare" };
        }
        // Spoofed CF-Connecting-IP arriving outside the trusted proxy chain
      } else {
        return { key: cfIp, ip: cfIp, source: "cloudflare" };
      }
    }
  }

  if (trustProxyHeaders) {
    if (trustedProxies.length > 0) {
      // If socket peer IP is exposed and NOT a trusted proxy, ignore client-forged headers
      if (runtimeIp && !isTrustedProxyIp(runtimeIp, trustedProxies)) {
        return { key: runtimeIp, ip: runtimeIp, source: "runtime" };
      }

      if (hops.length > 0) {
        // Walk right-to-left skipping trusted reverse proxies; first untrusted hop is real client
        for (let i = hops.length - 1; i >= 0; i -= 1) {
          if (!isTrustedProxyIp(hops[i], trustedProxies)) {
            return { key: hops[i], ip: hops[i], source: "proxy-chain" };
          }
        }
        // All hops inside trusted network (e.g. internal service call)
        return { key: hops[0], ip: hops[0], source: "proxy-chain" };
      }

      const realIp = normalizeIp(request.headers.get("x-real-ip"));
      if (realIp) {
        return { key: realIp, ip: realIp, source: "proxy-chain" };
      }
    } else {
      // Without TRUSTED_PROXY_IPS, prefer X-Real-IP (overwritten by nginx) or rightmost XFF hop
      const realIp = normalizeIp(request.headers.get("x-real-ip"));
      if (realIp) {
        return { key: realIp, ip: realIp, source: "proxy-chain" };
      }
      if (hops.length > 0) {
        const rightmost = hops[hops.length - 1];
        return { key: rightmost, ip: rightmost, source: "proxy-chain" };
      }
    }
  }

  if (runtimeIp) {
    return { key: runtimeIp, ip: runtimeIp, source: "runtime" };
  }

  if (
    process.env.NODE_ENV === "production" &&
    !globalRateMeta.__turanProxyWarned &&
    (request.headers.has("x-forwarded-for") ||
      request.headers.has("x-real-ip") ||
      request.headers.has("cf-connecting-ip"))
  ) {
    globalRateMeta.__turanProxyWarned = true;
    console.warn(
      "[security:proxy-untrusted] Request included proxy headers, but TRUST_PROXY_HEADERS/TRUST_CLOUDFLARE " +
        "(or TRUSTED_PROXY_IPS) did not validate them. Falling back to shared 'unverified' rate-limit bucket."
    );
  }

  return { key: "unverified", ip: null, source: "unverified" };
}

export function resolveClientIp(request: Request): string {
  return resolveClientIdentity(request).key;
}

export function clientKey(request: Request, prefix: string): string {
  return `${prefix}:${resolveClientIp(request)}`;
}

// ---------------------------------------------------------------------------
// Per-client admin login guard (exponential backoff, NO global lockout)
// ---------------------------------------------------------------------------

export type AdminLoginGuardResult = {
  allowed: boolean;
  retryAfterSec: number;
  failCount: number;
  reason?: "backoff" | "too_many_attempts";
};

function loginFailKey(identityKey: string): string {
  return `admin-login-fail:${identityKey}`;
}

function loginBackoffKey(identityKey: string): string {
  return `admin-login-backoff:${identityKey}`;
}

/**
 * Checks per-client failed-login cooldown and sliding-window limit.
 * Never enforces a global lockout across unrelated client IPs.
 */
export function checkAdminLoginGuard(request: Request): AdminLoginGuardResult {
  const identity = resolveClientIdentity(request);
  const now = Date.now();

  return withImmediateTransaction((db) => {
    sweepBucketsIfNeeded(db, now);

    const backoffRow = db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .get(loginBackoffKey(identity.key)) as RateRow | undefined;

    const failRow = db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .get(loginFailKey(identity.key)) as RateRow | undefined;

    const failCount =
      failRow && now < failRow.reset_at ? failRow.count : 0;

    if (backoffRow && now < backoffRow.reset_at) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((backoffRow.reset_at - now) / 1000)
      );
      console.warn(
        "[security:admin_login_blocked]",
        JSON.stringify({
          reason: "backoff",
          clientKey: identity.key,
          source: identity.source,
          failCount,
          retryAfterSec,
          at: new Date(now).toISOString(),
        })
      );
      return {
        allowed: false,
        retryAfterSec,
        failCount,
        reason: "backoff" as const,
      };
    }

    if (failRow && now < failRow.reset_at && failRow.count >= ADMIN_LOGIN_MAX_FAILS) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((failRow.reset_at - now) / 1000)
      );
      console.warn(
        "[security:admin_login_blocked]",
        JSON.stringify({
          reason: "too_many_attempts",
          clientKey: identity.key,
          source: identity.source,
          failCount: failRow.count,
          retryAfterSec,
          at: new Date(now).toISOString(),
        })
      );
      return {
        allowed: false,
        retryAfterSec,
        failCount: failRow.count,
        reason: "too_many_attempts" as const,
      };
    }

    return {
      allowed: true,
      retryAfterSec: 0,
      failCount,
    };
  });
}

export function recordAdminLoginFailure(request: Request): {
  failCount: number;
  backoffSec: number;
  retryAfterSec: number;
} {
  const identity = resolveClientIdentity(request);
  const now = Date.now();

  return withImmediateTransaction((db) => {
    sweepBucketsIfNeeded(db, now);

    const existing = db
      .prepare("SELECT count, reset_at FROM rate_limits WHERE key = ?")
      .get(loginFailKey(identity.key)) as RateRow | undefined;

    let failCount = 1;
    if (!existing || now >= existing.reset_at) {
      db.prepare(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?, 1, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = 1,
           reset_at = excluded.reset_at`
      ).run(loginFailKey(identity.key), now + ADMIN_LOGIN_WINDOW_MS);
    } else {
      failCount = existing.count + 1;
      db.prepare("UPDATE rate_limits SET count = ? WHERE key = ?").run(
        failCount,
        loginFailKey(identity.key)
      );
    }

    const scheduleIdx = Math.min(
      failCount,
      ADMIN_LOGIN_BACKOFF_SECONDS.length - 1
    );
    const backoffSec = ADMIN_LOGIN_BACKOFF_SECONDS[scheduleIdx] ?? 900;

    if (backoffSec > 0) {
      db.prepare(
        `INSERT INTO rate_limits (key, count, reset_at)
         VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET
           count = excluded.count,
           reset_at = excluded.reset_at`
      ).run(loginBackoffKey(identity.key), failCount, now + backoffSec * 1000);
    }

    const suspicious = failCount >= 3;
    console.warn(
      suspicious
        ? "[security:suspicious_login_activity]"
        : "[security:admin_login_failed]",
      JSON.stringify({
        clientKey: identity.key,
        source: identity.source,
        failCount,
        backoffSec,
        suspicious,
        at: new Date(now).toISOString(),
      })
    );

    const retryAfterSec =
      failCount >= ADMIN_LOGIN_MAX_FAILS
        ? Math.max(backoffSec, Math.ceil(ADMIN_LOGIN_WINDOW_MS / 1000))
        : backoffSec;

    return { failCount, backoffSec, retryAfterSec };
  });
}

export function resetAdminLoginFailures(request: Request): void {
  const identity = resolveClientIdentity(request);
  withImmediateTransaction((db) => {
    db.prepare("DELETE FROM rate_limits WHERE key IN (?, ?)").run(
      loginFailKey(identity.key),
      loginBackoffKey(identity.key)
    );
  });
}
