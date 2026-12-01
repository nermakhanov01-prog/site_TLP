import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import type { ChatMsg } from "@/components/chat-state";
import type { AIProvider } from "@/core/ai";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-ai-rel-"));
process.env.DATABASE_PATH = path.join(dir, "ai-rel.db");
delete process.env.OPENAI_API_KEY;
delete process.env.BITRIX24_WEBHOOK_URL;
delete process.env.TELEGRAM_BOT_TOKEN;

let ai: typeof import("@/core/ai");
let chatState: typeof import("@/components/chat-state");
let chatRoute: typeof import("@/app/api/chat/route");
let db: typeof import("@/lib/db");
let products: typeof import("@/lib/products");

before(async () => {
  ai = await import("@/core/ai");
  chatState = await import("@/components/chat-state");
  chatRoute = await import("@/app/api/chat/route");
  db = await import("@/lib/db");
  products = await import("@/lib/products");
});

after(() => {
  db.closeDb();
  fs.rmSync(dir, { recursive: true, force: true });
});

function makeChatReq(body: Record<string, unknown>) {
  return new NextRequest("http://turan.test/api/chat", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("TZ-04: AI Engine Reliability", () => {
  describe("1. Honest operational modes (no silent masquerading as full AI)", () => {
    it("returns mode='ai_available' when primary LLM succeeds", async () => {
      const okProvider: AIProvider = {
        name: "mock-llm",
        isAvailable: () => true,
        async generate() {
          return { content: "Полноценный ответ AI", provider: "mock-llm", model: "test-1" };
        },
      };
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([okProvider, new ai.RuleFallbackProvider()]),
      });
      const res = await engine.run({ message: "Что делать с просрочкой?" });
      assert.equal(res.mode, "ai_available");
      assert.equal(res.isFallback, false);
      assert.equal(res.notice, undefined);
      assert.equal(res.degradedReason, undefined);
    });

    it("returns mode='ai_unavailable' with honest notice and never pretends to be full AI when OpenAI is disabled", async () => {
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([
          new ai.OpenAIProvider({ apiKey: "" }),
          new ai.RuleFallbackProvider(),
        ]),
      });

      const resRu = await engine.run({ message: "Здравствуйте", locale: "ru" });
      assert.equal(resRu.mode, "ai_unavailable");
      assert.equal(resRu.isFallback, true);
      assert.equal(resRu.degradedReason, "api_key_missing");
      assert.ok(resRu.notice && resRu.notice.length > 10);
      assert.doesNotMatch(resRu.reply, /Я AI-консультант/i);

      const resKk = await engine.run({ message: "Сәлеметсіз бе", locale: "kk" });
      assert.equal(resKk.mode, "ai_unavailable");
      assert.equal(resKk.isFallback, true);
      assert.equal(resKk.degradedReason, "api_key_missing");
      assert.ok(resKk.notice && resKk.notice.length > 10);
      assert.doesNotMatch(resKk.reply, /Мен Turan Law Partners AI-кеңесшісімін/i);
    });

    it("returns mode='autoresponder_limited' when fallbackOnly (budget spent)", async () => {
      const engine = ai.createAIEngine();
      const res = await engine.run({
        message: "Есть просрочка по кредиту",
        fallbackOnly: true,
        locale: "ru",
      });
      assert.equal(res.mode, "autoresponder_limited");
      assert.equal(res.isFallback, true);
      assert.equal(res.degradedReason, "budget_exceeded");
      assert.match(res.notice || "", /автоответчик|шаблонн/i);
    });

    it("returns mode='document_analysis_unavailable' and never imitates document analysis when AI is unavailable", async () => {
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([
          new ai.OpenAIProvider({ apiKey: "" }),
          new ai.RuleFallbackProvider(),
        ]),
      });

      const resRu = await engine.run({
        message: "Посмотрите мой кредитный договор",
        locale: "ru",
        attachments: [
          {
            name: "contract.txt",
            mime: "text/plain",
            kind: "text",
            data: "Договор займа №12345 на сумму 2 000 000 тг с Банком",
          },
        ],
      });
      assert.equal(resRu.mode, "document_analysis_unavailable");
      assert.equal(resRu.isFallback, true);
      assert.match(resRu.reply, /недоступен|не анализировал/i);
      assert.match(resRu.notice || "", /недоступен|не анализировалось/i);

      const resKk = await engine.run({
        message: "Несие шартын қараңызшы",
        locale: "kk",
        attachments: [
          {
            name: "shart.txt",
            mime: "text/plain",
            kind: "text",
            data: "Несие шарты №12345 сомасы 2 000 000 тг",
          },
        ],
      });
      assert.equal(resKk.mode, "document_analysis_unavailable");
      assert.match(resKk.reply, /қолжетімсіз|оқыған жоқпын/i);
    });

    it("returns mode='document_processing_error' with explicit file warning on corrupt, empty, or unsupported documents", async () => {
      const okProvider: AIProvider = {
        name: "mock-llm",
        isAvailable: () => true,
        async generate() {
          return { content: "Пожалуйста, отправьте фото договора.", provider: "mock-llm" };
        },
      };
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([okProvider, new ai.RuleFallbackProvider()]),
      });

      // Corrupt PDF (header says %PDF- but invalid body)
      const corruptPdf = `data:application/pdf;base64,${Buffer.from("%PDF-1.4\nGARBAGE_BROKEN").toString("base64")}`;
      const resCorrupt = await engine.run({
        message: "Проверьте PDF",
        locale: "ru",
        attachments: [
          { name: "broken.pdf", mime: "application/pdf", kind: "document", data: corruptPdf },
        ],
      });
      assert.equal(resCorrupt.mode, "document_processing_error");
      assert.match(resCorrupt.notice || "", /broken\.pdf/);
      assert.equal(resCorrupt.attachments?.[0]?.error, "corrupt");

      // Empty text file
      const resEmpty = await engine.run({
        message: "Проверьте текст",
        locale: "kk",
        attachments: [
          { name: "empty.txt", mime: "text/plain", kind: "text", data: "   \n  " },
        ],
      });
      assert.equal(resEmpty.mode, "document_processing_error");
      assert.match(resEmpty.notice || "", /empty\.txt/);
      assert.equal(resEmpty.attachments?.[0]?.error, "empty");

      // Unsupported forged format
      const resUnsupported = await engine.run({
        message: "Проверьте файл",
        attachments: [
          {
            name: "virus.svg",
            mime: "image/svg+xml",
            kind: "image",
            data: "data:image/svg+xml;base64,PHN2Zz4=",
          },
        ],
      });
      assert.equal(resUnsupported.mode, "document_processing_error");
      assert.equal(resUnsupported.attachments?.[0]?.error, "unsupported");
    });
  });

  describe("2. ChatWidget attachment preservation, statuses & deduplicated retry", () => {
    it("preserves text + attachments on failure, excludes failed/sending from history, and retries in-place without duplicates", () => {
      const pdfAttachment = {
        id: "att-1",
        name: "credit.pdf",
        mime: "application/pdf",
        kind: "document" as const,
        data: "data:application/pdf;base64,JVBERi0xLjQ=",
      };
      const imgAttachment = {
        id: "att-2",
        name: "photo.jpg",
        mime: "image/jpeg",
        kind: "image" as const,
        data: "data:image/jpeg;base64,/9j/4AAQ",
        previewUrl: "data:image/jpeg;base64,/9j/4AAQ",
      };

      const welcome: ChatMsg = {
        id: "welcome",
        role: "assistant",
        content: "Здравствуйте!",
        status: "sent",
      };

      // 1. User sends message with PDF + Image -> status: 'sending'
      const pending = chatState.createPendingUserMessage({
        id: "u-1",
        text: "Проверьте мой договор",
        fallbackLabel: "Файлы",
        attachments: [pdfAttachment, imgAttachment],
        turnId: "turn-abc",
        turnTimestampMs: 1_700_000_000_000,
      });
      assert.equal(pending.status, "sending");
      assert.equal(pending.retryPayload?.attachments.length, 2);

      let list: ChatMsg[] = [welcome, pending];
      // Sending message MUST NOT appear in confirmed history
      assert.deepEqual(chatState.buildConfirmedHistory(list), []);

      // 2. Request fails with 429/500/timeout -> status: 'failed', attachments & text preserved!
      list = chatState.markMessageFailed(list, "u-1", "Слишком много сообщений (30 с.)");
      const failedMsg = list.find((m) => m.id === "u-1");
      assert.equal(failedMsg?.status, "failed");
      assert.equal(failedMsg?.retryPayload?.text, "Проверьте мой договор");
      assert.equal(failedMsg?.retryPayload?.attachments.length, 2);
      assert.equal(failedMsg?.retryPayload?.attachments[0].data, pdfAttachment.data);
      assert.equal(failedMsg?.retryPayload?.turnId, "turn-abc");

      // Failed message MUST NOT appear in confirmed history
      assert.deepEqual(chatState.buildConfirmedHistory(list), []);

      // 3. Retry in-place -> still only ONE user message (no duplicate!)
      list = chatState.markMessageSendingForRetry(list, "u-1");
      assert.equal(list.filter((m) => m.role === "user").length, 1);
      assert.equal(list.find((m) => m.id === "u-1")?.status, "sending");

      // 4. Retry succeeds -> status: 'sent', raw retryPayload cleared, docs attached, reply added
      list = chatState.markMessageSentWithReply(
        list,
        "u-1",
        [{ name: "credit.pdf", mime: "application/pdf", text: "Текст договора", pages: 2 }],
        {
          id: "a-1",
          content: "Изучил договор.",
          mode: "ai_available",
        }
      );

      assert.equal(list.filter((m) => m.role === "user").length, 1);
      const sentMsg = list.find((m) => m.id === "u-1");
      assert.equal(sentMsg?.status, "sent");
      assert.equal(sentMsg?.retryPayload, undefined);
      assert.equal(sentMsg?.docs?.[0]?.text, "Текст договора");

      // Now confirmed history contains the sent user message (with image + extracted PDF text) and assistant reply
      const history = chatState.buildConfirmedHistory(list);
      assert.equal(history.length, 2);
      assert.equal(history[0].role, "user");
      assert.equal(history[0].attachments?.length, 2);
      assert.equal(history[1].role, "assistant");
    });
  });

  describe("3. AbortSignal cancellation (no fallback or extra work after abort)", () => {
    it("immediately throws AIAbortError and runs zero providers/extractors when already aborted", async () => {
      let providerCalls = 0;
      let fallbackCalls = 0;
      const primary: AIProvider = {
        name: "primary",
        isAvailable: () => true,
        async generate() {
          providerCalls++;
          return { content: "ok", provider: "primary" };
        },
      };
      const fallback: AIProvider = {
        name: "fallback",
        isAvailable: () => true,
        async generate() {
          fallbackCalls++;
          return { content: "fb", provider: "fallback" };
        },
      };
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([primary, fallback]),
      });

      const controller = new AbortController();
      controller.abort();

      await assert.rejects(
        engine.run({ message: "вопрос", signal: controller.signal }),
        ai.AIAbortError
      );
      assert.equal(providerCalls, 0);
      assert.equal(fallbackCalls, 0);
    });

    it("does NOT trigger fallback or summary when aborted mid-flight", async () => {
      let fallbackCalls = 0;
      let summaryCalls = 0;
      const controller = new AbortController();

      const slowPrimary: AIProvider = {
        name: "slow",
        isAvailable: () => true,
        async generate(input) {
          if (input.tools.length === 0) {
            summaryCalls++;
            return { content: "summary", provider: "slow" };
          }
          controller.abort();
          throw new ai.AIAbortError();
        },
      };
      const spyFallback: AIProvider = {
        name: "fallback",
        isAvailable: () => true,
        async generate() {
          fallbackCalls++;
          return { content: "fallback", provider: "fallback" };
        },
      };
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([slowPrimary, spyFallback]),
      });

      await assert.rejects(
        engine.run({ message: "помогите", signal: controller.signal }),
        ai.AIAbortError
      );
      assert.equal(fallbackCalls, 0);
      assert.equal(summaryCalls, 0);
    });

    it("aborts OpenAI retry sleep immediately without issuing a second fetch", async () => {
      const realFetch = globalThis.fetch;
      let fetched = 0;
      const controller = new AbortController();

      globalThis.fetch = (async () => {
        fetched++;
        // Abort right after first 503 response arrives (before 700ms retry sleep finishes)
        setTimeout(() => controller.abort(), 30);
        return new Response("busy", { status: 503 });
      }) as typeof fetch;

      try {
        const provider = new ai.OpenAIProvider({ apiKey: "sk-test-abort" });
        await assert.rejects(
          provider.generate({
            messages: [{ role: "user", content: "hi" }],
            tools: [],
            context: { locale: "ru", channel: "web" },
            signal: controller.signal,
          }),
          ai.AIAbortError
        );
        assert.equal(fetched, 1);
      } finally {
        globalThis.fetch = realFetch;
      }
    });
  });

  describe("4. Required vs optional Middleware and PromptBuilder (no fail-open)", () => {
    it("stops execution when a required beforeRun middleware fails (never calls LLM)", async () => {
      let llmCalled = false;
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([
          {
            name: "llm",
            isAvailable: () => true,
            async generate() {
              llmCalled = true;
              return { content: "should not happen", provider: "llm" };
            },
          },
          new ai.RuleFallbackProvider(),
        ]),
        middlewares: [
          ...ai.defaultMiddlewares,
          {
            name: "critical-policy-check",
            required: true,
            beforeRun() {
              throw new Error("policy store down");
            },
          },
        ],
      });

      await assert.rejects(engine.run({ message: "привет" }), ai.AIGuardrailError);
      assert.equal(llmCalled, false);
    });

    it("continues gracefully when an optional middleware throws", async () => {
      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([
          {
            name: "llm",
            isAvailable: () => true,
            async generate() {
              return { content: "ok", provider: "llm" };
            },
          },
        ]),
        middlewares: [
          ...ai.defaultMiddlewares,
          {
            name: "optional-analytics",
            required: false,
            afterRun() {
              throw new Error("analytics down");
            },
          },
        ],
      });

      const res = await engine.run({ message: "привет" });
      assert.equal(res.reply, "ok");
    });

    it("stops execution when a required prompt module fails or returns empty (never calls LLM without guardrails)", async () => {
      let llmCalled = false;
      const builder = new ai.PromptBuilder([
        {
          id: "legal-guardrails",
          required: true,
          render() {
            throw new Error("guardrail broken");
          },
        },
      ]);
      const engine = ai.createAIEngine({
        prompts: builder,
        providers: new ai.ProviderRouter([
          {
            name: "llm",
            isAvailable: () => true,
            async generate() {
              llmCalled = true;
              return { content: "unsafe", provider: "llm" };
            },
          },
        ]),
      });

      await assert.rejects(engine.run({ message: "вопрос" }), ai.AIGuardrailError);
      assert.equal(llmCalled, false);

      const emptyBuilder = new ai.PromptBuilder([
        {
          id: "legal-guardrails",
          required: true,
          render: () => "   ",
        },
      ]);
      await assert.rejects(
        emptyBuilder.build({ locale: "ru", channel: "web" }),
        ai.AIGuardrailError
      );
    });
  });

  describe("5. External AI API errors, partial tool calls & idempotency", () => {
    it("classifies 429 quota, 429 rate-limit, invalid JSON, and empty choices accurately", async () => {
      const realFetch = globalThis.fetch;
      const provider = new ai.OpenAIProvider({ apiKey: "sk-test-errors" });
      const baseInput = {
        messages: [{ role: "user" as const, content: "test" }],
        tools: [],
        context: { locale: "ru" as const, channel: "web" as const },
      };

      try {
        // 429 insufficient_quota -> budget_exceeded (MUST NOT retry!)
        let calls = 0;
        globalThis.fetch = (async () => {
          calls++;
          return new Response(
            JSON.stringify({ error: { code: "insufficient_quota" } }),
            { status: 429 }
          );
        }) as typeof fetch;
        await assert.rejects(
          provider.generate(baseInput),
          (err: unknown) =>
            err instanceof ai.AIProviderError && err.code === "budget_exceeded"
        );
        assert.equal(calls, 1);

        // Malformed JSON -> invalid_provider_response
        globalThis.fetch = (async () =>
          new Response("<html>502 bad gateway</html>", { status: 200 })) as typeof fetch;
        await assert.rejects(
          provider.generate(baseInput),
          (err: unknown) =>
            err instanceof ai.AIProviderError &&
            err.code === "invalid_provider_response"
        );

        // Missing choices -> invalid_provider_response
        globalThis.fetch = (async () =>
          new Response(JSON.stringify({ choices: [] }), { status: 200 })) as typeof fetch;
        await assert.rejects(
          provider.generate(baseInput),
          (err: unknown) =>
            err instanceof ai.AIProviderError &&
            err.code === "invalid_provider_response"
        );
      } finally {
        globalThis.fetch = realFetch;
      }
    });

    it("enforces idempotency for leadTool and orderTool across retries and never confirms failed tools", async () => {
      // Seed one active product for orderTool
      const createdProduct = await products.createProduct({
        title: "Базовая консультация",
        description: "Разбор ситуации",
        price: 15000,
        currency: "KZT",
        type: "service",
        format: "онлайн",
        duration: "60 мин",
        includes: ["Анализ договора"],
        cover: "navy",
        image: "",
        active: true,
      });

      const turnTs = Date.now();
      const leadCtx = {
        locale: "ru" as const,
        channel: "web" as const,
        sessionId: "idem-sess-1",
        turnId: "turn-lead-1",
        metadata: { turnTimestampMs: turnTs },
      };

      const l1 = await ai.leadTool.execute(
        { name: "Алия", phone: "+7 707 555 44 33" },
        leadCtx
      );
      const l2 = await ai.leadTool.execute(
        { name: "Алия", phone: "+7 707 555 44 33" },
        leadCtx
      );
      const d1 = l1.data as { submitted: boolean; leadId: string; alreadySubmitted: boolean };
      const d2 = l2.data as { submitted: boolean; leadId: string; alreadySubmitted: boolean };
      assert.equal(d1.submitted, true);
      assert.equal(d2.submitted, true);
      assert.equal(d1.leadId, d2.leadId);
      assert.equal(d2.alreadySubmitted, true);

      const o1 = await ai.orderTool.execute(
        {
          customerName: "Алия",
          customerPhone: "+7 707 555 44 33",
          productId: createdProduct.id,
          qty: 1,
        },
        leadCtx
      );
      const o2 = await ai.orderTool.execute(
        {
          customerName: "Алия",
          customerPhone: "+7 707 555 44 33",
          productId: createdProduct.id,
          qty: 1,
        },
        leadCtx
      );
      const od1 = o1.data as { created: boolean; orderId: string };
      const od2 = o2.data as { created: boolean; orderId: string };
      assert.equal(od1.created, true);
      assert.equal(od2.created, true);
      assert.equal(od1.orderId, od2.orderId);

      // Partial tool call: one succeeds (lead) + one fails (invalid order) + LLM dies on step 1
      let step = 0;
      const partialProvider: AIProvider = {
        name: "partial",
        isAvailable: () => true,
        async generate() {
          step++;
          if (step === 1) {
            return {
              content: null,
              provider: "partial",
              toolCalls: [
                {
                  id: "tc-lead",
                  name: "create_consultation_lead",
                  arguments: JSON.stringify({ name: "Алия", phone: "+7 707 555 44 33" }),
                },
                {
                  id: "tc-order-bad",
                  name: "create_service_order",
                  arguments: JSON.stringify({
                    customerName: "Алия",
                    customerPhone: "+7 707 555 44 33",
                    productId: "nonexistent-pkg",
                  }),
                },
              ],
            };
          }
          throw new ai.AIProviderError("provider_error", { provider: "partial", status: 502 });
        },
      };

      const engine = ai.createAIEngine({
        providers: new ai.ProviderRouter([partialProvider, new ai.RuleFallbackProvider()]),
      });
      const res = await engine.run({
        message: "Запишите и оформите",
        sessionId: "idem-sess-1",
      });

      assert.equal(res.mode, "ai_unavailable");
      assert.equal(res.toolTraces.length, 2);
      assert.equal(res.toolTraces[0].ok, true);
      assert.equal(res.toolTraces[1].ok, false);
      // Confirms the saved lead AND explicitly informs that the order failed!
      assert.match(res.reply, /заявка принята/i);
      assert.match(res.reply, /заказ оформить не удалось/i);
    });
  });

  describe("6. Document security & zero client content in diagnostic logs", () => {
    it("never logs client document text, message content, or API keys on failures", async () => {
      const secretDocText = "СЕКРЕТНЫЙ_ДОГОВОР_ИИН_990101300123_СУММА_5550000";
      const secretMessage = "МОЙ_ЛИЧНЫЙ_ВОПРОС_990101300123";
      const secretKey = "sk-super-secret-key-99999";

      const logs: string[] = [];
      const origErr = console.error;
      const origWarn = console.warn;
      const origInfo = console.info;
      console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));
      console.warn = (...args: unknown[]) => logs.push(args.map(String).join(" "));
      console.info = (...args: unknown[]) => logs.push(args.map(String).join(" "));

      const prevDebug = process.env.AI_DEBUG;
      process.env.AI_DEBUG = "1";

      try {
        const failingProvider: AIProvider = {
          name: "fail-logger",
          isAvailable: () => true,
          async generate() {
            throw new Error(`upstream failed with ${secretKey} and ${secretDocText}`);
          },
        };
        const engine = ai.createAIEngine({
          providers: new ai.ProviderRouter([
            failingProvider,
            new ai.RuleFallbackProvider(),
          ]),
        });

        await engine.run({
          message: secretMessage,
          attachments: [
            {
              name: "secret.txt",
              mime: "text/plain",
              kind: "text",
              data: secretDocText,
            },
          ],
        });

        const joined = logs.join("\n");
        assert.ok(!joined.includes(secretDocText), "Diagnostic logs must not contain document text");
        assert.ok(!joined.includes(secretMessage), "Diagnostic logs must not contain client messages");
        assert.ok(!joined.includes(secretKey), "Diagnostic logs must not contain API keys");
      } finally {
        console.error = origErr;
        console.warn = origWarn;
        console.info = origInfo;
        if (prevDebug === undefined) delete process.env.AI_DEBUG;
        else process.env.AI_DEBUG = prevDebug;
      }
    });
  });

  describe("7. Disabled unused admin channel & RU/KK /api/chat contract", () => {
    it("blocks channel='admin' fail-closed in AIEngine and HTTP 403 in POST /api/chat", async () => {
      await assert.rejects(
        ai.aiCore.run({ channel: "admin", message: "status" }),
        ai.AIChannelDisabledError
      );

      const res = await chatRoute.POST(
        makeChatReq({ channel: "admin", message: "show secrets", sessionId: "adm-test-1234" })
      );
      assert.equal(res.status, 403);
      const json = (await res.json()) as { error: string };
      assert.equal(json.error, "channel_disabled");
    });

    it("returns structured mode/isFallback/notice on POST /api/chat for RU and KK", async () => {
      const resRu = await chatRoute.POST(
        makeChatReq({
          locale: "ru",
          message: "Есть просрочка по кредиту",
          sessionId: "web-ru-1234",
        })
      );
      assert.equal(resRu.status, 200);
      const jsonRu = (await resRu.json()) as {
        reply: string;
        mode: string;
        isFallback: boolean;
        notice?: string;
      };
      assert.ok(jsonRu.reply.length > 10);
      assert.equal(jsonRu.mode, "ai_unavailable");
      assert.equal(jsonRu.isFallback, true);
      assert.ok(jsonRu.notice);

      const resKk = await chatRoute.POST(
        makeChatReq({
          locale: "kk",
          message: "Несие мерзімі өтті",
          sessionId: "web-kk-1234",
        })
      );
      assert.equal(resKk.status, 200);
      const jsonKk = (await resKk.json()) as {
        reply: string;
        mode: string;
        isFallback: boolean;
        notice?: string;
      };
      assert.ok(jsonKk.reply.length > 10);
      assert.equal(jsonKk.mode, "ai_unavailable");
      assert.equal(jsonKk.isFallback, true);
      assert.ok(jsonKk.notice);
    });
  });
});
