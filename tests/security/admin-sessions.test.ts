import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

type Mods = {
  db: typeof import("@/lib/db");
  auth: typeof import("@/lib/admin-auth");
  http: typeof import("@/lib/http");
  loginRoute: typeof import("@/app/api/admin/login/route");
  revokeAllRoute: typeof import("@/app/api/admin/sessions/revoke-all/route");
};

let tmpDir: string;
let dbPath: string;
let m: Mods;
const origEnv = { ...process.env };

function makeReq(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): NextRequest {
  const method = options?.method ?? "POST";
  return new NextRequest(url, {
    method,
    headers: {
      host: "admin.test",
      origin: "http://admin.test",
      "sec-fetch-site": "same-origin",
      ...(options?.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options?.headers ?? {}),
    },
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-sec-sess-"));
  dbPath = path.join(tmpDir, "turan.db");
  process.env.DATABASE_PATH = dbPath;
  process.env.ADMIN_PASSWORD = "initial-strong-password";
  process.env.ADMIN_SESSION_SECRET = "session-secret-key-9876543210abcdef";

  m = {
    db: await import("@/lib/db"),
    auth: await import("@/lib/admin-auth"),
    http: await import("@/lib/http"),
    loginRoute: await import("@/app/api/admin/login/route"),
    revokeAllRoute: await import("@/app/api/admin/sessions/revoke-all/route"),
  };
  m.db.getDb(); // Base tables only — NO auth_sessions_v1 yet
});

after(() => {
  Object.assign(process.env, origEnv);
  m.db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("admin sessions fail-closed & migration gate (AUD-003)", () => {
  it("fails closed before auth_sessions_v1 migration is applied", async () => {
    assert.equal(m.auth.isAdminSessionStorageReady(), false);
    assert.equal(m.auth.verifyAdminSessionToken("v2.00000000-0000-4000-8000-000000000000.x.y"), false);
    assert.throws(
      () => m.auth.createAdminSession(),
      (e: { code?: string }) => e.code === "session_storage_unavailable"
    );

    const res = await m.loginRoute.POST(
      makeReq("http://admin.test/api/admin/login", {
        body: { password: "initial-strong-password" },
      })
    );
    assert.equal(res.status, 503);
    const json = (await res.json()) as { error: string };
    assert.equal(json.error, "session_storage_unavailable");

    // Apply migration
    execFileSync(
      process.execPath,
      ["scripts/migrate-security.mjs", "--db", dbPath, "--apply"],
      { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
    );
    assert.equal(m.auth.isAdminSessionStorageReady(), true);
  });
});

describe("server-side admin sessions lifecycle (AUD-003)", () => {
  it("issues CSPRNG tokens, stores only SHA-256 hashes, and enforces cookie flags", () => {
    const s1 = m.auth.createAdminSession({ ipAddress: "198.51.100.1" });
    const s2 = m.auth.createAdminSession({ ipAddress: "198.51.100.2" });
    assert.notEqual(s1.token, s2.token);
    assert.notEqual(s1.sessionId, s2.sessionId);
    assert.match(s1.token, /^v2\.[0-9a-f-]{36}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);

    // Raw token must never be stored in SQLite
    const row = m.db
      .getDb()
      .prepare("SELECT token_hash FROM admin_sessions WHERE id = ?")
      .get(s1.sessionId) as { token_hash: string };
    assert.equal(row.token_hash.length, 64);
    assert.notEqual(row.token_hash, s1.token);
    assert.equal(m.auth.verifyAdminSessionToken(s1.token), true);

    const prevNodeEnv = process.env.NODE_ENV;
    (process.env as Record<string, string | undefined>).NODE_ENV = "production";
    try {
      const prodOpts = m.auth.adminCookieOptions();
      assert.equal(prodOpts.httpOnly, true);
      assert.equal(prodOpts.secure, true);
      assert.equal(prodOpts.sameSite, "strict");
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
    }
  });

  it("immediately invalidates a revoked session upon logout (DELETE /api/admin/login)", async () => {
    const s1 = m.auth.createAdminSession();
    const s2 = m.auth.createAdminSession();
    assert.equal(m.auth.verifyAdminSessionToken(s1.token), true);
    assert.equal(m.auth.verifyAdminSessionToken(s2.token), true);

    const res = await m.loginRoute.DELETE(
      makeReq("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: { cookie: `${m.auth.ADMIN_COOKIE}=${s1.token}` },
      })
    );
    assert.equal(res.status, 200);

    // Replaying s1 immediately fails on server, while s2 remains active
    assert.equal(m.auth.verifyAdminSessionToken(s1.token), false);
    assert.equal(m.auth.verifyAdminSessionToken(s2.token), true);
  });

  it("revokes ALL sessions via /api/admin/sessions/revoke-all and allows new login", async () => {
    const a = m.auth.createAdminSession();
    const b = m.auth.createAdminSession();

    const revokeRes = await m.revokeAllRoute.POST(
      makeReq("http://admin.test/api/admin/sessions/revoke-all", {
        method: "POST",
        headers: { cookie: `${m.auth.ADMIN_COOKIE}=${a.token}` },
      })
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(m.auth.verifyAdminSessionToken(a.token), false);
    assert.equal(m.auth.verifyAdminSessionToken(b.token), false);

    // Subsequent login works cleanly
    const c = m.auth.createAdminSession();
    assert.equal(m.auth.verifyAdminSessionToken(c.token), true);
  });

  it("immediately revokes all sessions when ADMIN_PASSWORD changes", () => {
    const session = m.auth.createAdminSession();
    assert.equal(m.auth.verifyAdminSessionToken(session.token), true);

    process.env.ADMIN_PASSWORD = "rotated-new-password-2026";
    assert.equal(m.auth.verifyAdminSessionToken(session.token), false);

    // Restoring the old password does NOT revive a password_changed-revoked session!
    process.env.ADMIN_PASSWORD = "initial-strong-password";
    assert.equal(m.auth.verifyAdminSessionToken(session.token), false);
  });

  it("cleans up expired sessions and rejects expired tokens", () => {
    const expired = m.auth.createAdminSession({ ttlMs: 5_000 });
    m.db
      .getDb()
      .prepare("UPDATE admin_sessions SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 1_000, expired.sessionId);

    assert.equal(m.auth.verifyAdminSessionToken(expired.token), false);

    const exp2 = m.auth.createAdminSession({ ttlMs: 5_000 });
    m.db
      .getDb()
      .prepare("UPDATE admin_sessions SET expires_at = ? WHERE id = ?")
      .run(Date.now() - 500, exp2.sessionId);

    const purged = m.auth.cleanupExpiredAdminSessions();
    assert.ok(purged >= 1);
    const remaining = m.db
      .getDb()
      .prepare("SELECT 1 FROM admin_sessions WHERE id = ?")
      .get(exp2.sessionId);
    assert.equal(remaining, undefined);
  });

  it("fails closed if session store is unavailable or tampered with", () => {
    const valid = m.auth.createAdminSession();
    assert.equal(m.auth.verifyAdminSessionToken(valid.token), true);

    // Simulate missing/unavailable session storage table
    m.db.getDb().exec("ALTER TABLE admin_sessions RENAME TO admin_sessions_bak");
    try {
      assert.equal(m.auth.verifyAdminSessionToken(valid.token), false);
    } finally {
      m.db.getDb().exec("ALTER TABLE admin_sessions_bak RENAME TO admin_sessions");
    }
    assert.equal(m.auth.verifyAdminSessionToken(valid.token), true);
  });
});

describe("CSRF hardening & logout protection (AUD-022)", () => {
  it("blocks same-site, cross-site, none, mismatched Origin/Referer, and cookie-bearing browser requests without Origin", async () => {
    const s = m.auth.createAdminSession();

    const badLogoutRequests = [
      // same-site subdomain escalation blocked
      new NextRequest("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: {
          host: "admin.test",
          origin: "http://admin.test",
          "sec-fetch-site": "same-site",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }),
      // cross-site blocked
      new NextRequest("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: {
          host: "admin.test",
          origin: "https://evil.example",
          "sec-fetch-site": "cross-site",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }),
      // Sec-Fetch-Site: none on mutation blocked
      new NextRequest("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: {
          host: "admin.test",
          "sec-fetch-site": "none",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }),
      // Cookie present without Origin/Referer/Sec-Fetch-Site=same-origin blocked
      new NextRequest("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: {
          host: "admin.test",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }),
      // Mismatched Referer blocked
      new NextRequest("http://admin.test/api/admin/login", {
        method: "DELETE",
        headers: {
          host: "admin.test",
          referer: "https://evil.example/logout.html",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }),
    ];

    for (const req of badLogoutRequests) {
      const res = await m.loginRoute.DELETE(req);
      assert.equal(res.status, 403);
      // Session MUST remain intact after blocked CSRF logout!
      assert.equal(m.auth.verifyAdminSessionToken(s.token), true);
    }

    // Revoke-all also protected against CSRF
    const badRevokeAll = new NextRequest(
      "http://admin.test/api/admin/sessions/revoke-all",
      {
        method: "POST",
        headers: {
          host: "admin.test",
          origin: "http://sub.admin.test",
          "sec-fetch-site": "same-site",
          cookie: `${m.auth.ADMIN_COOKIE}=${s.token}`,
        },
      }
    );
    assert.equal((await m.revokeAllRoute.POST(badRevokeAll)).status, 403);
    assert.equal(m.auth.verifyAdminSessionToken(s.token), true);
  });
});
