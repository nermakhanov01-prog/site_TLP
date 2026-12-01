import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { createTestEnv, type TestEnv } from "../invoices/helpers";

type LoadedModules = {
  db: typeof import("@/lib/db");
  leads: typeof import("@/lib/leads");
  orders: typeof import("@/lib/orders");
  products: typeof import("@/lib/products");
  bitrix: typeof import("@/lib/bitrix");
  telegram: typeof import("@/lib/telegram");
  outbox: typeof import("@/lib/integrations/outbox");
  worker: typeof import("@/lib/integrations/worker");
  sanitize: typeof import("@/lib/integrations/sanitize");
  adminAuth: typeof import("@/lib/admin-auth");
  leadRoute: typeof import("@/app/api/lead/route");
  ordersRoute: typeof import("@/app/api/orders/route");
  adminListRoute: typeof import("@/app/api/admin/integrations/route");
  adminDetailRoute: typeof import("@/app/api/admin/integrations/[id]/route");
  adminRetryRoute: typeof import("@/app/api/admin/integrations/[id]/retry/route");
  adminProcessRoute: typeof import("@/app/api/admin/integrations/process/route");
};

let env: TestEnv;
let m: LoadedModules;

function makeNextRequest(
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  }
): NextRequest {
  return new NextRequest(url, init);
}

function ensureAuthSessionsSchema(conn: import("better-sqlite3").Database) {
  conn.exec(authSessionsSchemaSql);
  conn
    .prepare(
      "INSERT OR IGNORE INTO schema_migrations (id, applied_at, details_json) VALUES ('auth_sessions_v1', ?, '{}')"
    )
    .run(new Date().toISOString());
}

let authSessionsSchemaSql = "";

before(async () => {
  env = createTestEnv();
  process.env.ADMIN_PASSWORD = "test-stage2-admin-password";
  process.env.ADMIN_SESSION_SECRET =
    "test-stage2-session-secret-0123456789abcdef";

  const { AUTH_SESSIONS_SCHEMA_SQL } = await import(
    "../../scripts/lib/security-schema.mjs"
  );
  authSessionsSchemaSql = AUTH_SESSIONS_SCHEMA_SQL;

  m = {
    db: await import("@/lib/db"),
    leads: await import("@/lib/leads"),
    orders: await import("@/lib/orders"),
    products: await import("@/lib/products"),
    bitrix: await import("@/lib/bitrix"),
    telegram: await import("@/lib/telegram"),
    outbox: await import("@/lib/integrations/outbox"),
    worker: await import("@/lib/integrations/worker"),
    sanitize: await import("@/lib/integrations/sanitize"),
    adminAuth: await import("@/lib/admin-auth"),
    leadRoute: await import("@/app/api/lead/route"),
    ordersRoute: await import("@/app/api/orders/route"),
    adminListRoute: await import("@/app/api/admin/integrations/route"),
    adminDetailRoute: await import("@/app/api/admin/integrations/[id]/route"),
    adminRetryRoute: await import(
      "@/app/api/admin/integrations/[id]/retry/route"
    ),
    adminProcessRoute: await import(
      "@/app/api/admin/integrations/process/route"
    ),
  };

  ensureAuthSessionsSchema(m.db.getDb());
});

after(() => {
  m.db.closeDb();
  env.cleanup();
});

beforeEach(() => {
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;

  const conn = m.db.getDb();
  ensureAuthSessionsSchema(conn);
  conn.exec(`
    DELETE FROM integration_outbox_attempts;
    DELETE FROM integration_outbox;
    DELETE FROM order_items;
    DELETE FROM orders;
    DELETE FROM leads;
    DELETE FROM clients;
    DELETE FROM products;
    DELETE FROM rate_limits;
    DELETE FROM admin_sessions;
  `);

  const now = new Date().toISOString();
  conn
    .prepare(
      `INSERT INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at)
       VALUES ('svc-1', 'Банкротство под ключ', 'Полное сопровождение', 250000, '₸', 'service', '[]', 1, ?, ?)`
    )
    .run(now, now);
});

describe("1. Transactional Outbox schema, atomicity & PII minimization", () => {
  it("exposes all 16 required columns on integration_outbox and stores zero PII in outbox rows", async () => {
    const cols = m.db
      .getDb()
      .prepare("PRAGMA table_info(integration_outbox)")
      .all() as Array<{ name: string }>;
    const colNames = cols.map((c) => c.name);

    const required = [
      "id",
      "event_type",
      "destination",
      "entity_id",
      "status",
      "idempotency_key",
      "attempt_count",
      "next_attempt_at",
      "last_attempt_at",
      "last_error_code",
      "last_error_message",
      "external_id",
      "locked_until",
      "created_at",
      "updated_at",
      "delivered_at",
    ];
    for (const col of required) {
      assert.ok(colNames.includes(col), `missing column ${col}`);
    }

    const secretName = "Нурлан Секретный-Клиент";
    const secretPhone = "+7 707 555 44 33";
    const secretMsg = "Конфиденциальный договор №991122";

    const res = await m.leads.submitLead({
      name: secretName,
      phone: secretPhone,
      message: secretMsg,
      locale: "ru",
      source: "contacts",
    });

    assert.equal(res.lead.delivery, "pending");

    const rawOutboxRows = m.db
      .getDb()
      .prepare("SELECT * FROM integration_outbox WHERE entity_id = ?")
      .all(res.lead.id);
    assert.equal(rawOutboxRows.length, 2);

    const serialized = JSON.stringify(rawOutboxRows);
    assert.ok(!serialized.includes(secretName), "PII name leaked into outbox");
    assert.ok(!serialized.includes("555"), "PII phone leaked into outbox");
    assert.ok(!serialized.includes(secretMsg), "PII message leaked into outbox");
  });

  it("rolls back both lead and outbox tasks if the surrounding SQLite transaction aborts", () => {
    const conn = m.db.getDb();

    assert.throws(() => {
      m.db.withImmediateTransaction((txDb) => {
        const now = new Date().toISOString();
        txDb
          .prepare(
            `INSERT INTO leads (
              id, name, phone, phone_key, locale, source, status, delivery, created_at, updated_at
            ) VALUES ('l-rollback-1', 'Тест', '+77010000001', '77010000001', 'ru', 'test', 'new', 'pending', ?, ?)`
          )
          .run(now, now);

        m.outbox.enqueueOutboxTaskInTx(txDb, {
          eventType: "lead.created",
          destination: "bitrix24",
          entityId: "l-rollback-1",
          nowIso: now,
        });

        throw new Error("simulated_mid_tx_crash");
      });
    }, /simulated_mid_tx_crash/);

    const leadRow = conn
      .prepare("SELECT id FROM leads WHERE id = 'l-rollback-1'")
      .get();
    const outboxRow = conn
      .prepare("SELECT id FROM integration_outbox WHERE entity_id = 'l-rollback-1'")
      .get();
    assert.equal(leadRow, undefined);
    assert.equal(outboxRow, undefined);
  });

  it("POST /api/lead accepts lead locally with status='accepted' and deliveryStatus='pending' without claiming CRM delivery", async () => {
    const req = makeNextRequest("http://turan.test/api/lead", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Алия Клиент",
        phone: "+7 701 234 56 78",
        message: "Консультация по реструктуризации",
        locale: "ru",
        source: "contacts",
      }),
    });

    const res = await m.leadRoute.POST(req);
    assert.equal(res.status, 200);
    const json = (await res.json()) as Record<string, unknown>;
    assert.equal(json.ok, true);
    assert.equal(json.status, "accepted");
    assert.equal(json.deliveryStatus, "pending");
    assert.equal(json.mode, undefined);
  });
});

describe("2. Bitrix24 outage, retry scheduling, recovery & external_id persistence", () => {
  it("keeps lead queued during Bitrix24 outage and delivers automatically once service recovers", async () => {
    let bitrixHealthy = false;
    let sendCalls = 0;
    let reconcileCalls = 0;

    const { lead } = await m.leads.submitLead({
      name: "Серик Должник",
      phone: "+7 702 111 22 33",
      message: "Просрочка 90 дней",
    });

    let clockMs = Date.now() + 1_000;

    const worker = new m.worker.OutboxWorker({
      nowFn: () => clockMs,
      randomFn: () => 0.5, // deterministic factor 1.0x
      baseDelayMs: 5_000,
      maxAttempts: 4,
      adapters: {
        bitrix24: {
          async sendLead(payload) {
            sendCalls += 1;
            if (!bitrixHealthy) {
              return {
                kind: "retryable",
                errorCode: "bitrix_http_503",
                errorMessage: "Bitrix24 temporarily unavailable",
                httpStatus: 503,
              };
            }
            return {
              kind: "delivered",
              externalId: `bx-${payload.leadId.slice(0, 8)}`,
              httpStatus: 200,
            };
          },
          async reconcileLead() {
            reconcileCalls += 1;
            return { kind: "not_found", httpStatus: 200 };
          },
        },
        telegram: {
          async sendNotification() {
            return { kind: "delivered", externalId: "tg-101", httpStatus: 200 };
          },
        },
      },
    });

    // Round 1: Bitrix24 is down (503), Telegram succeeds
    await worker.drainDue();

    const tasksAfterOutage = m.outbox.listOutboxTasks({ entityId: lead.id });
    const bitrixTask1 = tasksAfterOutage.find((t) => t.destination === "bitrix24")!;
    const tgTask1 = tasksAfterOutage.find((t) => t.destination === "telegram")!;

    assert.equal(bitrixTask1.status, "retry_scheduled");
    assert.equal(bitrixTask1.attemptCount, 1);
    assert.equal(
      bitrixTask1.nextAttemptAt,
      new Date(clockMs + 5_000).toISOString()
    );
    assert.equal(tgTask1.status, "delivered");
    assert.equal(tgTask1.externalId, "tg-101");

    const leadDuringOutage = await m.leads.getLeadById(lead.id);
    assert.equal(leadDuringOutage?.delivery, "retry_scheduled");

    // Before backoff window expires, worker does NOT re-send
    clockMs += 2_000;
    await worker.drainDue();
    assert.equal(sendCalls, 1);

    // Service recovers and backoff window elapses -> reconcile confirms not_found -> send succeeds!
    bitrixHealthy = true;
    clockMs += 4_000;
    await worker.drainDue();

    assert.equal(reconcileCalls, 1);
    assert.equal(sendCalls, 2);

    const detail = m.outbox.getOutboxTaskDetail(bitrixTask1.id)!;
    assert.equal(detail.task.status, "delivered");
    assert.equal(detail.task.externalId, `bx-${lead.id.slice(0, 8)}`);
    assert.ok(detail.task.deliveredAt);
    assert.equal(detail.attempts.length, 2);

    const leadAfterRecovery = await m.leads.getLeadById(lead.id);
    assert.equal(leadAfterRecovery?.delivery, "delivered");
    assert.equal(leadAfterRecovery?.externalId, `bx-${lead.id.slice(0, 8)}`);
  });
});

describe("3. Persistence across restarts & stuck processing lock recovery", () => {
  it("preserves pending tasks across DB close/reopen and recovers stuck processing tasks safely", async () => {
    let clockMs = Date.parse("2026-11-30T13:00:00.000Z");

    const { lead } = await m.leads.submitLead({
      name: "Данияр Перезапуск",
      phone: "+7 705 999 88 77",
    });

    // Simulate process restart: close SQLite completely and reopen
    m.db.closeDb();
    const reopenedDb = m.db.getDb();

    // Simulate a previous worker crashing mid-flight on the Bitrix24 task
    const expiredLockIso = new Date(clockMs - 10_000).toISOString();
    reopenedDb
      .prepare(
        `UPDATE integration_outbox
         SET status = 'processing', locked_until = ?
         WHERE entity_id = ? AND destination = 'bitrix24'`
      )
      .run(expiredLockIso, lead.id);

    // Summary must report 1 stuck task BEFORE recovery runs
    const preSummary = m.outbox.getOutboxSummary(clockMs);
    assert.equal(preSummary.stuck, 1);

    // Suppose the crashed worker HAD actually created the lead in Bitrix24 (#9001) right before dying!
    let sendCalledAfterCrash = false;
    const workerAfterRestart = new m.worker.OutboxWorker({
      nowFn: () => clockMs,
      adapters: {
        bitrix24: {
          async sendLead() {
            sendCalledAfterCrash = true;
            return { kind: "delivered", externalId: "9999" };
          },
          async reconcileLead(leadId) {
            assert.equal(leadId, lead.id);
            return { kind: "found", externalId: "9001", httpStatus: 200 };
          },
        },
        telegram: {
          async sendNotification() {
            return { kind: "delivered", externalId: "tg-202" };
          },
        },
      },
    });

    const drainRes = await workerAfterRestart.drainDue();
    assert.equal(drainRes.recovered, 1);
    assert.equal(
      sendCalledAfterCrash,
      false,
      "must NOT call crm.lead.add when reconciliation found existing lead #9001"
    );

    const tasks = m.outbox.listOutboxTasks({ entityId: lead.id });
    const bxTask = tasks.find((t) => t.destination === "bitrix24")!;
    assert.equal(bxTask.status, "delivered");
    assert.equal(bxTask.externalId, "9001");

    const detail = m.outbox.getOutboxTaskDetail(bxTask.id)!;
    assert.ok(detail.attempts.some((a) => a.triggerSource === "recovery"));
    assert.ok(
      detail.attempts.some((a) => a.outcome === "reconciled_delivered")
    );
  });
});

describe("4. Missing webhook (configuration_required) & real Bitrix24 / Telegram HTTP adapter contracts", () => {
  it("never returns fake success when webhook/tokens are missing and surfaces configuration_required to admin", async () => {
    delete process.env.BITRIX24_WEBHOOK_URL;
    delete process.env.TELEGRAM_BOT_TOKEN;
    delete process.env.TELEGRAM_CHAT_ID;

    const { lead } = await m.leads.submitLead({
      name: "Гульнара БезВебхука",
      phone: "+7 707 222 33 44",
    });

    const worker = new m.worker.OutboxWorker();
    await worker.drainDue();

    const summary = m.outbox.getOutboxSummary();
    assert.equal(summary.delivered, 0);
    assert.equal(summary.configurationRequired, 2);

    const savedLead = await m.leads.getLeadById(lead.id);
    assert.equal(savedLead?.delivery, "configuration_required");

    const cfg = m.sanitize.inspectIntegrationsConfig();
    assert.equal(cfg.bitrix24.configured, false);
    assert.equal(cfg.telegram.configured, false);
  });

  it("handles Bitrix24 HTTP responses, ORIGIN_ID reconciliation, delivery_unknown, and secret scrubbing", async () => {
    const originalFetch = globalThis.fetch;
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    let mode: "timeout_no_list_scope" | "timeout_then_found" | "malformed_200" =
      "timeout_no_list_scope";

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });

      if (url.endsWith("/crm.lead.add.json")) {
        if (mode === "malformed_200") {
          return new Response("<html>gateway glitch</html>", { status: 200 });
        }
        throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
      }

      if (url.endsWith("/crm.lead.list.json")) {
        if (mode === "timeout_no_list_scope") {
          return new Response(
            JSON.stringify({
              error: "insufficient_scope",
              error_description:
                "Webhook https://portal.bitrix24.kz/rest/7/SUPER_SECRET_KEY/ denied",
            }),
            { status: 403, headers: { "content-type": "application/json" } }
          );
        }
        if (mode === "timeout_then_found") {
          return new Response(
            JSON.stringify({
              result: [
                {
                  ID: "4455",
                  ORIGINATOR_ID: "turan_law_site",
                  ORIGIN_ID: (body.filter as Record<string, string>)["=ORIGIN_ID"],
                },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }
        return new Response(JSON.stringify({ result: [] }), { status: 200 });
      }

      throw new Error(`Unexpected URL ${url}`);
    }) as typeof fetch;

    try {
      process.env.BITRIX24_WEBHOOK_URL =
        "https://portal.bitrix24.kz/rest/7/SUPER_SECRET_KEY";
      process.env.TELEGRAM_BOT_TOKEN = "123456789:SECRET_TG_BOT_TOKEN_ABCDEF";
      process.env.TELEGRAM_CHAT_ID = "-100998877";

      // Case A: timeout + crm.lead.list returns 403 -> enters delivery_unknown (NO blind retry, secret scrubbed!)
      const { lead: leadUnknown } = await m.leads.submitLead({
        name: "Канат Неопределённый",
        phone: "+7 701 333 44 55",
      });

      const worker = new m.worker.OutboxWorker({
        adapters: {
          bitrix24: m.bitrix.defaultBitrixAdapter,
          telegram: {
            async sendNotification() {
              return { kind: "delivered", externalId: "tg-ok" };
            },
          },
        },
      });

      await worker.drainDue();

      // Verify crm.lead.add sent ORIGINATOR_ID and ORIGIN_ID
      const addCall = calls.find((c) => c.url.endsWith("/crm.lead.add.json"))!;
      const fields = addCall.body.fields as Record<string, unknown>;
      assert.equal(fields.ORIGINATOR_ID, "turan_law_site");
      assert.equal(fields.ORIGIN_ID, leadUnknown.id);

      const unknownTask = m.outbox
        .listOutboxTasks({ entityId: leadUnknown.id })
        .find((t) => t.destination === "bitrix24")!;
      assert.equal(unknownTask.status, "delivery_unknown");
      assert.equal(unknownTask.nextAttemptAt, null);

      // Even if worker ticks again later, delivery_unknown is NOT blindly retried!
      const prevAddCount = calls.filter((c) =>
        c.url.endsWith("/crm.lead.add.json")
      ).length;
      await worker.drainDue();
      assert.equal(
        calls.filter((c) => c.url.endsWith("/crm.lead.add.json")).length,
        prevAddCount
      );

      // Now webhook admin grants crm.lead.list scope (`timeout_then_found`), and admin clicks Reconcile:
      mode = "timeout_then_found";
      const reconciled = await worker.executeManualAction({
        id: unknownTask.id,
        action: "reconcile",
      });
      assert.equal(reconciled.status, "delivered");
      assert.equal(reconciled.externalId, "4455");
      assert.equal(
        calls.filter((c) => c.url.endsWith("/crm.lead.add.json")).length,
        prevAddCount,
        "reconcile resolved lead #4455 without calling crm.lead.add again"
      );

      // Verify secret webhook key never leaked into any error message or attempt history
      const detail = m.outbox.getOutboxTaskDetail(unknownTask.id)!;
      assert.ok(
        !JSON.stringify(detail).includes("SUPER_SECRET_KEY"),
        "webhook secret must be redacted"
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("5. Telegram length limits, 429 Retry-After, 5xx & order isolation", () => {
  it("truncates >4096 char messages, respects 429 retry_after, scrubs bot token, and never duplicates orders on Telegram failure", async () => {
    const originalFetch = globalThis.fetch;
    const sentTexts: string[] = [];
    let attempt = 0;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentTexts.push(String(body.text || ""));
      attempt += 1;

      if (attempt === 1) {
        return new Response(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: `Too Many Requests: retry after 9 (url ${url})`,
            parameters: { retry_after: 9 },
          }),
          { status: 429, headers: { "content-type": "application/json" } }
        );
      }

      if (attempt === 2) {
        return new Response("Bad Gateway", { status: 502 });
      }

      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 77701 } }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }) as typeof fetch;

    try {
      process.env.TELEGRAM_BOT_TOKEN = "987654321:ULTRA_SECRET_TELEGRAM_TOKEN_XYZ";
      process.env.TELEGRAM_CHAT_ID = "-100123456";

      // Create an order via POST /api/orders
      const orderReq = makeNextRequest("http://turan.test/api/orders", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          customerName: "Марат Заказчик",
          customerPhone: "+7 701 777 66 55",
          channel: "telegram",
          items: [{ productId: "svc-1", qty: 2 }],
        }),
      });
      const orderRes = await m.ordersRoute.POST(orderReq);
      assert.equal(orderRes.status, 201);
      const createdOrder = (await orderRes.json()) as { id: string };

      // Also test huge lead payload (> 6000 chars across message + quiz answers) for Telegram truncation
      const hugeMessage = "Юридическая деталь ситуации. ".repeat(80);
      const hugeAnswers: Record<string, string> = {};
      for (let i = 1; i <= 12; i += 1) {
        hugeAnswers[`Развёрнутый вопрос анкеты №${i}`] =
          "Подробный ответ клиента по обязательствам и банкам. ".repeat(8);
      }
      await m.leads.submitLead({
        name: "Длинное Сообщение",
        phone: "+7 702 888 77 66",
        message: hugeMessage,
        answers: hugeAnswers,
      });

      let clockMs = Date.now() + 1_000;
      const worker = new m.worker.OutboxWorker({
        nowFn: () => clockMs,
        randomFn: () => 0, // minimum jitter factor
        baseDelayMs: 1_000,
        adapters: {
          bitrix24: {
            async sendLead() {
              return { kind: "delivered", externalId: "bx-1" };
            },
            async reconcileLead() {
              return { kind: "not_found" };
            },
          },
          telegram: m.telegram.defaultTelegramAdapter,
        },
      });

      // Tick 1: order telegram hits 429 with retry_after = 9s; lead telegram hits 502
      await worker.drainDue();

      const orderTasksAfter429 = m.outbox.listOutboxTasks({
        entityId: createdOrder.id,
      });
      assert.equal(orderTasksAfter429.length, 1);
      assert.equal(orderTasksAfter429[0].status, "retry_scheduled");
      // Must respect 9_000ms Retry-After floor (>= clockMs + 9000ms)
      const scheduledDelayMs =
        Date.parse(orderTasksAfter429[0].nextAttemptAt!) - clockMs;
      assert.ok(
        scheduledDelayMs >= 9_000,
        `expected Retry-After >= 9000ms, got ${scheduledDelayMs}ms`
      );
      // Secret bot token must NEVER appear in error message!
      assert.ok(
        !String(orderTasksAfter429[0].lastErrorMessage).includes(
          "ULTRA_SECRET_TELEGRAM_TOKEN_XYZ"
        )
      );

      // Advance clock 10s -> both Telegram notifications deliver cleanly!
      clockMs += 10_000;
      await worker.drainDue();

      const allOrders = await m.orders.getOrders();
      assert.equal(
        allOrders.length,
        1,
        "Telegram failures/retries must never create duplicate orders"
      );

      for (const txt of sentTexts) {
        assert.ok(
          txt.length <= m.telegram.TELEGRAM_MAX_MESSAGE_LENGTH,
          `Telegram message exceeded 4096 chars: ${txt.length}`
        );
      }
      assert.ok(
        sentTexts.some((t) => t.includes("[сообщение сокращено")),
        "Oversized message should carry clean truncation suffix"
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("6. Worker concurrency limit, exponential backoff + jitter, maxAttempts & graceful shutdown", () => {
  it("enforces maxConcurrency, prevents race conditions across concurrent workers, caps maxAttempts, and shuts down gracefully", async () => {
    // Verify exponential backoff + jitter math
    const d1Low = m.worker.computeRetryDelayMs({
      attemptNumber: 1,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      randomFn: () => 0,
    });
    const d1High = m.worker.computeRetryDelayMs({
      attemptNumber: 1,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      randomFn: () => 1,
    });
    const d3Mid = m.worker.computeRetryDelayMs({
      attemptNumber: 3,
      baseDelayMs: 1000,
      maxDelayMs: 60_000,
      randomFn: () => 0.5,
    });
    assert.equal(d1Low, 800);
    assert.equal(d1High, 1200);
    assert.equal(d3Mid, 4000); // 1000 * 2^2 * 1.0

    // Enqueue 3 leads (= 6 outbox tasks)
    for (let i = 1; i <= 3; i += 1) {
      await m.leads.submitLead({
        name: `Параллельный Клиент ${i}`,
        phone: `+7 701 000 00 0${i}`,
      });
    }

    let inFlightNow = 0;
    let maxObservedConcurrency = 0;
    const executedIds: string[] = [];

    const makeAdapter = () => ({
      bitrix24: {
        async sendLead(payload: { leadId: string }) {
          inFlightNow += 1;
          maxObservedConcurrency = Math.max(maxObservedConcurrency, inFlightNow);
          executedIds.push(`bx:${payload.leadId}`);
          await new Promise((r) => setTimeout(r, 25));
          inFlightNow -= 1;
          return { kind: "delivered" as const, externalId: `bx-${payload.leadId}` };
        },
        async reconcileLead() {
          return { kind: "not_found" as const };
        },
      },
      telegram: {
        async sendNotification(payload: { kind: string; leadId?: string; orderId?: string }) {
          inFlightNow += 1;
          maxObservedConcurrency = Math.max(maxObservedConcurrency, inFlightNow);
          executedIds.push(`tg:${payload.leadId || payload.orderId}`);
          await new Promise((r) => setTimeout(r, 25));
          inFlightNow -= 1;
          return { kind: "delivered" as const, externalId: "tg-id" };
        },
      },
    });

    // Single worker with maxConcurrency = 2: peak concurrency must never exceed 2
    const workerA = new m.worker.OutboxWorker({
      maxConcurrency: 2,
      adapters: makeAdapter(),
    });
    await workerA.drainDue();

    assert.ok(
      maxObservedConcurrency <= 2,
      `expected concurrency <= 2, observed ${maxObservedConcurrency}`
    );
    assert.equal(executedIds.length, 6);
    assert.equal(new Set(executedIds).size, 6, "every task executed exactly once");

    // Two concurrent workers racing against the same SQLite DB must never double-deliver!
    const raceDeliveries: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      await m.leads.submitLead({
        name: `Гонка Воркеров ${i}`,
        phone: `+7 702 100 00 0${i}`,
      });
    }
    const raceAdapter = {
      bitrix24: {
        async sendLead(payload: { leadId: string }) {
          raceDeliveries.push(`bx:${payload.leadId}`);
          await new Promise((r) => setTimeout(r, 15));
          return { kind: "delivered" as const, externalId: `bx-${payload.leadId}` };
        },
        async reconcileLead() {
          return { kind: "not_found" as const };
        },
      },
      telegram: {
        async sendNotification(payload: { kind: string; leadId?: string; orderId?: string }) {
          raceDeliveries.push(`tg:${payload.leadId || payload.orderId}`);
          await new Promise((r) => setTimeout(r, 15));
          return { kind: "delivered" as const, externalId: "tg-race" };
        },
      },
    };
    const raceW1 = new m.worker.OutboxWorker({ maxConcurrency: 2, adapters: raceAdapter });
    const raceW2 = new m.worker.OutboxWorker({ maxConcurrency: 2, adapters: raceAdapter });
    await Promise.all([raceW1.drainDue(), raceW2.drainDue()]);
    assert.equal(raceDeliveries.length, 8);
    assert.equal(
      new Set(raceDeliveries).size,
      8,
      "concurrent workers must never claim or execute the same outbox task twice"
    );

    // Max attempts exhaustion -> terminal `failed`
    let clockMs = Date.now();
    const { lead: failingLead } = await m.leads.submitLead({
      name: "Лимит Попыток",
      phone: "+7 701 999 00 11",
    });
    const maxAttemptsWorker = new m.worker.OutboxWorker({
      nowFn: () => clockMs,
      baseDelayMs: 100,
      maxAttempts: 3,
      adapters: {
        bitrix24: {
          async sendLead() {
            return {
              kind: "retryable",
              errorCode: "bitrix_http_503",
              errorMessage: "Down",
              httpStatus: 503,
            };
          },
          async reconcileLead() {
            return { kind: "not_found" };
          },
        },
        telegram: {
          async sendNotification() {
            return { kind: "delivered", externalId: "tg-ok" };
          },
        },
      },
    });

    for (let step = 0; step < 5; step += 1) {
      await maxAttemptsWorker.drainDue();
      clockMs += 10_000;
    }

    const exhaustedTask = m.outbox
      .listOutboxTasks({ entityId: failingLead.id })
      .find((t) => t.destination === "bitrix24")!;
    assert.equal(exhaustedTask.status, "failed");
    assert.equal(exhaustedTask.attemptCount, 3);
    assert.equal(exhaustedTask.nextAttemptAt, null);

    // Graceful shutdown waits for an active in-flight task to finish persisting
    const { lead: shutdownLead } = await m.leads.submitLead({
      name: "Graceful Shutdown",
      phone: "+7 701 999 00 22",
    });
    let releaseSlowSend!: () => void;
    const slowSendStarted = new Promise<void>((resolve) => {
      releaseSlowSend = resolve;
    });
    let unblockAdapter!: () => void;
    const adapterGate = new Promise<void>((resolve) => {
      unblockAdapter = resolve;
    });

    const gracefulWorker = new m.worker.OutboxWorker({
      maxConcurrency: 1,
      adapters: {
        bitrix24: {
          async sendLead() {
            releaseSlowSend();
            await adapterGate;
            return { kind: "delivered", externalId: "bx-graceful" };
          },
          async reconcileLead() {
            return { kind: "not_found" };
          },
        },
        telegram: {
          async sendNotification() {
            return { kind: "delivered", externalId: "tg-graceful" };
          },
        },
      },
    });

    void gracefulWorker.tick();
    await slowSendStarted;
    assert.equal(gracefulWorker.activeCount, 1);

    const shutdownPromise = gracefulWorker.shutdown({ timeoutMs: 2_000 });
    setTimeout(() => unblockAdapter(), 30);
    await shutdownPromise;

    assert.equal(gracefulWorker.activeCount, 0);
    const gracefulTasks = m.outbox.listOutboxTasks({ entityId: shutdownLead.id });
    const finishedBx = gracefulTasks.find((t) => t.destination === "bitrix24")!;
    assert.equal(finishedBx.status, "delivered");
    assert.equal(finishedBx.externalId, "bx-graceful");
  });
});

describe("7. Admin API authorization, CSRF, audit logging & duplicate-safe manual retry", () => {
  it("protects all /api/admin/integrations routes, logs actions, and blocks duplicate retry of delivered tasks", async () => {
    const { lead } = await m.leads.submitLead({
      name: "Админ Повтор",
      phone: "+7 707 888 11 22",
    });

    // 1. Unauthenticated requests -> 401
    const unauthGet = await m.adminListRoute.GET(
      makeNextRequest("http://turan.test/api/admin/integrations")
    );
    assert.equal(unauthGet.status, 401);

    const tasks = m.outbox.listOutboxTasks({ entityId: lead.id });
    const bxTask = tasks.find((t) => t.destination === "bitrix24")!;

    const unauthPost = await m.adminRetryRoute.POST(
      makeNextRequest(
        `http://turan.test/api/admin/integrations/${bxTask.id}/retry`,
        {
          method: "POST",
          headers: {
            origin: "http://turan.test",
            host: "turan.test",
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "retry" }),
        }
      ),
      { params: Promise.resolve({ id: bxTask.id }) }
    );
    assert.equal(unauthPost.status, 401);

    // 2. Create valid server-side admin session
    const session = m.adminAuth.createAdminSession({
      ipAddress: "127.0.0.1",
      userAgent: "node-test",
    });
    const cookieHeader = `${m.adminAuth.ADMIN_COOKIE}=${session.token}`;

    // 3. Cross-origin POST -> 403 Forbidden (CSRF guard)
    const csrfPost = await m.adminRetryRoute.POST(
      makeNextRequest(
        `http://turan.test/api/admin/integrations/${bxTask.id}/retry`,
        {
          method: "POST",
          headers: {
            origin: "https://evil.example",
            host: "turan.test",
            cookie: cookieHeader,
            "content-type": "application/json",
          },
          body: JSON.stringify({ action: "retry" }),
        }
      ),
      { params: Promise.resolve({ id: bxTask.id }) }
    );
    assert.equal(csrfPost.status, 403);

    // 4. Authenticated GET /api/admin/integrations returns summary, config, and tasks
    const authedList = await m.adminListRoute.GET(
      makeNextRequest("http://turan.test/api/admin/integrations", {
        headers: { cookie: cookieHeader },
      })
    );
    assert.equal(authedList.status, 200);
    const listBody = (await authedList.json()) as {
      summary: { waiting: number };
      tasks: Array<{ id: string }>;
    };
    assert.equal(listBody.summary.waiting, 2);
    assert.equal(listBody.tasks.length, 2);

    // 5. Mark task delivered via manual confirm, then verify subsequent retry returns 409 Conflict!
    const auditLogs: string[] = [];
    const origInfo = console.info;
    console.info = (...args: unknown[]) => {
      auditLogs.push(args.map(String).join(" "));
    };

    try {
      const confirmRes = await m.adminRetryRoute.POST(
        makeNextRequest(
          `http://turan.test/api/admin/integrations/${bxTask.id}/retry`,
          {
            method: "POST",
            headers: {
              origin: "http://turan.test",
              host: "turan.test",
              cookie: cookieHeader,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              action: "mark_delivered",
              externalId: "5500",
            }),
          }
        ),
        { params: Promise.resolve({ id: bxTask.id }) }
      );
      assert.equal(confirmRes.status, 200);

      // Duplicate manual retry on already-delivered task MUST be blocked (409)!
      const duplicateRetryRes = await m.adminRetryRoute.POST(
        makeNextRequest(
          `http://turan.test/api/admin/integrations/${bxTask.id}/retry`,
          {
            method: "POST",
            headers: {
              origin: "http://turan.test",
              host: "turan.test",
              cookie: cookieHeader,
              "content-type": "application/json",
            },
            body: JSON.stringify({ action: "retry" }),
          }
        ),
        { params: Promise.resolve({ id: bxTask.id }) }
      );
      assert.equal(duplicateRetryRes.status, 409);
      const dupJson = (await duplicateRetryRes.json()) as { error: string };
      assert.equal(dupJson.error, "OUTBOX_ALREADY_DELIVERED");

      assert.ok(
        auditLogs.some((l) => l.includes("[admin:integrations:audit]")),
        "Admin integration mutations must write structured audit logs"
      );
    } finally {
      console.info = origInfo;
    }
  });
});

describe("8. Legacy SQLite migration script (scripts/migrate-integrations.mjs)", () => {
  it("upgrades an isolated legacy DB preserving all rows, backfills undelivered leads, and supports rollback", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-int-mig-"));
    try {
      const legacyDbPath = path.join(tmpDir, "legacy.db");
      const Database = m.db.getDb().constructor as typeof import("better-sqlite3");
      const raw = new Database(legacyDbPath);
      raw.exec(`
        CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, details_json TEXT);
        CREATE TABLE products (id TEXT PRIMARY KEY, title TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, phone_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE orders (id TEXT PRIMARY KEY, customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_phone_key TEXT NOT NULL, total REAL NOT NULL, currency TEXT NOT NULL, channel TEXT NOT NULL, status TEXT NOT NULL, telegram_notified_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL);
        CREATE TABLE leads (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          phone TEXT NOT NULL,
          phone_key TEXT NOT NULL,
          message TEXT,
          locale TEXT NOT NULL DEFAULT 'ru',
          source TEXT NOT NULL DEFAULT 'website',
          answers_json TEXT,
          status TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'contacted', 'done')),
          delivery TEXT NOT NULL DEFAULT 'local_only' CHECK (delivery IN ('pending', 'bitrix', 'local_only', 'bitrix_failed')),
          delivery_error TEXT,
          telegram_notified_at TEXT,
          idempotency_key TEXT,
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        INSERT INTO leads (id, name, phone, phone_key, delivery, created_at, updated_at)
        VALUES
          ('l-ok', 'Доставлен Ранее', '+77010000010', '77010000010', 'bitrix', '2026-11-01T10:00:00.000Z', '2026-11-01T10:00:00.000Z'),
          ('l-fail', 'Сбой Ранее', '+77010000011', '77010000011', 'bitrix_failed', '2026-11-02T10:00:00.000Z', '2026-11-02T10:00:00.000Z'),
          ('l-local', 'Только Локально', '+77010000012', '77010000012', 'local_only', '2026-11-03T10:00:00.000Z', '2026-11-03T10:00:00.000Z');
      `);
      raw.close();

      // Dry-run status check
      const dryOut = execFileSync(
        process.execPath,
        ["scripts/migrate-integrations.mjs", "--db", legacyDbPath],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      assert.match(dryOut, /Pending migrations: integrations_outbox_v1/);
      assert.match(dryOut, /Dry run only/);

      // Apply migration with backup into tmpDir
      const applyOut = execFileSync(
        process.execPath,
        [
          "scripts/migrate-integrations.mjs",
          "--db",
          legacyDbPath,
          "--backup-dir",
          path.join(tmpDir, "backups"),
          "--apply",
        ],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      assert.match(applyOut, /Integrations migration complete/);
      assert.match(applyOut, /integrity_check: ok/);
      assert.ok(
        fs
          .readdirSync(path.join(tmpDir, "backups"))
          .some((f) => f.endsWith(".db"))
      );

      // Verify upgraded schema, preserved row counts & delivery mapping
      const checkConn = new Database(legacyDbPath, { readonly: true });
      assert.equal(
        (checkConn.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number })
          .c,
        3
      );
      assert.equal(
        (
          checkConn
            .prepare("SELECT COUNT(*) AS c FROM integration_outbox")
            .get() as { c: number }
        ).c,
        2,
        "2 undelivered legacy leads should be backfilled into integration_outbox"
      );
      const lOk = checkConn
        .prepare("SELECT delivery FROM leads WHERE id = 'l-ok'")
        .get() as { delivery: string };
      assert.equal(lOk.delivery, "delivered");
      checkConn.close();

      // Rollback cleanly
      const rollbackOut = execFileSync(
        process.execPath,
        [
          "scripts/migrate-integrations.mjs",
          "--db",
          legacyDbPath,
          "--backup-dir",
          path.join(tmpDir, "backups"),
          "--rollback",
          "--apply",
        ],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      assert.match(rollbackOut, /Integrations rollback complete/);

      const afterRollbackConn = new Database(legacyDbPath, { readonly: true });
      assert.equal(
        (
          afterRollbackConn
            .prepare("SELECT COUNT(*) AS c FROM leads")
            .get() as { c: number }
        ).c,
        3
      );
      afterRollbackConn.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
