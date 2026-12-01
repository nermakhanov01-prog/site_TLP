import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  buildNextRequest,
  createFullPlatformEnv,
  startMockExternalServer,
  type FullTestPlatformEnv,
  type MockExternalServer,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

let env: FullTestPlatformEnv;
let cleanSnapshotPath: string;
let mockServer: MockExternalServer;
const origEnv = { ...process.env };
const origFetch = globalThis.fetch;

let dbMod: typeof import("@/lib/db");
let schemaMod: typeof import("@/lib/invoices/schema");
let authMod: typeof import("@/lib/admin-auth");
let companyMod: typeof import("@/lib/invoices/company");
let leadsMod: typeof import("@/lib/leads");
let invoicesRepo: typeof import("@/lib/invoices/repository");
let issueMod: typeof import("@/lib/invoices/issue");
let outboxMod: typeof import("@/lib/integrations/outbox");
let workerMod: typeof import("@/lib/integrations/worker");
let bitrixMod: typeof import("@/lib/bitrix");
let telegramMod: typeof import("@/lib/telegram");
let openaiMod: typeof import("@/core/ai/providers/openai.provider");
let chatRoute: typeof import("@/app/api/chat/route");
let leadRoute: typeof import("@/app/api/lead/route");
let ordersRoute: typeof import("@/app/api/orders/route");
let invoicePdfRoute: typeof import("@/app/api/invoices/[id]/pdf/route");
let invoicePdfRepairRoute: typeof import("@/app/api/invoices/[id]/pdf/repair/route");
let invoicesRoute: typeof import("@/app/api/invoices/route");

before(async () => {
  env = await createFullPlatformEnv("turan-failure-");
  mockServer = await startMockExternalServer();

  dbMod = await import("@/lib/db");
  schemaMod = await import("@/lib/invoices/schema");
  authMod = await import("@/lib/admin-auth");
  companyMod = await import("@/lib/invoices/company");
  leadsMod = await import("@/lib/leads");
  invoicesRepo = await import("@/lib/invoices/repository");
  issueMod = await import("@/lib/invoices/issue");
  outboxMod = await import("@/lib/integrations/outbox");
  workerMod = await import("@/lib/integrations/worker");
  bitrixMod = await import("@/lib/bitrix");
  telegramMod = await import("@/lib/telegram");
  openaiMod = await import("@/core/ai/providers/openai.provider");
  chatRoute = await import("@/app/api/chat/route");
  leadRoute = await import("@/app/api/lead/route");
  ordersRoute = await import("@/app/api/orders/route");
  invoicePdfRoute = await import("@/app/api/invoices/[id]/pdf/route");
  invoicePdfRepairRoute = await import("@/app/api/invoices/[id]/pdf/repair/route");
  invoicesRoute = await import("@/app/api/invoices/route");

  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );
  const db = dbMod.getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO products (
      id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, 'Услуга при отказе', 'Описание', 80000, '₸', 'service', '', '', 'Онлайн', '1 ч', '[]', 1, ?, ?)`
  ).run("prod-fail-1", now, now);

  db.pragma("wal_checkpoint(TRUNCATE)");
  cleanSnapshotPath = path.join(env.dir, "clean-template.db");
  dbMod.closeDb();
  fs.copyFileSync(env.dbPath, cleanSnapshotPath);
  dbMod.getDb(env.dbPath);
});

after(async () => {
  globalThis.fetch = origFetch;
  Object.assign(process.env, origEnv);
  if (mockServer) await mockServer.close();
  if (env) await env.cleanup();
});

beforeEach(() => {
  globalThis.fetch = origFetch;
  mockServer.reset();
  process.env.INVOICE_STORAGE_DIR = env.storageDir;
  process.env.ADMIN_PASSWORD = env.adminPassword;
  process.env.ADMIN_SESSION_SECRET = env.adminSecret;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;

  dbMod.closeDb();
  schemaMod.clearInvoiceSchemaCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    const f = `${env.dbPath}${suffix}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  fs.copyFileSync(cleanSnapshotPath, env.dbPath);
  fs.rmSync(env.storageDir, { recursive: true, force: true });
  fs.mkdirSync(env.storageDir, { recursive: true });
  dbMod.getDb(env.dbPath);
});

function routeTelegramToMock() {
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const parsed = new URL(rawUrl);
    if (parsed.hostname === "api.telegram.org") {
      return origFetch(
        `${mockServer.telegramApiBaseUrl}${parsed.pathname}${parsed.search}`,
        init
      );
    }
    return origFetch(input, init);
  };
}

describe("Failure Injection Suite (Isolated Environment — All Server Fault Modes)", () => {
  it("1-8: handles OpenAI, Bitrix24 & Telegram outages (HTTP 429, HTTP 503, malformed JSON, timeouts, ECONNREFUSED)", async () => {
    process.env.OPENAI_API_KEY = "sk-fail-test-key";
    process.env.OPENAI_BASE_URL = mockServer.openaiBaseUrl;
    process.env.BITRIX24_WEBHOOK_URL = mockServer.bitrixWebhookUrl;
    process.env.TELEGRAM_BOT_TOKEN = mockServer.telegramBotToken;
    process.env.TELEGRAM_CHAT_ID = mockServer.telegramChatId;
    routeTelegramToMock();

    // A) OpenAI HTTP 429, HTTP 503, Malformed JSON -> graceful ai_unavailable fallback without crash
    for (const mode of ["http_429", "http_503", "malformed_json"] as const) {
      mockServer.state.openaiMode = mode;
      const res = await chatRoute.POST(
        buildNextRequest("http://turan.test/api/chat", {
          method: "POST",
          body: { message: "Помощь при банкротстве", sessionId: `fail-ai-${mode}` },
        })
      );
      assert.equal(res.status, 200);
      const body = (await res.json()) as { mode: string; isFallback: boolean };
      assert.equal(body.mode, "ai_unavailable");
      assert.equal(body.isFallback, true);
    }

    // B) OpenAI Timeout tested rapidly via provider timeoutMs (80ms) -> throws AIProviderError(provider_timeout)
    mockServer.state.openaiMode = "timeout";
    mockServer.state.openaiDelayMs = 300;
    const fastTimeoutProvider = new openaiMod.OpenAIProvider({
      apiKey: "sk-fail-test-key",
      baseUrl: mockServer.openaiBaseUrl,
      timeoutMs: 80,
    });
    await assert.rejects(
      () =>
        fastTimeoutProvider.generate({
          messages: [{ role: "user", content: "Привет" }],
          tools: [],
          context: { locale: "ru", channel: "web" },
        }),
      (err: unknown) =>
        err instanceof Error &&
        "code" in err &&
        (err as { code: string }).code === "provider_timeout"
    );

    // C) Bitrix24 & Telegram faults preserve local lead in SQLite & schedule retry / delivery_unknown
    mockServer.state.bitrixMode = "http_503";
    mockServer.state.telegramMode = "http_429";
    const { lead } = await leadsMod.submitLead({
      name: "Отказ Внешних Систем",
      phone: "+7 707 111 00 99",
    });

    let nowClock = Date.now();
    const worker = new workerMod.OutboxWorker({
      adapters: {
        bitrix24: bitrixMod.defaultBitrixAdapter,
        telegram: telegramMod.defaultTelegramAdapter,
      },
      baseDelayMs: 1_000,
      maxAttempts: 3,
      nowFn: () => nowClock,
      randomFn: () => 0.5,
    });
    await worker.drainDue(5);

    const tasksAfterFail = outboxMod.listOutboxTasks({ entityId: lead.id });
    const bxTask = tasksAfterFail.find((t) => t.destination === "bitrix24")!;
    const tgTask = tasksAfterFail.find((t) => t.destination === "telegram")!;
    assert.equal(bxTask.status, "retry_scheduled");
    assert.equal(tgTask.status, "retry_scheduled");
    assert.equal(bxTask.lastErrorCode, "bitrix_http_503");
    assert.equal(tgTask.lastErrorCode, "telegram_rate_limited");
    const bxDetail = outboxMod.getOutboxTaskDetail(bxTask.id)!;
    const tgDetail = outboxMod.getOutboxTaskDetail(tgTask.id)!;
    assert.equal(bxDetail.attempts[0].httpStatus, 503);
    assert.equal(tgDetail.attempts[0].httpStatus, 429);
    assert.ok(new Date(tgTask.nextAttemptAt!).getTime() - nowClock >= 4_000);

    // Malformed JSON from Bitrix triggers delivery_unknown (dedup-safe), Telegram recovers!
    mockServer.state.bitrixMode = "malformed_json";
    mockServer.state.telegramMode = "ok";
    nowClock += 60_000;
    await worker.drainDue(5);

    const bxAfterMalformed = outboxMod.getOutboxTaskDetail(bxTask.id)!.task;
    assert.equal(bxAfterMalformed.status, "delivery_unknown");
    const tgAfterRecover = outboxMod.getOutboxTaskDetail(tgTask.id)!.task;
    assert.equal(tgAfterRecover.status, "delivered");

    // Bitrix timeout -> delivery_unknown; Telegram timeout -> retryable
    mockServer.state.bitrixMode = "timeout";
    mockServer.state.bitrixDelayMs = 200;
    const timeoutBitrixRes = await bitrixMod.sendLeadToBitrix(
      {
        leadId: "l-timeout-1",
        name: "Таймаут",
        phone: "+7 707 111 00 88",
        source: "contacts",
        locale: "ru",
        createdAt: new Date().toISOString(),
      },
      { timeoutMs: 40, webhookUrl: mockServer.bitrixWebhookUrl }
    );
    assert.ok(["retryable", "delivery_unknown"].includes(timeoutBitrixRes.kind));

    mockServer.state.telegramMode = "timeout";
    mockServer.state.telegramDelayMs = 200;
    const timeoutTgRes = await telegramMod.sendTelegramNotification(
      {
        kind: "lead",
        leadId: "l-timeout-2",
        name: "Таймаут ТГ",
        phone: "+7 707 111 00 77",
        source: "contacts",
      },
      { timeoutMs: 40 }
    );
    assert.equal(timeoutTgRes.kind, "retryable");
    assert.equal(timeoutTgRes.errorCode, "telegram_timeout");

    // Bitrix unreachable (closed ephemeral loopback TCP port)
    const closedPort = await new Promise<number>((resolve, reject) => {
      const s = require("node:net").createServer();
      s.listen(0, "127.0.0.1", () => {
        const addr = s.address();
        const p = typeof addr === "object" && addr ? addr.port : 0;
        s.close(() => resolve(p));
      });
      s.on("error", reject);
    });
    const connRefusedRes = await bitrixMod.sendLeadToBitrix(
      {
        leadId: "l-refused-1",
        name: "Недоступен",
        phone: "+7 707 111 00 66",
        source: "contacts",
        locale: "ru",
        createdAt: new Date().toISOString(),
      },
      { webhookUrl: `http://127.0.0.1:${closedPort}/rest/1/key` }
    );
    assert.equal(connRefusedRes.kind, "retryable");
  });

  it("4, 9, 10: handles SQLite failures, response loss after DB save (idempotency), and crashed worker lease recovery", async () => {
    const db = dbMod.getDb();
    db.exec("ALTER TABLE leads RENAME TO leads_fault_tmp");
    try {
      const errRes = await leadRoute.POST(
        buildNextRequest("http://turan.test/api/lead", {
          method: "POST",
          body: { name: "Ошибка БД", phone: "+7 707 222 33 44" },
        })
      );
      assert.equal(errRes.status, 500);
      const errBody = (await errRes.json()) as { error: string; message: string };
      assert.equal(errBody.error, "internal");
      assert.ok(!errBody.message.includes("leads_fault_tmp"));
    } finally {
      db.exec("ALTER TABLE leads_fault_tmp RENAME TO leads");
    }

    const orderReqBody = {
      customerName: "Повтор Заказа",
      customerPhone: "+7 701 999 88 77",
      channel: "whatsapp",
      items: [{ productId: "prod-fail-1", qty: 1 }],
    };
    const r1 = await ordersRoute.POST(
      buildNextRequest("http://turan.test/api/orders", {
        method: "POST",
        headers: { "idempotency-key": "lost-resp-order-1" },
        body: orderReqBody,
      })
    );
    const r2 = await ordersRoute.POST(
      buildNextRequest("http://turan.test/api/orders", {
        method: "POST",
        headers: { "idempotency-key": "lost-resp-order-1" },
        body: orderReqBody,
      })
    );
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(
      ((await r1.json()) as { id: string }).id,
      ((await r2.json()) as { id: string }).id
    );
    assert.equal(
      (db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c,
      1
    );

    process.env.BITRIX24_WEBHOOK_URL = mockServer.bitrixWebhookUrl;
    process.env.TELEGRAM_BOT_TOKEN = mockServer.telegramBotToken;
    process.env.TELEGRAM_CHAT_ID = mockServer.telegramChatId;
    routeTelegramToMock();

    const { lead } = await leadsMod.submitLead({
      name: "Краш Воркера",
      phone: "+7 702 888 77 66",
    });
    const stuckTask = outboxMod
      .listOutboxTasks({ entityId: lead.id })
      .find((t) => t.destination === "bitrix24")!;

    const expiredIso = new Date(Date.now() - 120_000).toISOString();
    db.prepare(
      "UPDATE integration_outbox SET status = 'processing', locked_until = ? WHERE id = ?"
    ).run(expiredIso, stuckTask.id);

    const newWorker = new workerMod.OutboxWorker({
      adapters: {
        bitrix24: bitrixMod.defaultBitrixAdapter,
        telegram: telegramMod.defaultTelegramAdapter,
      },
    });
    const drain = await newWorker.drainDue(5);
    assert.ok(drain.recovered >= 1);

    const recoveredTask = outboxMod.getOutboxTaskDetail(stuckTask.id)!.task;
    assert.equal(recoveredTask.status, "delivered");
    assert.ok(
      mockServer.state.bitrixLeads.some((b) => b.fields.ORIGIN_ID === lead.id)
    );
  });

  it("12, 13, 14: handles PDF storage unavailability, corrupted PDF file repair & admin session expiration", async () => {
    const cookie = `${authMod.ADMIN_COOKIE}=${
      authMod.createAdminSession({ ipAddress: "127.0.0.1", userAgent: "fail" }).token
    }`;
    const draft1 = invoicesRepo.createDraft(sampleDraft());

    // 12. PDF storage unavailable (INVOICE_STORAGE_DIR points to a regular file)
    const blockerFile = path.join(env.dir, "not-a-directory-file");
    fs.writeFileSync(blockerFile, "blocker");
    process.env.INVOICE_STORAGE_DIR = blockerFile;

    const issuedDuringOutage = await issueMod.issueInvoice(draft1.id);
    assert.equal(issuedDuringOutage.pdfOk, false);
    assert.equal(issuedDuringOutage.invoice.status, "issued");
    assert.equal(issuedDuringOutage.invoice.pdfStatus, "failed");
    assert.match(issuedDuringOutage.invoice.number!, /^TLP-/);

    // Restore PDF storage -> repair generates & stores valid PDF cleanly!
    process.env.INVOICE_STORAGE_DIR = env.storageDir;
    const repairRes = await invoicePdfRepairRoute.POST(
      buildNextRequest(`http://turan.test/api/invoices/${draft1.id}/pdf/repair`, {
        method: "POST",
        headers: {
          origin: "http://turan.test",
          "sec-fetch-site": "same-origin",
          cookie,
        },
        body: { reason: "Хранилище восстановлено" },
      }),
      { params: Promise.resolve({ id: draft1.id }) }
    );
    assert.equal(repairRes.status, 200);
    const repairJson = (await repairRes.json()) as { repaired: boolean };
    assert.equal(repairJson.repaired, true);

    assert.equal(
      (
        await invoicePdfRoute.GET(
          buildNextRequest(`http://turan.test/api/invoices/${draft1.id}/pdf`, {
            headers: { cookie },
          }),
          { params: Promise.resolve({ id: draft1.id }) }
        )
      ).status,
      200
    );

    // 13. Corrupted PDF on disk -> integrity check fails 500, repair restores valid SHA-256 PDF
    const db = dbMod.getDb();
    const row = db
      .prepare("SELECT pdf_path FROM invoices WHERE id = ?")
      .get(draft1.id) as { pdf_path: string };
    const fullPdfPath = path.join(env.storageDir, row.pdf_path);
    fs.writeFileSync(fullPdfPath, Buffer.from("CORRUPTED BYTES"));

    const corruptedGet = await invoicePdfRoute.GET(
      buildNextRequest(`http://turan.test/api/invoices/${draft1.id}/pdf`, {
        headers: { cookie },
      }),
      { params: Promise.resolve({ id: draft1.id }) }
    );
    assert.equal(corruptedGet.status, 500);
    assert.equal(((await corruptedGet.json()) as { error: string }).error, "integrity_failed");

    const repairCorrupted = await invoicePdfRepairRoute.POST(
      buildNextRequest(`http://turan.test/api/invoices/${draft1.id}/pdf/repair`, {
        method: "POST",
        headers: {
          origin: "http://turan.test",
          "sec-fetch-site": "same-origin",
          cookie,
        },
        body: { reason: "Восстановление после повреждения файла" },
      }),
      { params: Promise.resolve({ id: draft1.id }) }
    );
    assert.equal(repairCorrupted.status, 200);
    assert.equal(((await repairCorrupted.json()) as { repaired: boolean }).repaired, true);

    // 14. Admin session expiration -> immediate 401 unauthorized
    db.prepare("UPDATE admin_sessions SET expires_at = ?").run(
      new Date(Date.now() - 10_000).toISOString()
    );
    const expiredReq = await invoicesRoute.GET(
      buildNextRequest("http://turan.test/api/invoices", {
        headers: { cookie },
      })
    );
    assert.equal(expiredReq.status, 401);
  });
});
