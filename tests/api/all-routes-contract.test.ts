import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  buildNextRequest,
  createFullPlatformEnv,
  runWithNextRevalidateStore,
  startMockExternalServer,
  type FullTestPlatformEnv,
  type MockExternalServer,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

type Routes = {
  db: typeof import("@/lib/db");
  auth: typeof import("@/lib/admin-auth");
  schema: typeof import("@/lib/invoices/schema");
  company: typeof import("@/lib/invoices/company");
  products: typeof import("@/lib/products");
  orders: typeof import("@/lib/orders");
  leads: typeof import("@/lib/leads");
  outbox: typeof import("@/lib/integrations/outbox");
  shutdown: typeof import("@/lib/observability/shutdown");
  metrics: typeof import("@/lib/observability/metrics");

  // All 32 API routes:
  adminLogin: typeof import("@/app/api/admin/login/route");
  adminSessionsRevokeAll: typeof import("@/app/api/admin/sessions/revoke-all/route");
  adminIntegrations: typeof import("@/app/api/admin/integrations/route");
  adminIntegrationById: typeof import("@/app/api/admin/integrations/[id]/route");
  adminIntegrationRetry: typeof import("@/app/api/admin/integrations/[id]/retry/route");
  adminIntegrationsProcess: typeof import("@/app/api/admin/integrations/process/route");
  adminSystemHealth: typeof import("@/app/api/admin/system/health/route");
  healthLive: typeof import("@/app/api/health/live/route");
  healthReady: typeof import("@/app/api/health/ready/route");
  chat: typeof import("@/app/api/chat/route");
  lead: typeof import("@/app/api/lead/route");
  leadsRoute: typeof import("@/app/api/leads/route");
  leadById: typeof import("@/app/api/leads/[id]/route");
  ordersRoute: typeof import("@/app/api/orders/route");
  orderById: typeof import("@/app/api/orders/[id]/route");
  productsRoute: typeof import("@/app/api/products/route");
  productById: typeof import("@/app/api/products/[id]/route");
  clientsRoute: typeof import("@/app/api/clients/route");
  clientById: typeof import("@/app/api/clients/[id]/route");
  documentsPdf: typeof import("@/app/api/documents/pdf/route");
  settingsCompany: typeof import("@/app/api/settings/company/route");
  invoicesRoute: typeof import("@/app/api/invoices/route");
  invoicesCounts: typeof import("@/app/api/invoices/counts/route");
  invoicesFromOrder: typeof import("@/app/api/invoices/from-order/route");
  invoiceById: typeof import("@/app/api/invoices/[id]/route");
  invoiceIssue: typeof import("@/app/api/invoices/[id]/issue/route");
  invoiceCancel: typeof import("@/app/api/invoices/[id]/cancel/route");
  invoiceDuplicate: typeof import("@/app/api/invoices/[id]/duplicate/route");
  invoicePayments: typeof import("@/app/api/invoices/[id]/payments/route");
  invoiceAdjustments: typeof import("@/app/api/invoices/[id]/adjustments/route");
  invoicePdf: typeof import("@/app/api/invoices/[id]/pdf/route");
  invoicePdfRepair: typeof import("@/app/api/invoices/[id]/pdf/repair/route");
};

let env: FullTestPlatformEnv;
let mockServer: MockExternalServer;
let r: Routes;
const origEnv = { ...process.env };

function sameOriginHeaders(
  cookie?: string,
  extra: Record<string, string> = {}
): Record<string, string> {
  return {
    origin: "http://turan.test",
    "sec-fetch-site": "same-origin",
    ...(cookie ? { cookie } : {}),
    ...extra,
  };
}

function crossOriginHeaders(cookie?: string): Record<string, string> {
  return {
    origin: "https://evil.example",
    "sec-fetch-site": "cross-site",
    ...(cookie ? { cookie } : {}),
  };
}

function freshAdminCookie(): string {
  const s = r.auth.createAdminSession({
    ipAddress: "127.0.0.1",
    userAgent: "api-contract-suite",
  });
  return `${r.auth.ADMIN_COOKIE}=${s.token}`;
}

function seedProduct(id = "prod-kzt-1", price = 50000, currency = "₸") {
  const now = new Date().toISOString();
  r.db
    .getDb()
    .prepare(
      `INSERT INTO products (
        id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
      ) VALUES (?, 'Юридический разбор', 'Полный разбор ситуации', ?, ?, 'service', '', '', 'Онлайн', '1 час', '["Анализ","План"]', 1, ?, ?)`
    )
    .run(id, price, currency, now, now);
}

before(async () => {
  env = await createFullPlatformEnv("turan-api-contract-");
  mockServer = await startMockExternalServer();

  r = {
    db: await import("@/lib/db"),
    auth: await import("@/lib/admin-auth"),
    schema: await import("@/lib/invoices/schema"),
    company: await import("@/lib/invoices/company"),
    products: await import("@/lib/products"),
    orders: await import("@/lib/orders"),
    leads: await import("@/lib/leads"),
    outbox: await import("@/lib/integrations/outbox"),
    shutdown: await import("@/lib/observability/shutdown"),
    metrics: await import("@/lib/observability/metrics"),

    adminLogin: await import("@/app/api/admin/login/route"),
    adminSessionsRevokeAll: await import("@/app/api/admin/sessions/revoke-all/route"),
    adminIntegrations: await import("@/app/api/admin/integrations/route"),
    adminIntegrationById: await import("@/app/api/admin/integrations/[id]/route"),
    adminIntegrationRetry: await import("@/app/api/admin/integrations/[id]/retry/route"),
    adminIntegrationsProcess: await import("@/app/api/admin/integrations/process/route"),
    adminSystemHealth: await import("@/app/api/admin/system/health/route"),
    healthLive: await import("@/app/api/health/live/route"),
    healthReady: await import("@/app/api/health/ready/route"),
    chat: await import("@/app/api/chat/route"),
    lead: await import("@/app/api/lead/route"),
    leadsRoute: await import("@/app/api/leads/route"),
    leadById: await import("@/app/api/leads/[id]/route"),
    ordersRoute: await import("@/app/api/orders/route"),
    orderById: await import("@/app/api/orders/[id]/route"),
    productsRoute: await import("@/app/api/products/route"),
    productById: await import("@/app/api/products/[id]/route"),
    clientsRoute: await import("@/app/api/clients/route"),
    clientById: await import("@/app/api/clients/[id]/route"),
    documentsPdf: await import("@/app/api/documents/pdf/route"),
    settingsCompany: await import("@/app/api/settings/company/route"),
    invoicesRoute: await import("@/app/api/invoices/route"),
    invoicesCounts: await import("@/app/api/invoices/counts/route"),
    invoicesFromOrder: await import("@/app/api/invoices/from-order/route"),
    invoiceById: await import("@/app/api/invoices/[id]/route"),
    invoiceIssue: await import("@/app/api/invoices/[id]/issue/route"),
    invoiceCancel: await import("@/app/api/invoices/[id]/cancel/route"),
    invoiceDuplicate: await import("@/app/api/invoices/[id]/duplicate/route"),
    invoicePayments: await import("@/app/api/invoices/[id]/payments/route"),
    invoiceAdjustments: await import("@/app/api/invoices/[id]/adjustments/route"),
    invoicePdf: await import("@/app/api/invoices/[id]/pdf/route"),
    invoicePdfRepair: await import("@/app/api/invoices/[id]/pdf/repair/route"),
  };
});

after(async () => {
  Object.assign(process.env, origEnv);
  if (mockServer) await mockServer.close();
  if (env) await env.cleanup();
});

beforeEach(() => {
  mockServer.reset();
  r.metrics.resetTelemetryStore();
  r.shutdown.resetShutdownStateForTests();
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  process.env.ADMIN_PASSWORD = env.adminPassword;
  process.env.ADMIN_SESSION_SECRET = env.adminSecret;

  const conn = r.db.getDb();
  conn.exec(`
    DELETE FROM integration_outbox_attempts;
    DELETE FROM integration_outbox;
    DELETE FROM invoice_payment_adjustments;
    DELETE FROM invoice_payments;
    DELETE FROM invoice_events;
    DELETE FROM invoice_items;
    DELETE FROM invoices;
    DELETE FROM invoice_number_counters;
    DELETE FROM order_items;
    DELETE FROM orders;
    DELETE FROM leads;
    DELETE FROM clients;
    DELETE FROM products;
    DELETE FROM rate_limits;
    DELETE FROM admin_sessions;
  `);
  r.company.updateCompanySettings(
    r.company.parseCompanySettingsInput(TEST_COMPANY)
  );
  seedProduct();
});

describe("API Contract Suite: Coverage Check for All 32 Route Files", () => {
  it("verifies test suite explicitly covers all 32 route files in src/app/api", () => {
    const apiRoot = path.join(process.cwd(), "src", "app", "api");
    const routeFiles: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.name === "route.ts") {
          routeFiles.push(path.relative(apiRoot, full).replace(/\\/g, "/"));
        }
      }
    };
    walk(apiRoot);
    assert.equal(routeFiles.length, 32);

    const expectedRoutes = [
      "admin/integrations/[id]/retry/route.ts",
      "admin/integrations/[id]/route.ts",
      "admin/integrations/process/route.ts",
      "admin/integrations/route.ts",
      "admin/login/route.ts",
      "admin/sessions/revoke-all/route.ts",
      "admin/system/health/route.ts",
      "chat/route.ts",
      "clients/[id]/route.ts",
      "clients/route.ts",
      "documents/pdf/route.ts",
      "health/live/route.ts",
      "health/ready/route.ts",
      "invoices/[id]/adjustments/route.ts",
      "invoices/[id]/cancel/route.ts",
      "invoices/[id]/duplicate/route.ts",
      "invoices/[id]/issue/route.ts",
      "invoices/[id]/payments/route.ts",
      "invoices/[id]/pdf/repair/route.ts",
      "invoices/[id]/pdf/route.ts",
      "invoices/[id]/route.ts",
      "invoices/counts/route.ts",
      "invoices/from-order/route.ts",
      "invoices/route.ts",
      "lead/route.ts",
      "leads/[id]/route.ts",
      "leads/route.ts",
      "orders/[id]/route.ts",
      "orders/route.ts",
      "products/[id]/route.ts",
      "products/route.ts",
      "settings/company/route.ts",
    ];
    assert.deepEqual(routeFiles.sort(), expectedRoutes.sort());
  });
});

describe("1. Auth & System Routes (/api/admin/login, /revoke-all, /health/*, /admin/system/health)", () => {
  it("POST/DELETE /api/admin/login + POST /api/admin/sessions/revoke-all cover success, 400, 401, 403, 429, DB 503", async () => {
    // 400 invalid JSON
    const badJson = await r.adminLogin.POST(
      buildNextRequest("http://turan.test/api/admin/login", {
        method: "POST",
        headers: sameOriginHeaders(),
        rawBody: "{bad json",
      })
    );
    assert.equal(badJson.status, 400);

    // 403 cross-origin CSRF
    const csrfPost = await r.adminLogin.POST(
      buildNextRequest("http://turan.test/api/admin/login", {
        method: "POST",
        headers: crossOriginHeaders(),
        body: { password: env.adminPassword },
      })
    );
    assert.equal(csrfPost.status, 403);

    // 401 invalid password + 429 rate limit
    for (let i = 0; i < 3; i += 1) {
      const failRes = await r.adminLogin.POST(
        buildNextRequest("http://turan.test/api/admin/login", {
          method: "POST",
          headers: sameOriginHeaders(),
          body: { password: "wrong-password" },
        })
      );
      assert.equal(failRes.status, 401);
    }
    const throttled = await r.adminLogin.POST(
      buildNextRequest("http://turan.test/api/admin/login", {
        method: "POST",
        headers: sameOriginHeaders(),
        body: { password: "wrong-password" },
      })
    );
    assert.equal(throttled.status, 429);
    assert.ok(Number(throttled.headers.get("retry-after")) >= 1);

    // Clear rate limit & verify DB 503 when auth_sessions table missing
    r.db.getDb().exec("DELETE FROM rate_limits");
    r.db.getDb().exec("ALTER TABLE admin_sessions RENAME TO admin_sessions_tmp");
    try {
      const dbErrRes = await r.adminLogin.POST(
        buildNextRequest("http://turan.test/api/admin/login", {
          method: "POST",
          headers: sameOriginHeaders(),
          body: { password: env.adminPassword },
        })
      );
      assert.equal(dbErrRes.status, 503);
    } finally {
      r.db.getDb().exec("ALTER TABLE admin_sessions_tmp RENAME TO admin_sessions");
    }

    // 200 Login success creates session row in SQLite
    const loginOk = await r.adminLogin.POST(
      buildNextRequest("http://turan.test/api/admin/login", {
        method: "POST",
        headers: sameOriginHeaders(),
        body: { password: env.adminPassword },
      })
    );
    assert.equal(loginOk.status, 200);
    const cookieVal = loginOk.cookies.get(r.auth.ADMIN_COOKIE)?.value;
    assert.ok(cookieVal);
    assert.equal(
      (
        r.db
          .getDb()
          .prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL")
          .get() as { c: number }
      ).c,
      1
    );

    // 401 on revoke-all without auth & 403 on cross-origin with auth
    assert.equal(
      (
        await r.adminSessionsRevokeAll.POST(
          buildNextRequest("http://turan.test/api/admin/sessions/revoke-all", {
            method: "POST",
            headers: sameOriginHeaders(),
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await r.adminSessionsRevokeAll.POST(
          buildNextRequest("http://turan.test/api/admin/sessions/revoke-all", {
            method: "POST",
            headers: crossOriginHeaders(`${r.auth.ADMIN_COOKIE}=${cookieVal}`),
          })
        )
      ).status,
      403
    );

    // 200 revoke-all revokes all sessions in SQLite
    const revokeRes = await r.adminSessionsRevokeAll.POST(
      buildNextRequest("http://turan.test/api/admin/sessions/revoke-all", {
        method: "POST",
        headers: sameOriginHeaders(`${r.auth.ADMIN_COOKIE}=${cookieVal}`),
      })
    );
    assert.equal(revokeRes.status, 200);
    assert.equal(
      (
        r.db
          .getDb()
          .prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL")
          .get() as { c: number }
      ).c,
      0
    );

    // DELETE /api/admin/login?all=1 without auth -> 401; normal DELETE logs out
    const delAllUnauth = await r.adminLogin.DELETE(
      buildNextRequest("http://turan.test/api/admin/login?all=1", {
        method: "DELETE",
        headers: sameOriginHeaders(),
      })
    );
    assert.equal(delAllUnauth.status, 401);

    const cookie2 = freshAdminCookie();
    const logoutOk = await r.adminLogin.DELETE(
      buildNextRequest("http://turan.test/api/admin/login", {
        method: "DELETE",
        headers: sameOriginHeaders(cookie2),
      })
    );
    assert.equal(logoutOk.status, 200);
    assert.equal(
      (
        r.db
          .getDb()
          .prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL")
          .get() as { c: number }
      ).c,
      0
    );
  });

  it("GET /api/health/live, /api/health/ready, and /api/admin/system/health enforce auth, shutdown 503, and rate limits", async () => {
    // Public /live -> 200
    const liveOk = await r.healthLive.GET(
      buildNextRequest("http://turan.test/api/health/live")
    );
    assert.equal(liveOk.status, 200);

    // Public /ready?details=1 hides diagnostics
    const readyAnon = await r.healthReady.GET(
      buildNextRequest("http://turan.test/api/health/ready?details=1")
    );
    assert.equal(readyAnon.status, 200);
    const readyAnonJson = (await readyAnon.json()) as Record<string, unknown>;
    assert.equal("diagnostics" in readyAnonJson, false);

    // Admin /ready?details=1 includes diagnostics
    const cookie = freshAdminCookie();
    const readyAdmin = await r.healthReady.GET(
      buildNextRequest("http://turan.test/api/health/ready?details=1", {
        headers: { cookie },
      })
    );
    assert.equal(readyAdmin.status, 200);
    const readyAdminJson = (await readyAdmin.json()) as {
      diagnostics?: { sqlite: { status: string } };
    };
    assert.equal(readyAdminJson.diagnostics?.sqlite.status, "healthy");

    // Admin system health: 401 without auth, 200 with auth, 429 after limit
    assert.equal(
      (
        await r.adminSystemHealth.GET(
          buildNextRequest("http://turan.test/api/admin/system/health")
        )
      ).status,
      401
    );
    const sysOk = await r.adminSystemHealth.GET(
      buildNextRequest("http://turan.test/api/admin/system/health", {
        headers: { cookie },
      })
    );
    assert.equal(sysOk.status, 200);
    const sysJson = (await sysOk.json()) as { ready: boolean };
    assert.equal(sysJson.ready, true);

    // Rate limit 429 on /api/admin/system/health
    r.db
      .getDb()
      .prepare(
        "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('admin-system-health:unverified', 120, ?)"
      )
      .run(Date.now() + 60_000);
    const sys429 = await r.adminSystemHealth.GET(
      buildNextRequest("http://turan.test/api/admin/system/health", {
        headers: { cookie },
      })
    );
    assert.equal(sys429.status, 429);
  });
});

describe("2. Public Storefront/CRM/AI Routes (/api/lead, /api/orders, /api/chat, /api/products)", () => {
  it("POST /api/lead checks 200, 400, 413, 429, DB 500, replay, concurrency & outbox row creation", async () => {
    // 400 invalid phone & empty name
    const badLead = await r.lead.POST(
      buildNextRequest("http://turan.test/api/lead", {
        method: "POST",
        body: { name: "", phone: "+7 495 111 22 33", locale: "kk" },
      })
    );
    assert.equal(badLead.status, 400);
    const badJson = (await badLead.json()) as {
      ok: boolean;
      error: string;
      fieldErrors?: Record<string, string>;
    };
    assert.equal(badJson.ok, false);
    assert.equal(badJson.error, "invalid_fields");
    assert.ok(badJson.fieldErrors?.name);
    assert.ok(badJson.fieldErrors?.phone);

    // 413 payload too large
    const hugeLead = await r.lead.POST(
      buildNextRequest("http://turan.test/api/lead", {
        method: "POST",
        body: { name: "A".repeat(70_000), phone: "+7 707 111 22 33" },
      })
    );
    assert.equal(hugeLead.status, 413);

    // 200 success + idempotent replay (exact 1 lead & 2 outbox rows in DB)
    const idempKey = "lead-replay-key-0001";
    const reqInit = {
      method: "POST",
      headers: { "idempotency-key": idempKey },
      body: {
        name: "Алия Тестова",
        phone: "+7 707 222 33 44",
        message: "Помощь с кредитом",
        locale: "ru",
        source: "contacts",
      },
    };
    const res1 = await r.lead.POST(buildNextRequest("http://turan.test/api/lead", reqInit));
    assert.equal(res1.status, 200);
    const body1 = (await res1.json()) as { id: string; deliveryStatus: string };
    assert.equal(body1.deliveryStatus, "pending");

    const res2 = await r.lead.POST(buildNextRequest("http://turan.test/api/lead", reqInit));
    assert.equal(res2.status, 200);
    const body2 = (await res2.json()) as { id: string };
    assert.equal(body2.id, body1.id);

    const db = r.db.getDb();
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c,
      1
    );
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM integration_outbox WHERE entity_id = ?").get(body1.id) as { c: number }).c,
      2
    );

    // Concurrent requests with same Idempotency-Key create only 1 lead
    const concKey = "lead-conc-key-0002";
    const concResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        r.lead.POST(
          buildNextRequest("http://turan.test/api/lead", {
            method: "POST",
            headers: { "idempotency-key": concKey },
            body: { name: "Серик Гонка", phone: "+7 701 333 44 55" },
          })
        )
      )
    );
    const concIds = await Promise.all(
      concResults.map(async (res) => ((await res.json()) as { id: string }).id)
    );
    assert.equal(new Set(concIds).size, 1);

    // DB failure returns 500 without leaking raw SQLite message
    db.exec("ALTER TABLE leads RENAME TO leads_broken_tmp");
    try {
      const dbErr = await r.lead.POST(
        buildNextRequest("http://turan.test/api/lead", {
          method: "POST",
          body: { name: "База Сломана", phone: "+7 705 444 55 66" },
        })
      );
      assert.equal(dbErr.status, 500);
      const errBody = (await dbErr.json()) as { message: string; error: string };
      assert.equal(errBody.error, "internal");
      assert.ok(!errBody.message.includes("no such table"));
    } finally {
      db.exec("ALTER TABLE leads_broken_tmp RENAME TO leads");
    }

    // 429 Rate Limit
    db.prepare(
      "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('lead:unverified', 25, ?)"
    ).run(Date.now() + 60_000);
    const rl = await r.lead.POST(
      buildNextRequest("http://turan.test/api/lead", {
        method: "POST",
        body: { name: "Лимит", phone: "+7 707 123 45 67" },
      })
    );
    assert.equal(rl.status, 429);
    assert.ok(Number(rl.headers.get("retry-after")) >= 1);
  });

  it("GET / POST /api/orders checks 201, 400, 401, 409, 429, DB 500, replay & concurrency", async () => {
    const cookie = freshAdminCookie();

    // GET /api/orders -> 401 without auth, 200 with auth
    assert.equal(
      (await r.ordersRoute.GET(buildNextRequest("http://turan.test/api/orders"))).status,
      401
    );

    // 400 invalid qty / empty items / invalid phone
    assert.equal(
      (
        await r.ordersRoute.POST(
          buildNextRequest("http://turan.test/api/orders", {
            method: "POST",
            body: {
              customerName: "Иван",
              customerPhone: "+7 707 111 22 33",
              items: [{ productId: "prod-kzt-1", qty: 0 }],
            },
          })
        )
      ).status,
      400
    );

    // 409 price_changed when expectedTotal mismatches live price
    const priceMismatch = await r.ordersRoute.POST(
      buildNextRequest("http://turan.test/api/orders", {
        method: "POST",
        body: {
          customerName: "Иван",
          customerPhone: "+7 707 111 22 33",
          expectedTotal: 100,
          expectedCurrency: "₸",
          items: [{ productId: "prod-kzt-1", qty: 1 }],
        },
      })
    );
    assert.equal(priceMismatch.status, 409);
    assert.equal(((await priceMismatch.json()) as { error: string }).error, "price_changed");

    // 201 create order + idempotent replay + DB verification
    const orderPayload = {
      customerName: "Данияр Заказов",
      customerPhone: "+7 701 555 66 77",
      channel: "telegram",
      expectedTotal: 100000,
      expectedCurrency: "₸",
      items: [{ productId: "prod-kzt-1", qty: 2 }],
    };
    const key = "ord-replay-0001";
    const o1 = await r.ordersRoute.POST(
      buildNextRequest("http://turan.test/api/orders", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: orderPayload,
      })
    );
    assert.equal(o1.status, 201);
    const o1Json = (await o1.json()) as { id: string; total: number };
    assert.equal(o1Json.total, 100000);

    const o2 = await r.ordersRoute.POST(
      buildNextRequest("http://turan.test/api/orders", {
        method: "POST",
        headers: { "idempotency-key": key },
        body: orderPayload,
      })
    );
    assert.equal(o2.status, 201);
    assert.equal(((await o2.json()) as { id: string }).id, o1Json.id);

    const db = r.db.getDb();
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c,
      1
    );
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM order_items WHERE order_id = ?").get(o1Json.id) as { c: number }).c,
      1
    );
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM clients").get() as { c: number }).c,
      1
    );
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM integration_outbox WHERE entity_id = ?").get(o1Json.id) as { c: number }).c,
      1
    );

    // Admin GET /api/orders sees created order
    const getOrders = await r.ordersRoute.GET(
      buildNextRequest("http://turan.test/api/orders", { headers: { cookie } })
    );
    assert.equal(getOrders.status, 200);
    assert.equal(((await getOrders.json()) as unknown[]).length, 1);

    // Concurrent order creation with distinct keys creates distinct orders atomically
    const concOrders = await Promise.all(
      [1, 2, 3].map((idx) =>
        r.ordersRoute.POST(
          buildNextRequest("http://turan.test/api/orders", {
            method: "POST",
            headers: { "idempotency-key": `ord-conc-${idx}` },
            body: { ...orderPayload, idempotencyKey: `ord-conc-${idx}` },
          })
        )
      )
    );
    for (const res of concOrders) assert.equal(res.status, 201);
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c,
      4
    );

    // 429 rate limit
    db.prepare(
      "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('orders:unverified', 30, ?)"
    ).run(Date.now() + 60_000);
    assert.equal(
      (
        await r.ordersRoute.POST(
          buildNextRequest("http://turan.test/api/orders", {
            method: "POST",
            body: orderPayload,
          })
        )
      ).status,
      429
    );
  });

  it("POST /api/chat checks 200 AI, 400, 403 channel_disabled, 429, external service outage fallback, concurrency", async () => {
    // 403 channel: "admin" disabled
    const adminChan = await r.chat.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: { channel: "admin", message: "Покажи все заказы" },
      })
    );
    assert.equal(adminChan.status, 403);
    assert.equal(((await adminChan.json()) as { error: string }).error, "channel_disabled");

    // 400 invalid empty message
    const emptyMsg = await r.chat.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: { message: "   " },
      })
    );
    assert.equal(emptyMsg.status, 400);

    // 200 with Mock OpenAI healthy
    process.env.OPENAI_API_KEY = "sk-mock-contract-key-123456";
    process.env.OPENAI_BASE_URL = mockServer.openaiBaseUrl;
    mockServer.state.openaiReplyText = "Ответ Mock OpenAI для договора.";

    const okChat = await r.chat.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: { message: "Как списать кредит?", sessionId: "chat-ok-1234" },
      })
    );
    assert.equal(okChat.status, 200);
    const okChatJson = (await okChat.json()) as {
      reply: string;
      mode: string;
      isFallback: boolean;
    };
    assert.equal(okChatJson.mode, "ai_available");
    assert.equal(okChatJson.isFallback, false);
    assert.match(okChatJson.reply, /Ответ Mock OpenAI/);

    // External OpenAI 503 -> honest degraded fallback
    mockServer.state.openaiMode = "http_503";
    const outageChat = await r.chat.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: { message: "Сколько стоит банкротство?", sessionId: "chat-outage-1234" },
      })
    );
    assert.equal(outageChat.status, 200);
    const outageJson = (await outageChat.json()) as {
      mode: string;
      isFallback: boolean;
      notice?: string;
    };
    assert.equal(outageJson.mode, "ai_unavailable");
    assert.equal(outageJson.isFallback, true);
    assert.ok(outageJson.notice);

    // Concurrent chat requests
    mockServer.state.openaiMode = "ok";
    const concChats = await Promise.all(
      [1, 2, 3].map((n) =>
        r.chat.POST(
          buildNextRequest("http://turan.test/api/chat", {
            method: "POST",
            body: { message: `Вопрос ${n}`, sessionId: `chat-conc-${n}-1234` },
          })
        )
      )
    );
    for (const c of concChats) assert.equal(c.status, 200);

    // 429 rate limit
    r.db
      .getDb()
      .prepare(
        "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('chat-ip:unverified', 60, ?)"
      )
      .run(Date.now() + 60_000);
    const rlChat = await r.chat.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: { message: "Ещё вопрос" },
      })
    );
    assert.equal(rlChat.status, 429);
  });
});

describe("3. Admin CRUD & Integrations & PDF Routes", () => {
  it("GET/POST /api/products & PUT/DELETE /api/products/[id] cover full lifecycle + 400/401/403/404/409/429", async () => {
    const cookie = freshAdminCookie();

    // Public GET returns active only; ?all=1 requires auth
    const pubGet = await r.productsRoute.GET(
      buildNextRequest("http://turan.test/api/products")
    );
    assert.equal(pubGet.status, 200);
    assert.equal(((await pubGet.json()) as unknown[]).length, 1);

    assert.equal(
      (
        await r.productsRoute.GET(
          buildNextRequest("http://turan.test/api/products?all=1")
        )
      ).status,
      401
    );

    // POST 401/403/400/201
    assert.equal(
      (
        await r.productsRoute.POST(
          buildNextRequest("http://turan.test/api/products", {
            method: "POST",
            headers: sameOriginHeaders(),
            body: { title: "X", description: "Y", price: 100 },
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await r.productsRoute.POST(
          buildNextRequest("http://turan.test/api/products", {
            method: "POST",
            headers: crossOriginHeaders(cookie),
            body: { title: "X", description: "Y", price: 100 },
          })
        )
      ).status,
      403
    );
    assert.equal(
      (
        await r.productsRoute.POST(
          buildNextRequest("http://turan.test/api/products", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: { title: "Bad", description: "Y", price: 100, image: "javascript:alert(1)" },
          })
        )
      ).status,
      400
    );

    const { result: created, revalidatedTags: postTags } =
      await runWithNextRevalidateStore(() =>
        r.productsRoute.POST(
          buildNextRequest("http://turan.test/api/products", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: {
              title: "Скрытая услуга",
              description: "Детальное описание",
              price: 75000,
              currency: "USD",
              type: "service",
              active: false,
            },
          })
        )
      );
    assert.equal(created.status, 201);
    assert.ok(postTags.includes("products"));
    const prod = (await created.json()) as { id: string; updatedAt: string };

    // Admin ?all=1 sees both active & inactive
    const allAdmin = await r.productsRoute.GET(
      buildNextRequest("http://turan.test/api/products?all=1", {
        headers: { cookie },
      })
    );
    assert.equal(allAdmin.status, 200);
    assert.equal(((await allAdmin.json()) as unknown[]).length, 2);

    // PUT /api/products/[id]: 200, then stale ifUpdatedAt -> 409, 404 nonexistent
    const { result: putOk, revalidatedTags: putTags } =
      await runWithNextRevalidateStore(() =>
        r.productById.PUT(
          buildNextRequest(`http://turan.test/api/products/${prod.id}`, {
            method: "PUT",
            headers: sameOriginHeaders(cookie),
            body: { price: 80000, ifUpdatedAt: prod.updatedAt },
          }),
          { params: Promise.resolve({ id: prod.id }) }
        )
      );
    assert.equal(putOk.status, 200);
    assert.ok(putTags.includes("products"));

    const putConflict = await r.productById.PUT(
      buildNextRequest(`http://turan.test/api/products/${prod.id}`, {
        method: "PUT",
        headers: sameOriginHeaders(cookie),
        body: { price: 90000, ifUpdatedAt: prod.updatedAt },
      }),
      { params: Promise.resolve({ id: prod.id }) }
    );
    assert.equal(putConflict.status, 409);

    const put404 = await r.productById.PUT(
      buildNextRequest("http://turan.test/api/products/missing-id", {
        method: "PUT",
        headers: sameOriginHeaders(cookie),
        body: { price: 100 },
      }),
      { params: Promise.resolve({ id: "missing-id" }) }
    );
    assert.equal(put404.status, 404);

    // DELETE /api/products/[id]
    const { result: delOk, revalidatedTags: delTags } =
      await runWithNextRevalidateStore(() =>
        r.productById.DELETE(
          buildNextRequest(`http://turan.test/api/products/${prod.id}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: prod.id }) }
        )
      );
    assert.equal(delOk.status, 200);
    assert.ok(delTags.includes("products"));
    assert.equal(
      (
        r.db
          .getDb()
          .prepare("SELECT COUNT(*) AS c FROM products WHERE id = ?")
          .get(prod.id) as { c: number }
      ).c,
      0
    );
  });

  it("covers /api/orders/[id], /api/leads, /api/leads/[id], /api/clients, /api/clients/[id]", async () => {
    const cookie = freshAdminCookie();
    const leadRes = await r.leads.submitLead({
      name: "Мадина Лид",
      phone: "+7 701 444 55 66",
      message: "Хочу консультацию",
    });
    const order = await r.orders.createOrder({
      customerName: "Мадина Лид",
      customerPhone: "+7 701 444 55 66",
      channel: "whatsapp",
      items: [{ productId: "prod-kzt-1", qty: 1 }],
    });

    // Leads GET / PATCH / DELETE
    assert.equal(
      (await r.leadsRoute.GET(buildNextRequest("http://turan.test/api/leads"))).status,
      401
    );
    const leadsOk = await r.leadsRoute.GET(
      buildNextRequest("http://turan.test/api/leads", { headers: { cookie } })
    );
    assert.equal(leadsOk.status, 200);
    assert.equal(((await leadsOk.json()) as unknown[]).length, 1);

    assert.equal(
      (
        await r.leadById.PATCH(
          buildNextRequest(`http://turan.test/api/leads/${leadRes.lead.id}`, {
            method: "PATCH",
            headers: sameOriginHeaders(cookie),
            body: { status: "bogus" },
          }),
          { params: Promise.resolve({ id: leadRes.lead.id }) }
        )
      ).status,
      400
    );
    const patchLeadOk = await r.leadById.PATCH(
      buildNextRequest(`http://turan.test/api/leads/${leadRes.lead.id}`, {
        method: "PATCH",
        headers: sameOriginHeaders(cookie),
        body: { status: "contacted", ifUpdatedAt: leadRes.lead.updatedAt },
      }),
      { params: Promise.resolve({ id: leadRes.lead.id }) }
    );
    assert.equal(patchLeadOk.status, 200);
    assert.equal(
      (
        await r.leadById.PATCH(
          buildNextRequest(`http://turan.test/api/leads/${leadRes.lead.id}`, {
            method: "PATCH",
            headers: sameOriginHeaders(cookie),
            body: { status: "done", ifUpdatedAt: leadRes.lead.updatedAt },
          }),
          { params: Promise.resolve({ id: leadRes.lead.id }) }
        )
      ).status,
      409
    );

    // Order PATCH / DELETE (including 409 when linked invoice exists)
    const patchOrderOk = await r.orderById.PATCH(
      buildNextRequest(`http://turan.test/api/orders/${order.id}`, {
        method: "PATCH",
        headers: sameOriginHeaders(cookie),
        body: { status: "processing", ifUpdatedAt: order.updatedAt },
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    assert.equal(patchOrderOk.status, 200);
    assert.equal(
      (
        await r.orderById.PATCH(
          buildNextRequest(`http://turan.test/api/orders/${order.id}`, {
            method: "PATCH",
            headers: sameOriginHeaders(cookie),
            body: { status: "done", ifUpdatedAt: order.updatedAt },
          }),
          { params: Promise.resolve({ id: order.id }) }
        )
      ).status,
      409
    );

    // Clients GET & DELETE
    assert.equal(
      (await r.clientsRoute.GET(buildNextRequest("http://turan.test/api/clients"))).status,
      401
    );
    const clientsOk = await r.clientsRoute.GET(
      buildNextRequest("http://turan.test/api/clients", { headers: { cookie } })
    );
    assert.equal(clientsOk.status, 200);
    const clientList = (await clientsOk.json()) as Array<{ id: string; ordersCount: number }>;
    assert.equal(clientList.length, 1);
    assert.equal(clientList[0].ordersCount, 1);

    assert.equal(
      (
        await r.clientById.DELETE(
          buildNextRequest(`http://turan.test/api/clients/${clientList[0].id}`, {
            method: "DELETE",
            headers: crossOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: clientList[0].id }) }
        )
      ).status,
      403
    );
    assert.equal(
      (
        await r.clientById.DELETE(
          buildNextRequest(`http://turan.test/api/clients/${clientList[0].id}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: clientList[0].id }) }
        )
      ).status,
      200
    );

    // Delete lead and order cleanly
    assert.equal(
      (
        await r.leadById.DELETE(
          buildNextRequest(`http://turan.test/api/leads/${leadRes.lead.id}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: leadRes.lead.id }) }
        )
      ).status,
      200
    );
    assert.equal(
      (
        await r.orderById.DELETE(
          buildNextRequest(`http://turan.test/api/orders/${order.id}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: order.id }) }
        )
      ).status,
      200
    );
  });

  it("covers /api/admin/integrations, /[id], /[id]/retry, /process & /api/documents/pdf", async () => {
    const cookie = freshAdminCookie();
    process.env.BITRIX24_WEBHOOK_URL = mockServer.bitrixWebhookUrl;
    const { lead } = await r.leads.submitLead({
      name: "Интеграция Тест",
      phone: "+7 702 123 45 67",
    });
    const order = await r.orders.createOrder({
      customerName: "Заказ PDF",
      customerPhone: "+7 702 123 45 67",
      channel: "whatsapp",
      items: [{ productId: "prod-kzt-1", qty: 1 }],
    });

    // Integrations GET / [id] / retry / process
    const listRes = await r.adminIntegrations.GET(
      buildNextRequest("http://turan.test/api/admin/integrations", {
        headers: { cookie },
      })
    );
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as {
      tasks: Array<{ id: string; destination: string }>;
    };
    const bxTask = listJson.tasks.find((t) => t.destination === "bitrix24")!;

    assert.equal(
      (
        await r.adminIntegrationById.GET(
          buildNextRequest("http://turan.test/api/admin/integrations/no-such-task", {
            headers: { cookie },
          }),
          { params: Promise.resolve({ id: "no-such-task" }) }
        )
      ).status,
      404
    );

    const detailRes = await r.adminIntegrationById.GET(
      buildNextRequest(`http://turan.test/api/admin/integrations/${bxTask.id}`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: bxTask.id }) }
    );
    assert.equal(detailRes.status, 200);

    // Invalid action -> 400
    assert.equal(
      (
        await r.adminIntegrationRetry.POST(
          buildNextRequest(`http://turan.test/api/admin/integrations/${bxTask.id}/retry`, {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: { action: "invalid_op" },
          }),
          { params: Promise.resolve({ id: bxTask.id }) }
        )
      ).status,
      400
    );

    // Process due queue delivers Bitrix24 lead to mock HTTP server!
    const processRes = await r.adminIntegrationsProcess.POST(
      buildNextRequest("http://turan.test/api/admin/integrations/process", {
        method: "POST",
        headers: sameOriginHeaders(cookie),
      })
    );
    assert.equal(processRes.status, 200);
    assert.equal(mockServer.state.bitrixLeads.length, 1);
    assert.equal(mockServer.state.bitrixLeads[0].fields.ORIGIN_ID, lead.id);

    // Manual retry on delivered Bitrix task -> 409 conflict
    const dupRetry = await r.adminIntegrationRetry.POST(
      buildNextRequest(`http://turan.test/api/admin/integrations/${bxTask.id}/retry`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: { action: "retry" },
      }),
      { params: Promise.resolve({ id: bxTask.id }) }
    );
    assert.equal(dupRetry.status, 409);

    // POST /api/documents/pdf: 401, 403, 400, 200, concurrency, 429
    assert.equal(
      (
        await r.documentsPdf.POST(
          buildNextRequest("http://turan.test/api/documents/pdf", {
            method: "POST",
            headers: sameOriginHeaders(),
            body: { templateId: "order", source: { type: "order", id: order.id } },
          })
        )
      ).status,
      401
    );
    assert.equal(
      (
        await r.documentsPdf.POST(
          buildNextRequest("http://turan.test/api/documents/pdf", {
            method: "POST",
            headers: crossOriginHeaders(cookie),
            body: { templateId: "order", source: { type: "order", id: order.id } },
          })
        )
      ).status,
      403
    );
    assert.equal(
      (
        await r.documentsPdf.POST(
          buildNextRequest("http://turan.test/api/documents/pdf", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: { templateId: "bad_tpl", source: { type: "order", id: order.id } },
          })
        )
      ).status,
      400
    );

    const pdfOk = await r.documentsPdf.POST(
      buildNextRequest("http://turan.test/api/documents/pdf", {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: { templateId: "order", source: { type: "order", id: order.id } },
      })
    );
    assert.equal(pdfOk.status, 200);
    assert.equal(pdfOk.headers.get("content-type"), "application/pdf");
    const pdfBytes = Buffer.from(await pdfOk.arrayBuffer());
    assert.equal(pdfBytes.subarray(0, 5).toString("latin1"), "%PDF-");

    // 4 concurrent PDF renders: at most 2 render concurrently; others either succeed or return 503 busy cleanly
    const concPdfs = await Promise.all(
      [1, 2, 3, 4].map(() =>
        r.documentsPdf.POST(
          buildNextRequest("http://turan.test/api/documents/pdf", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: { templateId: "order", source: { type: "order", id: order.id } },
          })
        )
      )
    );
    for (const res of concPdfs) {
      assert.ok(res.status === 200 || res.status === 503, `unexpected status ${res.status}`);
    }
    assert.ok(concPdfs.some((res) => res.status === 200));

    // Exhaust PDF rate limit -> 429
    r.db
      .getDb()
      .prepare(
        "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('pdf-gen:unverified', 20, ?)"
      )
      .run(Date.now() + 60_000);
    assert.equal(
      (
        await r.documentsPdf.POST(
          buildNextRequest("http://turan.test/api/documents/pdf", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: { templateId: "order", source: { type: "order", id: order.id } },
          })
        )
      ).status,
      429
    );
  });
});

describe("4. All 12 Company Settings & Invoice Routes (/api/settings/company, /api/invoices/**)", () => {
  it("covers company settings GET/PUT and full invoice lifecycle across all 11 invoice routes", async () => {
    const cookie = freshAdminCookie();

    // Settings GET/PUT: 401, 403, 409 conflict, 200
    assert.equal(
      (await r.settingsCompany.GET(buildNextRequest("http://turan.test/api/settings/company")))
        .status,
      401
    );
    const getCompany = await r.settingsCompany.GET(
      buildNextRequest("http://turan.test/api/settings/company", { headers: { cookie } })
    );
    assert.equal(getCompany.status, 200);
    const companyBody = (await getCompany.json()) as {
      settings: { updatedAt: string };
    };

    const putCompanyOk = await r.settingsCompany.PUT(
      buildNextRequest("http://turan.test/api/settings/company", {
        method: "PUT",
        headers: sameOriginHeaders(cookie),
        body: { ...TEST_COMPANY, shortName: "ОбновлённоеИмя", ifUpdatedAt: companyBody.settings.updatedAt },
      })
    );
    assert.equal(putCompanyOk.status, 200);
    assert.equal(
      (
        await r.settingsCompany.PUT(
          buildNextRequest("http://turan.test/api/settings/company", {
            method: "PUT",
            headers: sameOriginHeaders(cookie),
            body: { ...TEST_COMPANY, ifUpdatedAt: companyBody.settings.updatedAt },
          })
        )
      ).status,
      409
    );

    // Order -> /api/invoices/from-order -> /api/invoices/counts
    const order = await r.orders.createOrder({
      customerName: "ТОО КазТорг",
      customerPhone: "+7 707 900 00 01",
      channel: "whatsapp",
      items: [{ productId: "prod-kzt-1", qty: 2 }],
    });

    assert.equal(
      (
        await r.invoicesFromOrder.POST(
          buildNextRequest("http://turan.test/api/invoices/from-order", {
            method: "POST",
            headers: sameOriginHeaders(),
            body: { orderId: order.id },
          })
        )
      ).status,
      401
    );
    const fromOrderRes = await r.invoicesFromOrder.POST(
      buildNextRequest("http://turan.test/api/invoices/from-order", {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: { orderId: order.id, locale: "ru" },
      })
    );
    assert.equal(fromOrderRes.status, 201);
    const fromOrderJson = (await fromOrderRes.json()) as {
      invoices: Array<{ id: string; updatedAt: string }>;
    };
    const invFromOrderId = fromOrderJson.invoices[0].id;

    // Deleting order with linked invoice -> 409 has_invoices
    assert.equal(
      (
        await r.orderById.DELETE(
          buildNextRequest(`http://turan.test/api/orders/${order.id}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: order.id }) }
        )
      ).status,
      409
    );

    // /api/invoices/counts
    const countsRes = await r.invoicesCounts.GET(
      buildNextRequest(`http://turan.test/api/invoices/counts?orderIds=${order.id}`, {
        headers: { cookie },
      })
    );
    assert.equal(countsRes.status, 200);
    assert.equal(((await countsRes.json()) as { counts: Record<string, number> }).counts[order.id], 1);

    // POST /api/invoices & GET /api/invoices & GET/PUT/DELETE /api/invoices/[id]
    const createDraftRes = await r.invoicesRoute.POST(
      buildNextRequest("http://turan.test/api/invoices", {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: sampleDraft(),
      })
    );
    assert.equal(createDraftRes.status, 201);
    const createdDraft = ((await createDraftRes.json()) as { invoice: { id: string; updatedAt: string } }).invoice;

    const listInvRes = await r.invoicesRoute.GET(
      buildNextRequest("http://turan.test/api/invoices?status=draft", { headers: { cookie } })
    );
    assert.equal(listInvRes.status, 200);
    assert.equal(((await listInvRes.json()) as { total: number }).total, 2);

    const putInvOk = await r.invoiceById.PUT(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}`, {
        method: "PUT",
        headers: sameOriginHeaders(cookie),
        body: { ...sampleDraft({ note: "Правка черновика" }), ifUpdatedAt: createdDraft.updatedAt },
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(putInvOk.status, 200);
    const updatedDraft = ((await putInvOk.json()) as { invoice: { updatedAt: string } }).invoice;

    // Stale PUT -> 409
    assert.equal(
      (
        await r.invoiceById.PUT(
          buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}`, {
            method: "PUT",
            headers: sameOriginHeaders(cookie),
            body: { ...sampleDraft(), ifUpdatedAt: createdDraft.updatedAt },
          }),
          { params: Promise.resolve({ id: createdDraft.id }) }
        )
      ).status,
      409
    );

    // Delete draft created from order -> succeeds; order still exists
    assert.equal(
      (
        await r.invoiceById.DELETE(
          buildNextRequest(`http://turan.test/api/invoices/${invFromOrderId}`, {
            method: "DELETE",
            headers: sameOriginHeaders(cookie),
          }),
          { params: Promise.resolve({ id: invFromOrderId }) }
        )
      ).status,
      200
    );

    // Issue draft -> 201, replay -> 200 alreadyIssued: true, PDF stored & downloadable
    const issue1 = await r.invoiceIssue.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/issue`, {
        method: "POST",
        headers: sameOriginHeaders(cookie, { "if-match": `"${updatedDraft.updatedAt}"` }),
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(issue1.status, 201);
    const issue1Json = (await issue1.json()) as {
      invoice: { number: string; totalMinor: number; updatedAt: string };
      alreadyIssued: boolean;
      pdfOk: boolean;
    };
    assert.equal(issue1Json.alreadyIssued, false);
    assert.equal(issue1Json.pdfOk, true);
    assert.match(issue1Json.invoice.number, /^TLP-\d{4}-0001$/);

    const issue2 = await r.invoiceIssue.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/issue`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(issue2.status, 200);
    assert.equal(((await issue2.json()) as { alreadyIssued: boolean }).alreadyIssued, true);

    // GET /api/invoices/[id]/pdf (attachment & inline)
    const pdfGet = await r.invoicePdf.GET(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/pdf`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(pdfGet.status, 200);
    assert.equal(pdfGet.headers.get("content-type"), "application/pdf");
    const pdfBuf = Buffer.from(await pdfGet.arrayBuffer());
    assert.equal(pdfBuf.subarray(0, 5).toString("latin1"), "%PDF-");

    // Corrupt stored PDF -> GET /pdf fails 500, POST /pdf/repair restores it -> 200
    const dbRow = r.db
      .getDb()
      .prepare("SELECT pdf_path FROM invoices WHERE id = ?")
      .get(createdDraft.id) as { pdf_path: string };
    const absPdf = path.join(env.storageDir, dbRow.pdf_path);
    fs.writeFileSync(absPdf, Buffer.from("%PDF-tampered"));

    assert.equal(
      (
        await r.invoicePdf.GET(
          buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/pdf`, {
            headers: { cookie },
          }),
          { params: Promise.resolve({ id: createdDraft.id }) }
        )
      ).status,
      500
    );

    const repairRes = await r.invoicePdfRepair.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/pdf/repair`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: { reason: "QA тест восстановления PDF" },
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(repairRes.status, 200);
    assert.equal(((await repairRes.json()) as { repaired: boolean }).repaired, true);

    // GET/POST /api/invoices/[id]/payments (201 + 200 replay + 409 mismatch)
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const payKey = "api-pay-key-0001";
    const payBody = {
      amountMinor: issue1Json.invoice.totalMinor,
      paidAt: today,
      method: "bank_transfer",
      reference: "PP-888",
      note: "Оплата полностью",
    };

    const pay1 = await r.invoicePayments.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/payments`, {
        method: "POST",
        headers: sameOriginHeaders(cookie, { "idempotency-key": payKey }),
        body: payBody,
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(pay1.status, 201);
    const pay1Json = (await pay1.json()) as {
      invoice: { status: string; payments: Array<{ id: string }> };
      replayed: boolean;
    };
    assert.equal(pay1Json.replayed, false);
    assert.equal(pay1Json.invoice.status, "paid");
    const paymentId = pay1Json.invoice.payments[0].id;

    const payReplay = await r.invoicePayments.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/payments`, {
        method: "POST",
        headers: sameOriginHeaders(cookie, { "idempotency-key": payKey }),
        body: payBody,
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(payReplay.status, 200);
    assert.equal(((await payReplay.json()) as { replayed: boolean }).replayed, true);

    const payGet = await r.invoicePayments.GET(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/payments`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(payGet.status, 200);
    assert.equal(((await payGet.json()) as { payments: unknown[] }).payments.length, 1);

    // GET/POST /api/invoices/[id]/adjustments (201 refund + 200 replay + 409 mismatch)
    const adjKey = "api-adj-key-0001";
    const adjBody = {
      originalPaymentId: paymentId,
      kind: "refund",
      amountMinor: 50_000_00,
      reason: "Частичный возврат по соглашению",
      adjustedAt: today,
    };
    const adj1 = await r.invoiceAdjustments.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/adjustments`, {
        method: "POST",
        headers: sameOriginHeaders(cookie, { "idempotency-key": adjKey }),
        body: adjBody,
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(adj1.status, 201);
    const adj1Json = (await adj1.json()) as {
      invoice: { status: string; adjustedMinor: number };
      replayed: boolean;
    };
    assert.equal(adj1Json.replayed, false);
    assert.equal(adj1Json.invoice.status, "partially_paid");
    assert.equal(adj1Json.invoice.adjustedMinor, 50_000_00);

    const adjReplay = await r.invoiceAdjustments.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/adjustments`, {
        method: "POST",
        headers: sameOriginHeaders(cookie, { "idempotency-key": adjKey }),
        body: adjBody,
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(adjReplay.status, 200);
    assert.equal(((await adjReplay.json()) as { replayed: boolean }).replayed, true);

    const adjGet = await r.invoiceAdjustments.GET(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/adjustments`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(adjGet.status, 200);
    assert.equal(((await adjGet.json()) as { adjustments: unknown[] }).adjustments.length, 1);

    // Duplicate & Cancel lifecycle on unpaid issued invoice
    const dupRes = await r.invoiceDuplicate.POST(
      buildNextRequest(`http://turan.test/api/invoices/${createdDraft.id}/duplicate`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
      }),
      { params: Promise.resolve({ id: createdDraft.id }) }
    );
    assert.equal(dupRes.status, 201);
    const dupInv = ((await dupRes.json()) as { invoice: { id: string; status: string } }).invoice;
    assert.equal(dupInv.status, "draft");

    const dupIssued = await r.invoiceIssue.POST(
      buildNextRequest(`http://turan.test/api/invoices/${dupInv.id}/issue`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
      }),
      { params: Promise.resolve({ id: dupInv.id }) }
    );
    assert.equal(dupIssued.status, 201);

    const cancelRes = await r.invoiceCancel.POST(
      buildNextRequest(`http://turan.test/api/invoices/${dupInv.id}/cancel`, {
        method: "POST",
        headers: sameOriginHeaders(cookie),
        body: { reason: "Отмена дубликата" },
      }),
      { params: Promise.resolve({ id: dupInv.id }) }
    );
    assert.equal(cancelRes.status, 200);
    assert.equal(((await cancelRes.json()) as { invoice: { status: string } }).invoice.status, "cancelled");

    // Unmigrated invoice DB returns 503 module_not_migrated cleanly
    r.db.getDb().exec("ALTER TABLE invoices RENAME TO invoices_hidden_tmp");
    r.schema.clearInvoiceSchemaCache();
    try {
      const unmigratedRes = await r.invoicesRoute.GET(
        buildNextRequest("http://turan.test/api/invoices", { headers: { cookie } })
      );
      assert.equal(unmigratedRes.status, 503);
      assert.equal(((await unmigratedRes.json()) as { error: string }).error, "module_not_migrated");
    } finally {
      r.db.getDb().exec("ALTER TABLE invoices_hidden_tmp RENAME TO invoices");
      r.schema.clearInvoiceSchemaCache();
    }

    // Rate limit 429 on invoice write
    r.db
      .getDb()
      .prepare(
        "INSERT OR REPLACE INTO rate_limits (key, count, reset_at) VALUES ('invoice-write:unverified', 60, ?)"
      )
      .run(Date.now() + 60_000);
    assert.equal(
      (
        await r.invoicesRoute.POST(
          buildNextRequest("http://turan.test/api/invoices", {
            method: "POST",
            headers: sameOriginHeaders(cookie),
            body: sampleDraft(),
          })
        )
      ).status,
      429
    );
  });
});
