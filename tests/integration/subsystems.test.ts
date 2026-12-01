import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import {
  buildNextRequest,
  buildValidDocxBuffer,
  buildValidPdfBuffer,
  buildSyntheticZipBombBuffer,
  createFullPlatformEnv,
  startMockExternalServer,
  type FullTestPlatformEnv,
  type MockExternalServer,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

let env: FullTestPlatformEnv;
let mockServer: MockExternalServer;
const origEnv = { ...process.env };
const origFetch = globalThis.fetch;

let dbMod: typeof import("@/lib/db");
let authMod: typeof import("@/lib/admin-auth");
let companyMod: typeof import("@/lib/invoices/company");
let ordersMod: typeof import("@/lib/orders");
let leadsMod: typeof import("@/lib/leads");
let clientsMod: typeof import("@/lib/clients");
let invoicesRepo: typeof import("@/lib/invoices/repository");
let pdfMod: typeof import("@/core/pdf");
let chatRoute: typeof import("@/app/api/chat/route");
let outboxMod: typeof import("@/lib/integrations/outbox");
let workerMod: typeof import("@/lib/integrations/worker");
let bitrixMod: typeof import("@/lib/bitrix");
let telegramMod: typeof import("@/lib/telegram");

before(async () => {
  env = await createFullPlatformEnv("turan-integration-");
  mockServer = await startMockExternalServer();

  dbMod = await import("@/lib/db");
  authMod = await import("@/lib/admin-auth");
  companyMod = await import("@/lib/invoices/company");
  ordersMod = await import("@/lib/orders");
  leadsMod = await import("@/lib/leads");
  clientsMod = await import("@/lib/clients");
  invoicesRepo = await import("@/lib/invoices/repository");
  pdfMod = await import("@/core/pdf");
  chatRoute = await import("@/app/api/chat/route");
  outboxMod = await import("@/lib/integrations/outbox");
  workerMod = await import("@/lib/integrations/worker");
  bitrixMod = await import("@/lib/bitrix");
  telegramMod = await import("@/lib/telegram");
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
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;

  const db = dbMod.getDb();
  db.exec(`
    DELETE FROM integration_outbox_attempts;
    DELETE FROM integration_outbox;
    DELETE FROM invoice_payment_adjustments;
    DELETE FROM invoice_payments;
    DELETE FROM invoice_events;
    DELETE FROM invoice_items;
    DELETE FROM invoices WHERE status = 'draft';
    DELETE FROM invoice_number_counters;
    DELETE FROM order_items;
    DELETE FROM orders;
    DELETE FROM leads;
    DELETE FROM clients;
    DELETE FROM products;
    DELETE FROM rate_limits;
    DELETE FROM admin_sessions;
  `);

  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO products (
      id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, 'Антикризисное сопровождение', 'Полный цикл защиты заёмщика', 120000, '₸', 'service', '', '', 'Онлайн', '2 месяца', '["Аудит договоров","Переговоры"]', 1, ?, ?)`
  ).run("prod-int-kzt", now, now);
  db.prepare(
    `INSERT INTO products (
      id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, 'Международный арбитраж', 'Спор с нерезидентом', 500, '$', 'service', '', '', 'Гибрид', '1 месяц', '["Претензия"]', 1, ?, ?)`
  ).run("prod-int-usd", now, now);
});

async function extractPdfText(buffer: Buffer): Promise<string> {
  const proxy = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(proxy, { mergePages: true });
  return Array.isArray(text) ? text.join("\n") : String(text);
}

describe("Integration: AI Chat with Real PDF/DOCX Attachments & Error Handling", () => {
  it("extracts text from valid PDF & DOCX attachments, forwards to OpenAI, and rejects corrupt/bomb files", async () => {
    process.env.OPENAI_API_KEY = "sk-int-openai-test-key";
    process.env.OPENAI_BASE_URL = mockServer.openaiBaseUrl;
    mockServer.state.openaiReplyText =
      "Изучил приложенный договор займа и график платежей.";

    const pdfBuf = await buildValidPdfBuffer([
      "DOGOVOR ZAYMA KZ-7788: Summa dolga 2500000 KZT, srok 24 mesyatsa.",
    ]);
    const docxBuf = buildValidDocxBuffer([
      "PRETENZIYA BANKA KASPI: Trebuem pogasit prosrochku 45 dney.",
    ]);
    const docxMime =
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

    const res = await chatRoute.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: {
          sessionId: "int-chat-files-01",
          locale: "ru",
          message: "Помогите оценить договор и претензию",
          attachments: [
            {
              name: "contract.pdf",
              mime: "application/pdf",
              kind: "document",
              data: `data:application/pdf;base64,${pdfBuf.toString("base64")}`,
            },
            {
              name: "claim.docx",
              mime: docxMime,
              kind: "document",
              data: `data:${docxMime};base64,${docxBuf.toString("base64")}`,
            },
          ],
        },
      })
    );

    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      reply: string;
      mode: string;
      documents: Array<{ name: string; text: string; error?: string }>;
    };
    assert.equal(body.mode, "ai_available");
    assert.equal(body.documents.length, 2);
    assert.ok(body.documents.every((a) => !a.error && a.text.length > 10));

    // Verify actual extracted PDF & DOCX text reached OpenAI prompt payload
    assert.equal(mockServer.state.openaiRequests.length, 1);
    const promptDump = JSON.stringify(
      mockServer.state.openaiRequests[0].body.messages
    );
    assert.match(promptDump, /KZ-7788/);
    assert.match(promptDump, /KASPI/);

    // Corrupt PDF & ZIP bomb DOCX are surfaced honestly as attachment error
    const corruptPdf = Buffer.from("%PDF-1.4\ncorrupted-binary-stream", "latin1");
    const zipBomb = buildSyntheticZipBombBuffer({
      declaredUncompressedBytes: 80 * 1024 * 1024,
    });
    const badRes = await chatRoute.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: {
          sessionId: "int-chat-files-bad",
          locale: "ru",
          message: "Проверь эти файлы",
          attachments: [
            {
              name: "broken.pdf",
              mime: "application/pdf",
              kind: "document",
              data: `data:application/pdf;base64,${corruptPdf.toString("base64")}`,
            },
            {
              name: "bomb.docx",
              mime: docxMime,
              kind: "document",
              data: `data:${docxMime};base64,${zipBomb.toString("base64")}`,
            },
          ],
        },
      })
    );
    assert.equal(badRes.status, 200);
    const badJson = (await badRes.json()) as {
      documents: Array<{ name: string; text: string; error?: string }>;
    };
    assert.equal(badJson.documents.length, 2);
    assert.ok(badJson.documents.every((d) => Boolean(d.error) && d.text === ""));
  });
});

describe("Integration: All 6 PDF Templates in RU & KK Locales with Text Extraction", () => {
  it("generates and extracts valid readable text for all 6 templates across ru and kk", async () => {
    const order = await ordersMod.createOrder({
      customerName: "Аскар Нурланов",
      customerPhone: "+7 707 888 99 00",
      channel: "whatsapp",
      items: [{ productId: "prod-int-kzt", qty: 2 }],
    });
    const { lead } = await leadsMod.submitLead({
      name: "Айгуль Серикова",
      phone: "+7 701 777 66 55",
      message: "Долг в трёх МФО, просрочка 60 дней",
      source: "quiz",
      locale: "kk",
    });
    const draft = invoicesRepo.createDraft(
      sampleDraft({
        customer: { ...sampleDraft().customer, name: "ТОО «Туран Интеграция»" },
      })
    );

    const cookie = authMod.createAdminSession({
      ipAddress: "127.0.0.1",
      userAgent: "int-pdf",
    });
    assert.ok(cookie.token);

    for (const locale of ["ru", "kk"] as const) {
      const orderPdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "order",
          source: { type: "order", id: order.id },
          options: { locale },
        },
        { isAdmin: true }
      );
      const orderTxt = await extractPdfText(orderPdf.buffer);
      assert.match(orderTxt, /Аскар Нурланов/);
      assert.match(orderTxt, locale === "ru" ? /Бланк заказа/i : /Тапсырыс бланкісі/i);

      const summaryPdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "orders_summary",
          source: { type: "orders", ids: [order.id] },
          options: { locale },
        },
        { isAdmin: true }
      );
      const summaryTxt = await extractPdfText(summaryPdf.buffer);
      assert.match(summaryTxt, /Антикризисное сопровождение/);
      assert.match(summaryTxt, /240\s*000/);

      const quotePdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "quote",
          source: {
            type: "products",
            items: [
              { productId: "prod-int-kzt", qty: 1 },
              { productId: "prod-int-usd", qty: 1 },
            ],
          },
          options: { locale, customerName: "ТОО Альфа" },
        },
        { isAdmin: true }
      );
      const quoteTxt = await extractPdfText(quotePdf.buffer);
      assert.match(quoteTxt, /ТОО Альфа/);
      assert.match(quoteTxt, /Антикризисное сопровождение/);

      const priceListPdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "price_list",
          source: { type: "catalog", mode: "all_active" },
          options: { locale },
        },
        { isAdmin: true }
      );
      const priceTxt = await extractPdfText(priceListPdf.buffer);
      assert.match(priceTxt, /Международный арбитраж/);

      const leadPdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "lead_brief",
          source: { type: "lead", id: lead.id },
          options: { locale },
        },
        { isAdmin: true }
      );
      const leadTxt = await extractPdfText(leadPdf.buffer);
      assert.match(leadTxt, /Айгуль Серикова/);

      const invPdf = await pdfMod.pdfEngine.generate(
        {
          templateId: "invoice",
          source: { type: "invoice", id: draft.id },
          options: { locale },
        },
        { isAdmin: true }
      );
      const invTxt = await extractPdfText(invPdf.buffer);
      assert.match(invTxt, /Туран Интеграция/);
    }
  });
});

describe("Integration: Clients Multi-Currency Aggregation, Soft-Delete & Reactivation", () => {
  it("aggregates orders across KZT and USD separately, deletes softly, and reactivates on new order", async () => {
    const phone = "+7 705 111 22 33";
    await ordersMod.createOrder({
      customerName: "Ержан Клиент",
      customerPhone: phone,
      channel: "whatsapp",
      items: [{ productId: "prod-int-kzt", qty: 1 }],
    });
    await ordersMod.createOrder({
      customerName: "Ержан Клиент",
      customerPhone: phone,
      channel: "telegram",
      items: [{ productId: "prod-int-usd", qty: 2 }],
    });

    const list1 = await clientsMod.getClientsWithStats();
    assert.equal(list1.length, 1);
    assert.equal(list1[0].ordersCount, 2);
    assert.equal(list1[0].mixedCurrency, true);
    assert.equal(list1[0].spentByCurrency.length, 2);

    const kztBucket = list1[0].spentByCurrency.find((b) => b.currency === "KZT");
    const usdBucket = list1[0].spentByCurrency.find((b) => b.currency === "USD");
    assert.equal(kztBucket?.total, 120000);
    assert.equal(usdBucket?.total, 1000);

    assert.equal(await clientsMod.deleteClient(list1[0].id), true);
    assert.equal((await clientsMod.getClientsWithStats()).length, 0);

    await leadsMod.submitLead({
      name: "Ержан Клиент (повтор)",
      phone,
    });
    const list2 = await clientsMod.getClientsWithStats();
    assert.equal(list2.length, 1);
    assert.equal(list2[0].ordersCount, 2);
    assert.match(list2[0].name, /повтор/);
  });
});

describe("Integration: Bitrix24, Telegram & OutboxWorker TCP HTTP Delivery", () => {
  it("delivers leads & orders end-to-end through OutboxWorker against real loopback HTTP servers", async () => {
    process.env.BITRIX24_WEBHOOK_URL = mockServer.bitrixWebhookUrl;
    process.env.TELEGRAM_BOT_TOKEN = mockServer.telegramBotToken;
    process.env.TELEGRAM_CHAT_ID = mockServer.telegramChatId;

    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const parsed = new URL(rawUrl);
      if (parsed.hostname === "api.telegram.org") {
        const rewritten = `${mockServer.telegramApiBaseUrl}${parsed.pathname}${parsed.search}`;
        return origFetch(rewritten, init);
      }
      return origFetch(input, init);
    };

    const { lead } = await leadsMod.submitLead({
      name: "Гульнара Заявка",
      phone: "+7 702 333 44 55",
      message: "Срочный звонок",
      source: "hero",
      locale: "ru",
    });
    const order = await ordersMod.createOrder({
      customerName: "Гульнара Заявка",
      customerPhone: "+7 702 333 44 55",
      channel: "telegram",
      items: [{ productId: "prod-int-kzt", qty: 1 }],
    });

    const worker = new workerMod.OutboxWorker({
      adapters: {
        bitrix24: bitrixMod.defaultBitrixAdapter,
        telegram: telegramMod.defaultTelegramAdapter,
      },
    });
    const stats = await worker.drainDue(10);

    assert.equal(stats.processed, 3);

    assert.equal(mockServer.state.bitrixLeads.length, 1);
    assert.equal(mockServer.state.bitrixLeads[0].fields.ORIGIN_ID, lead.id);
    assert.equal(mockServer.state.telegramMessages.length, 2);

    const tgDump = mockServer.state.telegramMessages.map((m) => m.text).join("\n");
    assert.match(tgDump, new RegExp(lead.id));
    assert.match(tgDump, new RegExp(order.id));

    const tasks = outboxMod.listOutboxTasks({});
    assert.equal(tasks.length, 3);
    assert.ok(tasks.every((t) => t.status === "delivered" && t.externalId !== null));
  });
});
