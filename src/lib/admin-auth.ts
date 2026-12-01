import {
  createHash,
  createHmac,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";
import type Database from "better-sqlite3";
import { cookies } from "next/headers";
import { getDb, withImmediateTransaction } from "@/lib/db";

export const ADMIN_COOKIE = "turan_admin_session";
export const AUTH_SESSIONS_MIGRATION_ID = "auth_sessions_v1";

const DEFAULT_SESSION_TTL_HOURS = 24 * 7; // 7 days
const SWEEP_INTERVAL_MS = 60_000;
const LAST_SEEN_TOUCH_MS = 5 * 60_000;
const REVOKED_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

const globalSessionMeta = globalThis as unknown as {
  __turanAdminSessionSweepAt?: number;
};

export class AdminAuthConfigError extends Error {
  readonly code = "auth_misconfigured";
  constructor(message: string) {
    super(message);
    this.name = "AdminAuthConfigError";
  }
}

export class AdminSessionStorageError extends Error {
  readonly code = "session_storage_unavailable";
  constructor(message: string) {
    super(message);
    this.name = "AdminSessionStorageError";
  }
}

export function getSessionTtlMs(): number {
  const hoursRaw = Number(process.env.ADMIN_SESSION_TTL_HOURS);
  const hours =
    Number.isFinite(hoursRaw) && hoursRaw >= 1 && hoursRaw <= 720
      ? Math.floor(hoursRaw)
      : DEFAULT_SESSION_TTL_HOURS;
  return hours * 60 * 60 * 1000;
}

export function getAdminPassword(): string {
  const password = process.env.ADMIN_PASSWORD?.trim();
  if (password) return password;
  if (process.env.NODE_ENV === "production") {
    throw new AdminAuthConfigError("ADMIN_PASSWORD is required in production");
  }
  return "turan-dev-only";
}

/** Constant-time password check (resistant to length and byte-timing leaks). */
export function verifyAdminPassword(candidate: string): boolean {
  const expected = getAdminPassword();
  const leftHash = createHash("sha256").update(candidate, "utf8").digest();
  const rightHash = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(leftHash, rightHash);
}

function getSessionSecret(): string {
  const secret = process.env.ADMIN_SESSION_SECRET?.trim();
  if (secret) return secret;
  if (process.env.NODE_ENV === "production") {
    throw new AdminAuthConfigError(
      "ADMIN_SESSION_SECRET is required in production"
    );
  }
  return process.env.ADMIN_PASSWORD?.trim() || "turan-dev-session-secret";
}

function computePasswordFingerprint(): string {
  return createHmac("sha256", getSessionSecret())
    .update(getAdminPassword(), "utf8")
    .digest("hex");
}

function signTokenPayload(payload: string): string {
  return createHmac("sha256", getSessionSecret())
    .update(payload, "utf8")
    .digest("base64url");
}

function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECRET_PART_RE = /^[A-Za-z0-9_-]{32,128}$/;
const SIG_PART_RE = /^[A-Za-z0-9_-]{32,128}$/;

function parseAndVerifyTokenSignature(
  token: string | undefined | null
): { sessionId: string; tokenHash: string } | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 4) return null;
  const [version, sessionId, secretPart, sig] = parts;
  if (version !== "v2") return null;
  if (!UUID_RE.test(sessionId)) return null;
  if (!SECRET_PART_RE.test(secretPart) || !SIG_PART_RE.test(sig)) return null;

  const payload = `${version}.${sessionId}.${secretPart}`;
  const expectedSig = signTokenPayload(payload);
  if (!safeEqual(sig, expectedSig)) return null;

  return { sessionId, tokenHash: hashToken(token) };
}

function assertSessionStorageReadyTx(db: Database.Database): void {
  const migration = db
    .prepare("SELECT 1 FROM schema_migrations WHERE id = ?")
    .get(AUTH_SESSIONS_MIGRATION_ID);
  if (!migration) {
    throw new AdminSessionStorageError(
      "auth_sessions_v1 migration is not applied"
    );
  }
  const tables = db
    .prepare(
      "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('admin_sessions', 'admin_auth_state')"
    )
    .get() as { c: number };
  if (tables.c < 2) {
    throw new AdminSessionStorageError("admin_sessions table is missing");
  }
}

export function isAdminSessionStorageReady(): boolean {
  try {
    const db = getDb();
    assertSessionStorageReadyTx(db);
    return true;
  } catch {
    return false;
  }
}

function cleanupExpiredSessionsTx(db: Database.Database, nowMs: number): number {
  const expiredInfo = db
    .prepare(
      `DELETE FROM admin_sessions
       WHERE expires_at <= ?
          OR (revoked_at IS NOT NULL AND created_at_ms <= ?)`
    )
    .run(nowMs, nowMs - REVOKED_RETENTION_MS);
  return expiredInfo.changes;
}

export function cleanupExpiredAdminSessions(nowMs = Date.now()): number {
  try {
    return withImmediateTransaction((db) => {
      assertSessionStorageReadyTx(db);
      return cleanupExpiredSessionsTx(db, nowMs);
    });
  } catch (error) {
    console.error(
      "[security:session_cleanup_failed]",
      error instanceof Error ? error.name : typeof error
    );
    return 0;
  }
}

function maybeSweepSessions(nowMs: number) {
  const last = globalSessionMeta.__turanAdminSessionSweepAt ?? 0;
  if (nowMs - last < SWEEP_INTERVAL_MS) return;
  globalSessionMeta.__turanAdminSessionSweepAt = nowMs;
  cleanupExpiredAdminSessions(nowMs);
}

export type CreateAdminSessionContext = {
  ipAddress?: string;
  userAgent?: string;
  ttlMs?: number;
};

export type CreatedAdminSession = {
  token: string;
  sessionId: string;
  expiresAt: number;
};

export function createAdminSession(
  ctx: CreateAdminSessionContext = {}
): CreatedAdminSession {
  // Validate auth secrets before writing to DB
  const passwordFingerprint = computePasswordFingerprint();
  const ttlMs =
    ctx.ttlMs !== undefined && Number.isFinite(ctx.ttlMs) && ctx.ttlMs > 0
      ? Math.floor(ctx.ttlMs)
      : getSessionTtlMs();

  const sessionId = randomUUID();
  const secretPart = randomBytes(32).toString("base64url");
  const payload = `v2.${sessionId}.${secretPart}`;
  const token = `${payload}.${signTokenPayload(payload)}`;
  const tokenHash = hashToken(token);
  const ip = String(ctx.ipAddress || "").slice(0, 64);
  const ua = String(ctx.userAgent || "").slice(0, 200);

  try {
    return withImmediateTransaction((db) => {
      assertSessionStorageReadyTx(db);
      const nowMs = Date.now();
      cleanupExpiredSessionsTx(db, nowMs);

      const authState = db
        .prepare("SELECT min_valid_after_ms FROM admin_auth_state WHERE id = 1")
        .get() as { min_valid_after_ms: number } | undefined;

      const createdAtMs = authState
        ? Math.max(nowMs, authState.min_valid_after_ms)
        : nowMs;
      const nowIso = new Date(createdAtMs).toISOString();
      const expiresAt = createdAtMs + ttlMs;

      db.prepare(
        `INSERT INTO admin_auth_state (id, min_valid_after_ms, password_fingerprint, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           password_fingerprint = excluded.password_fingerprint,
           updated_at = excluded.updated_at`
      ).run(authState?.min_valid_after_ms ?? 0, passwordFingerprint, nowIso);

      db.prepare(
        `INSERT INTO admin_sessions (
          id, token_hash, password_fingerprint, created_at, created_at_ms,
          last_seen_at, expires_at, revoked_at, revoked_reason, ip_address, user_agent
        ) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`
      ).run(
        sessionId,
        tokenHash,
        passwordFingerprint,
        nowIso,
        createdAtMs,
        nowIso,
        expiresAt,
        ip,
        ua
      );

      return { token, sessionId, expiresAt };
    });
  } catch (error) {
    if (
      error instanceof AdminAuthConfigError ||
      error instanceof AdminSessionStorageError
    ) {
      throw error;
    }
    throw new AdminSessionStorageError(
      error instanceof Error ? error.message : "Failed to persist admin session"
    );
  }
}

type SessionRow = {
  id: string;
  token_hash: string;
  password_fingerprint: string;
  created_at_ms: number;
  last_seen_at: string;
  expires_at: number;
  revoked_at: string | null;
};

/**
 * Verifies cookie token signature AND confirms active status in SQLite `admin_sessions`.
 * Fail-closed: any DB, migration, signature, expiry, revocation, or password-change mismatch returns `false`.
 */
export function verifyAdminSessionToken(
  token: string | undefined | null
): boolean {
  let parsed: { sessionId: string; tokenHash: string } | null;
  let currentPasswordFp: string;

  try {
    parsed = parseAndVerifyTokenSignature(token);
    if (!parsed) return false;
    currentPasswordFp = computePasswordFingerprint();
  } catch {
    return false;
  }

  try {
    const nowMs = Date.now();
    maybeSweepSessions(nowMs);

    const db = getDb();
    assertSessionStorageReadyTx(db);

    const row = db
      .prepare(
        `SELECT id, token_hash, password_fingerprint, created_at_ms, last_seen_at, expires_at, revoked_at
         FROM admin_sessions
         WHERE id = ?`
      )
      .get(parsed.sessionId) as SessionRow | undefined;

    if (!row) return false;
    if (!safeEqual(row.token_hash, parsed.tokenHash)) return false;
    if (row.revoked_at !== null) return false;
    if (!Number.isFinite(row.expires_at) || nowMs >= row.expires_at) {
      // Opportunistically purge expired session
      withImmediateTransaction((txDb) => {
        txDb.prepare("DELETE FROM admin_sessions WHERE id = ? AND expires_at <= ?").run(
          row.id,
          nowMs
        );
      });
      return false;
    }

    const authState = db
      .prepare("SELECT min_valid_after_ms FROM admin_auth_state WHERE id = 1")
      .get() as { min_valid_after_ms: number } | undefined;

    if (authState && row.created_at_ms < authState.min_valid_after_ms) {
      return false;
    }

    // Automatic revocation upon password change (including ADMIN_PASSWORD rotation)
    if (!safeEqual(row.password_fingerprint, currentPasswordFp)) {
      withImmediateTransaction((txDb) => {
        const nowIso = new Date().toISOString();
        txDb
          .prepare(
            `UPDATE admin_sessions
             SET revoked_at = ?, revoked_reason = 'password_changed'
             WHERE revoked_at IS NULL AND password_fingerprint != ?`
          )
          .run(nowIso, currentPasswordFp);
        txDb
          .prepare(
            `INSERT INTO admin_auth_state (id, min_valid_after_ms, password_fingerprint, updated_at)
             VALUES (1, ?, ?, ?)
             ON CONFLICT(id) DO UPDATE SET
               password_fingerprint = excluded.password_fingerprint,
               updated_at = excluded.updated_at`
          )
          .run(authState?.min_valid_after_ms ?? 0, currentPasswordFp, nowIso);
      });
      console.warn(
        "[security:admin_sessions_invalidated_password_change]",
        JSON.stringify({ at: new Date(nowMs).toISOString() })
      );
      return false;
    }

    const lastSeenMs = new Date(row.last_seen_at).getTime();
    if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= LAST_SEEN_TOUCH_MS) {
      try {
        withImmediateTransaction((txDb) => {
          txDb
            .prepare(
              "UPDATE admin_sessions SET last_seen_at = ? WHERE id = ? AND revoked_at IS NULL"
            )
            .run(new Date(nowMs).toISOString(), row.id);
        });
      } catch {
        // Non-critical touch failure; session itself was verified valid
      }
    }

    return true;
  } catch (error) {
    // Fail-closed whenever session store is missing, locked, or corrupted
    console.error(
      "[security:session_verify_fail_closed]",
      error instanceof Error ? error.name : typeof error
    );
    return false;
  }
}

export function revokeAdminSessionByToken(
  token: string | undefined | null,
  reason: "logout" | "password_changed" | "revoked" = "logout"
): boolean {
  let parsed: { sessionId: string; tokenHash: string } | null;
  try {
    parsed = parseAndVerifyTokenSignature(token);
  } catch {
    return false;
  }
  if (!parsed) return false;

  try {
    return withImmediateTransaction((db) => {
      assertSessionStorageReadyTx(db);
      const nowIso = new Date().toISOString();
      const info = db
        .prepare(
          `UPDATE admin_sessions
           SET revoked_at = ?, revoked_reason = ?
           WHERE id = ? AND token_hash = ? AND revoked_at IS NULL`
        )
        .run(nowIso, reason, parsed.sessionId, parsed.tokenHash);
      return info.changes > 0;
    });
  } catch (error) {
    console.error(
      "[security:session_revoke_failed]",
      error instanceof Error ? error.name : typeof error
    );
    return false;
  }
}

export function revokeAllAdminSessions(
  reason: "logout_all" | "password_changed" | "security_reset" = "logout_all"
): number {
  try {
    return withImmediateTransaction((db) => {
      assertSessionStorageReadyTx(db);
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const state = db
        .prepare("SELECT min_valid_after_ms FROM admin_auth_state WHERE id = 1")
        .get() as { min_valid_after_ms: number } | undefined;

      const nextMinValidAfter = state
        ? Math.max(nowMs + 1, state.min_valid_after_ms + 1)
        : nowMs + 1;
      const passwordFp = (() => {
        try {
          return computePasswordFingerprint();
        } catch {
          return "";
        }
      })();

      db.prepare(
        `INSERT INTO admin_auth_state (id, min_valid_after_ms, password_fingerprint, updated_at)
         VALUES (1, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           min_valid_after_ms = excluded.min_valid_after_ms,
           password_fingerprint = excluded.password_fingerprint,
           updated_at = excluded.updated_at`
      ).run(nextMinValidAfter, passwordFp, nowIso);

      const info = db
        .prepare(
          `UPDATE admin_sessions
           SET revoked_at = ?, revoked_reason = ?
           WHERE revoked_at IS NULL`
        )
        .run(nowIso, reason);

      console.info(
        "[security:admin_sessions_revoked_all]",
        JSON.stringify({
          reason,
          revokedCount: info.changes,
          at: nowIso,
        })
      );
      return info.changes;
    });
  } catch (error) {
    console.error(
      "[security:session_revoke_all_failed]",
      error instanceof Error ? error.name : typeof error
    );
    return 0;
  }
}

export function onAdminPasswordChanged(): number {
  return revokeAllAdminSessions("password_changed");
}

export function adminCookieOptions(
  maxAgeSec = Math.floor(getSessionTtlMs() / 1000)
) {
  return {
    httpOnly: true,
    sameSite: "strict" as const,
    path: "/",
    maxAge: maxAgeSec,
    secure: process.env.NODE_ENV === "production",
  };
}

function parseCookieValue(
  cookieHeader: string | null | undefined,
  name: string
): string | undefined {
  if (!cookieHeader) return undefined;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=");
    if (eqIdx <= 0) continue;
    const key = pair.slice(0, eqIdx).trim();
    if (key === name) {
      const rawVal = pair.slice(eqIdx + 1).trim();
      try {
        return decodeURIComponent(rawVal);
      } catch {
        return rawVal;
      }
    }
  }
  return undefined;
}

export function resolveAdminActor(request?: Request): string {
  try {
    const token = parseCookieValue(
      request?.headers.get("cookie"),
      ADMIN_COOKIE
    );
    const parsed = parseAndVerifyTokenSignature(token);
    if (parsed?.sessionId) {
      return `admin:${parsed.sessionId.slice(0, 12)}`;
    }
  } catch {
    // fallback below
  }
  return "admin";
}

export async function isAdminAuthenticated(request?: Request): Promise<boolean> {
  try {
    let token: string | undefined;
    try {
      const store = await cookies();
      token = store.get(ADMIN_COOKIE)?.value;
    } catch {
      if (!request) return false;
      token = parseCookieValue(request.headers.get("cookie"), ADMIN_COOKIE);
    }
    return verifyAdminSessionToken(token);
  } catch {
    return false;
  }
}
