import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildConfirmedHistory,
  createPendingUserMessage,
  markMessageFailed,
  markMessageSendingForRetry,
  markMessageSentWithReply,
} from "@/components/chat-state";
import { clipText, normalizeText, withTimeout } from "@/core/ai/documents/text";
import { assertSafeZip, isZip } from "@/core/ai/documents/zip";
import { getPdfDictionary } from "@/core/pdf/dictionary";
import {
  buildPdfFilename,
  formatPdfDate,
  formatPdfMoney,
  hasMixedCurrencies as pdfHasMixedCurrencies,
} from "@/core/pdf/formatters";
import { assertSafeUserText, validatePdfGenerateRequest } from "@/core/pdf/validation";
import {
  createInitialResourceState,
  formatErrorWithRequestId,
  localizedStatusMessage,
  parseApiErrorResponse,
  parseNetworkError,
  parseRetryAfterHeaderSec,
  reduceResourceError,
  reduceResourceSuccess,
} from "@/lib/api/client";
import { ApiError, toApiError } from "@/lib/api/errors";
import {
  currencySymbol,
  formatDisplayPrice,
  formatMinorCurrency,
  groupMonetaryLinesByCurrency,
  hasMixedCurrencies,
  normalizeCurrencyCode,
  parseSupportedCurrency,
  sumMonetaryLines,
  sumSingleCurrencyLines,
} from "@/lib/currency";
import { generateSecureId, isValidIdempotencyKey } from "@/lib/id";
import {
  inspectIntegrationsConfig,
  parseBitrixWebhookUrls,
  parseRetryAfterMs,
  sanitizeIntegrationError,
} from "@/lib/integrations/sanitize";
import {
  getBusinessPhoneErrorMessage,
  getKzPhoneErrorMessage,
  isValidBusinessPhone,
  isValidKzMobilePhone,
  isValidKzPhone,
  normalizePhoneKey,
  toWhatsAppPhone,
} from "@/lib/phone";
import { formatPrice, normalizeIncludes, validateProductImageUrl } from "@/lib/product-utils";
import { buildSyntheticZipBombBuffer, buildValidDocxBuffer } from "../helpers/fixtures";

describe("Unit: Currency & Monetary Precision (BigInt)", () => {
  it("normalizes aliases and parses supported currencies strictly", () => {
    assert.equal(normalizeCurrencyCode("₸"), "KZT");
    assert.equal(normalizeCurrencyCode("тенге"), "KZT");
    assert.equal(normalizeCurrencyCode("usd"), "USD");
    assert.equal(normalizeCurrencyCode("$"), "USD");
    assert.equal(normalizeCurrencyCode("RUR"), "RUB");
    assert.equal(normalizeCurrencyCode("₽"), "RUB");
    assert.equal(normalizeCurrencyCode("unknown"), "KZT");

    assert.equal(parseSupportedCurrency("KZT"), "₸");
    assert.equal(parseSupportedCurrency("USD"), "$");
    assert.equal(parseSupportedCurrency("₽"), "₽");
    assert.equal(parseSupportedCurrency("EUR"), null);
    assert.equal(parseSupportedCurrency(123), null);
    assert.equal(currencySymbol("USD"), "$");
  });

  it("accumulates single and grouped currencies with exact BigInt math and blocks silent mixing", () => {
    const single = sumSingleCurrencyLines([
      { price: 19.99, qty: 3, currency: "$" },
      { price: 0.03, qty: 1, currency: "USD" },
    ]);
    assert.equal(single.totalMinor, 6000);
    assert.equal(single.total, 60);
    assert.equal(single.code, "USD");

    assert.throws(
      () =>
        sumSingleCurrencyLines([
          { price: 1000, qty: 1, currency: "₸" },
          { price: 10, qty: 1, currency: "$" },
        ]),
      /mixed_currency/
    );

    assert.equal(hasMixedCurrencies([{ currency: "₸" }, { currency: "$" }]), true);
    assert.equal(hasMixedCurrencies([{ currency: "₸" }, { currency: "KZT" }]), false);

    const grouped = groupMonetaryLinesByCurrency([
      { price: 500, qty: 2, currency: "₸" },
      { price: 15, qty: 2, currency: "$" },
      { price: 2500, qty: 1, currency: "₽" },
      { price: 100, qty: 1, currency: "KZT" },
    ]);
    assert.deepEqual(
      grouped.map((g) => ({ code: g.currency, total: g.total })),
      [
        { code: "KZT", total: 1100 },
        { code: "USD", total: 30 },
        { code: "RUB", total: 2500 },
      ]
    );

    const mixedSummary = sumMonetaryLines([
      { price: 1000, qty: 1, currency: "₸" },
      { price: 10, qty: 1, currency: "$" },
    ]);
    assert.equal(mixedSummary.mixed, true);
    assert.equal(mixedSummary.total, 0);
    assert.equal(mixedSummary.byCurrency.length, 2);

    assert.match(formatMinorCurrency(12345, "USD"), /123,45 \$/);
    assert.match(formatDisplayPrice(5000, "₸"), /5[\s\u00a0]000 ₸/);
  });
});

describe("Unit: Phone Validation & Normalization (RU/KK)", () => {
  it("distinguishes KZ mobile/landline, foreign numbers, and business E.164", () => {
    assert.equal(normalizePhoneKey("+7 (701) 555-44-33"), "77015554433");
    assert.equal(normalizePhoneKey("8 727 300 00 00"), "77273000000");

    assert.equal(isValidKzPhone("+7 707 123 45 67"), true);
    assert.equal(isValidKzPhone("+7 727 300 00 00"), true);
    assert.equal(isValidKzMobilePhone("+7 707 123 45 67"), true);
    assert.equal(isValidKzMobilePhone("+7 727 300 00 00"), false);
    assert.equal(isValidKzPhone("+7 495 123 45 67"), false);
    assert.equal(isValidKzPhone("abc+77071234567"), false);

    assert.equal(isValidBusinessPhone("+1 212 555 0199"), true);
    assert.equal(isValidBusinessPhone("1-----"), false);
    assert.equal(toWhatsAppPhone("8 (701) 111-22-33"), "77011112233");
    assert.equal(toWhatsAppPhone("invalid"), null);

    assert.ok(getKzPhoneErrorMessage("ru").includes("+7 7XX XXX XX XX"));
    assert.ok(getKzPhoneErrorMessage("kk").includes("+7 7XX XXX XX XX"));
    assert.ok(getBusinessPhoneErrorMessage("ru").includes("7"));
    assert.ok(getBusinessPhoneErrorMessage("kk").includes("7"));
  });
});

describe("Unit: Secure IDs, Product Utils, & Frontend API Client State", () => {
  it("generates CSPRNG IDs and validates idempotency keys", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i += 1) {
      const id = generateSecureId("qa-");
      assert.ok(isValidIdempotencyKey(id));
      seen.add(id);
    }
    assert.equal(seen.size, 50);
    assert.equal(isValidIdempotencyKey("ab"), false);
    assert.equal(isValidIdempotencyKey("bad space key"), false);
    assert.equal(isValidIdempotencyKey(null), false);
  });

  it("validates product image URLs and normalizes includes lists", () => {
    assert.equal(validateProductImageUrl("/images/card.png"), "/images/card.png");
    assert.equal(validateProductImageUrl("https://cdn.turan.kz/a.webp"), "https://cdn.turan.kz/a.webp");
    assert.equal(validateProductImageUrl("javascript:alert(1)"), null);
    assert.equal(validateProductImageUrl("http://insecure.test/a.png"), null);
    assert.equal(validateProductImageUrl("/../secret"), null);
    assert.deepEqual(normalizeIncludes([" a ", "", "b", "a"]), ["a", "b", "a"]);
    assert.match(formatPrice(10000, "₸"), /10[\s\u00a0]000 ₸/);
  });

  it("manages UI resource states cleanly without turning errors into empty state", async () => {
    const init = createInitialResourceState<string[]>([]);
    assert.equal(init.status, "loading");
    assert.equal(init.loadedOnce, false);

    const parsed429 = await parseApiErrorResponse(
      new Response(JSON.stringify({ error: "rate_limited", retryAfterSec: 12 }), {
        status: 429,
        headers: { "retry-after": "15", "x-request-id": "req_1" },
      }),
      "kk"
    );
    assert.equal(parsed429.status, 429);
    assert.equal(parsed429.retryAfterSec, 12);
    assert.match(parsed429.message, /12/);
    assert.equal(parseRetryAfterHeaderSec("15", undefined), 15);

    const errBeforeLoad = reduceResourceError(init, parsed429);
    assert.equal(errBeforeLoad.status, "error");

    const loaded = reduceResourceSuccess(["item-1"], false);
    assert.equal(loaded.status, "success");
    const staleAfterErr = reduceResourceError(loaded, parsed429);
    assert.equal(staleAfterErr.status, "stale");
    assert.deepEqual(staleAfterErr.data, ["item-1"]);

    const netErr = parseNetworkError(new DOMException("Aborted", "AbortError"), "ru");
    assert.equal(netErr.status, 504);
    assert.equal(netErr.isNetworkError, true);
    assert.equal(
      formatErrorWithRequestId({ message: "Ошибка", requestId: "req_abc" }),
      "Ошибка (код: req_abc)"
    );
    assert.ok(localizedStatusMessage(401, "kk").length > 5);
    assert.equal(
      parseRetryAfterHeaderSec(new Date(Date.now() + 10_000).toUTCString())! >= 8,
      true
    );

    const mapped = toApiError(new Error("unhandled db crash"));
    assert.ok(mapped instanceof ApiError);
    assert.equal(mapped.status, 500);
    assert.doesNotMatch(mapped.publicMessage, /unhandled db crash/);
  });
});

describe("Unit: Sanitizer, PDF Validation & ZIP/Document Guards", () => {
  it("redacts secrets/PII from integration errors and parses Retry-After & Bitrix URLs", () => {
    const dirty =
      "Failed https://portal.bitrix24.kz/rest/7/SUPER_SECRET/crm.lead.add.json token bot123456789:SECRET_TOKEN_XYZ Bearer sk-testsecretkey12345 phone +7 701 555 44 33";
    const clean = sanitizeIntegrationError(dirty);
    assert.ok(!clean.includes("SUPER_SECRET"));
    assert.ok(!clean.includes("SECRET_TOKEN_XYZ"));
    assert.ok(!clean.includes("sk-testsecretkey12345"));
    assert.ok(!clean.includes("555"));

    assert.equal(parseRetryAfterMs("7"), 7000);
    assert.equal(parseRetryAfterMs(null, 3), 3000);

    const badBitrix = parseBitrixWebhookUrls("http://evil.example/rest/1/abc");
    assert.equal(badBitrix.ok, false);
    const goodBitrix = parseBitrixWebhookUrls("https://corp.bitrix24.kz/rest/1/abc");
    assert.equal(goodBitrix.ok, true);
    if (goodBitrix.ok) {
      assert.match(goodBitrix.addUrl, /crm\.lead\.add\.json$/);
      assert.match(goodBitrix.listUrl || "", /crm\.lead\.list\.json$/);
    }
    const cfg = inspectIntegrationsConfig();
    assert.equal(cfg.bitrix24.configured, false);
  });

  it("enforces PDF request schemas, XSS/URL blocking, RU/KK dictionaries & safe filenames", () => {
    assert.throws(
      () => assertSafeUserText("<script>alert(1)</script>", "comment", 200),
      /HTML/
    );
    assert.throws(
      () => assertSafeUserText("See https://evil.test", "comment", 200),
      /URL/
    );
    assert.equal(assertSafeUserText("x < y и z > w", "comment", 200), "x < y и z > w");

    assert.throws(
      () =>
        validatePdfGenerateRequest({
          templateId: "constructor",
          source: { type: "order", id: "o1" },
        }),
      /не поддерживается/
    );
    assert.throws(
      () =>
        validatePdfGenerateRequest({
          templateId: "quote",
          source: { type: "products", items: [{ productId: "p1", qty: "2" }] },
        }),
      /Количество/
    );

    const validated = validatePdfGenerateRequest({
      templateId: "quote",
      source: { type: "products", items: [{ productId: "p-1", qty: 2 }] },
      options: { locale: "kk", showPrices: false, showTotal: true },
    });
    assert.equal(validated.options.showTotal, false);
    assert.equal(validated.options.locale, "kk");

    assert.equal(getPdfDictionary("kk").invoice.title, "Төлемге арналған шот");
    assert.equal(getPdfDictionary("ru").invoice.title, "Счёт на оплату");
    assert.match(buildPdfFilename("order", { entityId: "o1" }), /^Turan_Order_o1\.pdf$/);
    assert.match(formatPdfDate("2026-11-30T10:00:00Z", "ru"), /30\.11\.2026/);
    assert.match(formatPdfMoney(15000, "KZT"), /15[\s\u00a0]000 ₸/);
    assert.equal(pdfHasMixedCurrencies([{ currency: "KZT" }, { currency: "USD" }]), true);
  });

  it("blocks ZIP bombs and validates real DOCX ZIP & text helpers", async () => {
    const validDocx = buildValidDocxBuffer(["Проверка текста документа"]);
    assert.equal(isZip(validDocx), true);
    assertSafeZip(validDocx);

    const sizeBomb = buildSyntheticZipBombBuffer({
      declaredUncompressedBytes: 60 * 1024 * 1024,
    });
    assert.throws(() => assertSafeZip(sizeBomb), /too_large/);

    const zip64Bomb = buildSyntheticZipBombBuffer({ zip64: true });
    assert.throws(() => assertSafeZip(zip64Bomb), /unsupported/);

    const entryBomb = buildSyntheticZipBombBuffer({ entries: 3000 });
    assert.throws(() => assertSafeZip(entryBomb), /too_large/);

    assert.throws(() => assertSafeZip(Buffer.from("not a zip")), /corrupt/);

    assert.equal(normalizeText("a\u0000  b\n\n\n\nc "), "a b\n\nc");
    assert.deepEqual(clipText("abcdef", 4), { text: "abcd", truncated: true });

    await assert.rejects(
      () => withTimeout(new Promise(() => {}), 20),
      /timeout/
    );
  });

  it("preserves attachments on failed chat turn and excludes failed turns from LLM history", () => {
    const pending = createPendingUserMessage({
      id: "u1",
      text: "Проверьте договор",
      fallbackLabel: "Файлы",
      attachments: [
        {
          id: "f1",
          name: "doc.pdf",
          mime: "application/pdf",
          kind: "document",
          data: "data:application/pdf;base64,AAA",
        },
      ],
      turnId: "t1",
      turnTimestampMs: 1000,
    });

    const failed = markMessageFailed([pending], "u1", "Сеть недоступна");
    assert.equal(failed[0].status, "failed");
    assert.equal(failed[0].retryPayload?.attachments.length, 1);
    assert.equal(buildConfirmedHistory(failed).length, 0);

    const retrying = markMessageSendingForRetry(failed, "u1");
    assert.equal(retrying[0].status, "sending");

    const sent = markMessageSentWithReply(
      retrying,
      "u1",
      [{ name: "doc.pdf", mime: "application/pdf", text: "Текст договора" }],
      { id: "a1", content: "Ответ AI", mode: "ai_available" }
    );
    assert.equal(sent.length, 2);
    assert.equal(sent[0].retryPayload, undefined);
    const history = buildConfirmedHistory(sent);
    assert.equal(history.length, 2);
    assert.equal(history[0].attachments?.[0]?.data, "Текст договора");
  });
});
