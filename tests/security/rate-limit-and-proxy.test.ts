import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";

type Mods = {
  db: typeof import("@/lib/db");
  rateLimit: typeof import("@/lib/rate-limit");
  auth: typeof import("@/lib/admin-auth");
  loginRoute: typeof import("@/app/api/admin/login/route");
  chatRoute: typeof import("@/app/api/chat/route");
  productsRoute: typeof import("@/app/api/products/route");
  productByIdRoute: typeof import("@/app/api/products/[id]/route");
  orderByIdRoute: typeof import("@/app/api/orders/[id]/route");
  leadByIdRoute: typeof import("@/app/api/leads/[id]/route");
  clientByIdRoute: typeof import("@/app/api/clients/[id]/route");
};

let tmpDir: string;
let dbPath: string;
let m: Mods;
const origEnv = { ...process.env };

function resetProxyEnv() {
  delete process.env.TRUST_PROXY_HEADERS;
  delete process.env.TRUST_CLOUDFLARE;
  delete process.env.TRUSTED_PROXY_IPS;
  delete process.env.AI_HOURLY_LLM_LIMIT;
  delete process.env.AI_HOURLY_LLM_LIMIT_PER_IP;
  delete process.env.AI_DAILY_LLM_LIMIT;
  delete process.env.AI_DAILY_LLM_LIMIT_PER_IP;
  delete process.env.AI_DAILY_LLM_LIMIT_UNVERIFIED;
  delete process.env.OPENAI_API_KEY;
}

function makeReq(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    ip?: string;
  }
): NextRequest {
  const method = options?.method ?? "POST";
  const req = new NextRequest(url, {
    method,
    headers: {
      host: "turan.test",
      origin: "http://turan.test",
      "sec-fetch-site": "same-origin",
      ...(options?.body !== undefined ? { "content-type": "application/json" } : {}),
      ...(options?.headers ?? {}),
    },
    ...(options?.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
  if (options?.ip) {
    Object.defineProperty(req, "ip", { value: options.ip, configurable: true });
  }
  return req;
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-sec-rl-"));
  dbPath = path.join(tmpDir, "turan.db");
  process.env.DATABASE_PATH = dbPath;
  process.env.ADMIN_PASSWORD = "correct-horse-battery";
  process.env.ADMIN_SESSION_SECRET = "test-session-secret-0123456789abcdef";

  m = {
    db: await import("@/lib/db"),
    rateLimit: await import("@/lib/rate-limit"),
    auth: await import("@/lib/admin-auth"),
    loginRoute: await import("@/app/api/admin/login/route"),
    chatRoute: await import("@/app/api/chat/route"),
    productsRoute: await import("@/app/api/products/route"),
    productByIdRoute: await import("@/app/api/products/[id]/route"),
    orderByIdRoute: await import("@/app/api/orders/[id]/route"),
    leadByIdRoute: await import("@/app/api/leads/[id]/route"),
    clientByIdRoute: await import("@/app/api/clients/[id]/route"),
  };
  m.db.getDb();
  execFileSync(
    process.execPath,
    ["scripts/migrate-security.mjs", "--db", dbPath, "--apply"],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
  );
});

beforeEach(() => {
  resetProxyEnv();
  m.db.getDb().exec("DELETE FROM rate_limits");
});

after(() => {
  Object.assign(process.env, origEnv);
  m.db.closeDb();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

describe("rate limiting & trusted proxy chain (AUD-002)", () => {
  it("excludes User-Agent and Accept-Language so rotating them cannot bypass limits", () => {
    const req1 = makeReq("http://turan.test/api/lead", {
      headers: {
        "user-agent": "Mozilla/5.0 AgentOne",
        "accept-language": "ru-RU,ru;q=0.9",
      },
    });
    const req2 = makeReq("http://turan.test/api/lead", {
      headers: {
        "user-agent": "CustomBot/99.9",
        "accept-language": "en-US,en;q=0.8",
      },
    });

    assert.equal(m.rateLimit.resolveClientIp(req1), "unverified");
    assert.equal(m.rateLimit.resolveClientIp(req2), "unverified");
    assert.equal(
      m.rateLimit.clientKey(req1, "lead"),
      m.rateLimit.clientKey(req2, "lead")
    );

    assert.equal(m.rateLimit.rateLimit(m.rateLimit.clientKey(req1, "lead"), 2, 60_000).ok, true);
    assert.equal(m.rateLimit.rateLimit(m.rateLimit.clientKey(req2, "lead"), 2, 60_000).ok, true);
    const blocked = m.rateLimit.rateLimit(m.rateLimit.clientKey(req2, "lead"), 2, 60_000);
    assert.equal(blocked.ok, false);
  });

  it("ignores spoofed proxy headers when trust flags are disabled", () => {
    const spoofed = makeReq("http://turan.test/api/lead", {
      headers: {
        "x-forwarded-for": "1.2.3.4, 5.6.7.8",
        "x-real-ip": "9.9.9.9",
        "cf-connecting-ip": "8.8.4.4",
      },
    });
    const identity = m.rateLimit.resolveClientIdentity(spoofed);
    assert.equal(identity.source, "unverified");
    assert.equal(identity.key, "unverified");
  });

  it("walks X-Forwarded-For right-to-left using TRUSTED_PROXY_IPS CIDR chain", () => {
    process.env.TRUST_PROXY_HEADERS = "1";
    process.env.TRUSTED_PROXY_IPS = "127.0.0.1, 10.0.0.0/8, fc00::/7";

    // Client spoofed leftmost 8.8.8.8; real client 198.51.100.42 passed via trusted proxies 10.1.2.3 -> ::ffff:10.1.2.4
    const proxied = makeReq("http://turan.test/api/lead", {
      headers: {
        "x-forwarded-for": "8.8.8.8, 198.51.100.42, 10.1.2.3, ::ffff:10.1.2.4",
      },
      ip: "127.0.0.1",
    });
    const id = m.rateLimit.resolveClientIdentity(proxied);
    assert.equal(id.source, "proxy-chain");
    assert.equal(id.ip, "198.51.100.42");

    // Direct connection from untrusted socket peer spoofing X-Forwarded-For is rejected
    const untrustedDirect = makeReq("http://turan.test/api/lead", {
      headers: { "x-forwarded-for": "1.1.1.1, 10.0.0.5" },
      ip: "203.0.113.99",
    });
    const directId = m.rateLimit.resolveClientIdentity(untrustedDirect);
    assert.equal(directId.source, "runtime");
    assert.equal(directId.ip, "203.0.113.99");
  });

  it("validates TRUST_CLOUDFLARE=1 against TRUSTED_PROXY_IPS when configured", () => {
    process.env.TRUST_CLOUDFLARE = "1";
    process.env.TRUSTED_PROXY_IPS = "173.245.48.0/20, 127.0.0.1";

    const validCf = makeReq("http://turan.test/api/lead", {
      headers: {
        "cf-connecting-ip": "198.51.100.12",
        "x-forwarded-for": "198.51.100.12, 173.245.48.5",
      },
    });
    assert.equal(m.rateLimit.resolveClientIp(validCf), "198.51.100.12");

    // Spoofed CF-Connecting-IP arriving via untrusted hop falls back to unverified
    const spoofedCf = makeReq("http://turan.test/api/lead", {
      headers: {
        "cf-connecting-ip": "198.51.100.12",
        "x-forwarded-for": "198.51.100.12, 198.51.100.200",
      },
    });
    assert.equal(m.rateLimit.resolveClientIp(spoofedCf), "unverified");
  });
});

describe("admin login protection without global DoS (AUD-002)", () => {
  it("applies per-IP backoff and rate limiting while never locking out legitimate admin IP", async () => {
    process.env.TRUST_PROXY_HEADERS = "1";
    process.env.TRUSTED_PROXY_IPS = "10.0.0.1";

    const warnings: string[] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };

    try {
      // Attacker floods wrong passwords from 198.51.100.77
      for (let i = 0; i < 3; i += 1) {
        const res = await m.loginRoute.POST(
          makeReq("http://turan.test/api/admin/login", {
            headers: { "x-forwarded-for": `8.8.8.${i}, 198.51.100.77, 10.0.0.1` },
            body: { password: `wrong-${i}` },
          })
        );
        assert.equal(res.status, 401);
      }

      // 4th attempt from attacker IP is immediately throttled by exponential backoff (429 + Retry-After)
      const throttled = await m.loginRoute.POST(
        makeReq("http://turan.test/api/admin/login", {
          headers: { "x-forwarded-for": "198.51.100.77, 10.0.0.1" },
          body: { password: "wrong" },
        })
      );
      assert.equal(throttled.status, 429);
      assert.ok(Number(throttled.headers.get("Retry-After")) >= 1);

      // Legitimate administrator from a different IP logs in unhindered!
      const legit = await m.loginRoute.POST(
        makeReq("http://turan.test/api/admin/login", {
          headers: { "x-forwarded-for": "203.0.113.10, 10.0.0.1" },
          body: { password: "correct-horse-battery" },
        })
      );
      assert.equal(legit.status, 200);
      assert.ok(legit.cookies.get(m.auth.ADMIN_COOKIE)?.value);

      assert.ok(
        warnings.some((w) => w.includes("suspicious_login_activity")),
        "suspicious login activity must be logged"
      );
      assert.ok(
        warnings.every((w) => !w.includes("correct-horse-battery") && !w.includes("wrong-")),
        "logs must never expose passwords"
      );
    } finally {
      console.warn = origWarn;
    }
  });
});

describe("OpenAI budget protection & admin mutation rate limiting (AUD-002, AUD-025)", () => {
  it("caps paid LLM budget across rotating User-Agent headers in unverified mode", async () => {
    process.env.AI_DAILY_LLM_LIMIT_PER_IP = "2";
    process.env.AI_DAILY_LLM_LIMIT_UNVERIFIED = "2";
    process.env.AI_HOURLY_LLM_LIMIT_PER_IP = "10";
    process.env.AI_DAILY_LLM_LIMIT = "100";

    for (let i = 0; i < 2; i += 1) {
      const res = await m.chatRoute.POST(
        makeReq("http://turan.test/api/chat", {
          headers: { "user-agent": `AttackerUA/${i}` },
          body: { message: "Здравствуйте, какие услуги у вас есть?", sessionId: `sess-ua-${i}-1234` },
        })
      );
      assert.equal(res.status, 200);
    }

    // Check SQLite rate_limits bucket confirms single shared unverified daily counter
    const row = m.db
      .getDb()
      .prepare("SELECT count FROM rate_limits WHERE key = 'chat-llm-day-ip:unverified'")
      .get() as { count: number } | undefined;
    assert.equal(row?.count, 2);

    // Next turn (even with new User-Agent) triggers cap -> stays on fallbackOnly=true
    const res3 = await m.chatRoute.POST(
      makeReq("http://turan.test/api/chat", {
        headers: { "user-agent": "FreshBrowser/999" },
        body: { message: "Сколько стоит консультация?", sessionId: "sess-ua-999-1234" },
      })
    );
    assert.equal(res3.status, 200);
    const json3 = (await res3.json()) as { provider: string };
    assert.equal(json3.provider, "fallback");
  });

  it("enforces rate limits on admin mutations (products, orders, leads, clients)", async () => {
    process.env.TRUST_PROXY_HEADERS = "1";
    process.env.TRUSTED_PROXY_IPS = "10.0.0.1";
    const session = m.auth.createAdminSession({ ipAddress: "203.0.113.5" });
    const headers = {
      "x-forwarded-for": "203.0.113.5, 10.0.0.1",
      cookie: `${m.auth.ADMIN_COOKIE}=${session.token}`,
    };

    // Exhaust shared admin-products-write limit (60/min)
    for (let i = 0; i < 60; i += 1) {
      const r = await m.productByIdRoute.DELETE(
        makeReq("http://turan.test/api/products/nonexistent", { method: "DELETE", headers }),
        { params: Promise.resolve({ id: "nonexistent" }) }
      );
      assert.equal(r.status, 404);
    }
    const prodLimited = await m.productsRoute.POST(
      makeReq("http://turan.test/api/products", {
        method: "POST",
        headers,
        body: { title: "X", description: "Y", price: 100 },
      })
    );
    assert.equal(prodLimited.status, 429);

    // Exhaust admin-orders-write (60/min)
    for (let i = 0; i < 60; i += 1) {
      await m.orderByIdRoute.DELETE(
        makeReq("http://turan.test/api/orders/none", { method: "DELETE", headers }),
        { params: Promise.resolve({ id: "none" }) }
      );
    }
    const orderLimited = await m.orderByIdRoute.PATCH(
      makeReq("http://turan.test/api/orders/none", {
        method: "PATCH",
        headers,
        body: { status: "done" },
      }),
      { params: Promise.resolve({ id: "none" }) }
    );
    assert.equal(orderLimited.status, 429);

    // Exhaust admin-leads-write (60/min)
    for (let i = 0; i < 60; i += 1) {
      await m.leadByIdRoute.DELETE(
        makeReq("http://turan.test/api/leads/none", { method: "DELETE", headers }),
        { params: Promise.resolve({ id: "none" }) }
      );
    }
    const leadLimited = await m.leadByIdRoute.PATCH(
      makeReq("http://turan.test/api/leads/none", {
        method: "PATCH",
        headers,
        body: { status: "done" },
      }),
      { params: Promise.resolve({ id: "none" }) }
    );
    assert.equal(leadLimited.status, 429);

    // Exhaust admin-clients-write (60/min)
    for (let i = 0; i < 60; i += 1) {
      await m.clientByIdRoute.DELETE(
        makeReq("http://turan.test/api/clients/none", { method: "DELETE", headers }),
        { params: Promise.resolve({ id: "none" }) }
      );
    }
    const clientLimited = await m.clientByIdRoute.DELETE(
      makeReq("http://turan.test/api/clients/none", { method: "DELETE", headers }),
      { params: Promise.resolve({ id: "none" }) }
    );
    assert.equal(clientLimited.status, 429);
  });
});
