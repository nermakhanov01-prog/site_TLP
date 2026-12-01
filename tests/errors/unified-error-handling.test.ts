import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { PdfError } from "@/core/pdf/errors";
import {
  ADMIN_COOKIE,
  createAdminSession,
} from "@/lib/admin-auth";
import {
  createInitialResourceState,
  formatErrorWithRequestId,
  parseApiErrorResponse,
  parseNetworkError,
  parseRetryAfterHeaderSec,
  reduceResourceError,
  reduceResourceSuccess,
} from "@/lib/api/client";
import { ApiError, toApiError } from "@/lib/api/errors";
import { apiErrorResponse, runApiRoute } from "@/lib/api/handler";
import { closeDb } from "@/lib/db";
import { updateCompanySettings } from "@/lib/invoices/company";
import { runInvoiceRoute } from "@/lib/invoices/http";
import { issueInvoice } from "@/lib/invoices/issue";
import {
  cancelInvoice,
  countInvoicesByOrder,
  countInvoicesDetailedByOrder,
  createDraftsFromOrder,
} from "@/lib/invoices/repository";
import { createOrder } from "@/lib/orders";
import { createProduct, getProducts } from "@/lib/products";
import { GET as invoiceCountsGet } from "@/app/api/invoices/counts/route";
import { POST as leadPost } from "@/app/api/lead/route";
import { DELETE as orderDelete } from "@/app/api/orders/[id]/route";
import { GET as ordersGet } from "@/app/api/orders/route";
import { DELETE as productDelete } from "@/app/api/products/[id]/route";

const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "turan-unified-errors-"));
const TEST_DB = path.join(TMP_DIR, "test.db");

function makeReq(
  url: string,
  init: RequestInit & { cookie?: string; origin?: string } = {}
): NextRequest {
  const headers = new Headers(init.headers);
  if (!headers.has("host")) headers.set("host", new URL(url).host);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.origin) headers.set("origin", init.origin);
  return new NextRequest(url, {
    method: init.method ?? "GET",
    headers,
    body: init.body,
  });
}

describe("TZ-03: Unified Error Handling (Backend, PDF, Orders/Invoices, Frontend State)", () => {
  let adminCookie = "";
  const prevDb = process.env.DATABASE_PATH;
  const prevPassword = process.env.ADMIN_PASSWORD;

  before(async () => {
    process.env.DATABASE_PATH = TEST_DB;
    process.env.ADMIN_PASSWORD = "test-admin-password-strong-123";
    closeDb();

    // Ensure DB exists & apply security + invoices migrations on isolated temp DB
    await getProducts();
    execFileSync(process.execPath, ["scripts/migrate-security.mjs", "--apply"], {
      env: { ...process.env, DATABASE_PATH: TEST_DB },
      stdio: "pipe",
    });
    execFileSync(process.execPath, ["scripts/migrate-invoices.mjs", "--apply"], {
      env: { ...process.env, DATABASE_PATH: TEST_DB },
      stdio: "pipe",
    });
    closeDb();

    const session = createAdminSession({
      ipAddress: "127.0.0.1",
      userAgent: "test-suite",
    });
    adminCookie = `${ADMIN_COOKIE}=${session.token}`;
  });

  after(() => {
    closeDb();
    if (prevDb === undefined) delete process.env.DATABASE_PATH;
    else process.env.DATABASE_PATH = prevDb;
    if (prevPassword === undefined) delete process.env.ADMIN_PASSWORD;
    else process.env.ADMIN_PASSWORD = prevPassword;
    fs.rmSync(TMP_DIR, { recursive: true, force: true });
  });

  it("maps every required HTTP status (400, 401, 403, 404, 409, 422, 429, 500, 502, 503, 504) to a unified safe contract without stack traces", async () => {
    const cases: Array<{
      status: number;
      code: string;
      retryable: boolean;
      retryAfterSec?: number;
      fieldErrors?: Record<string, string>;
    }> = [
      { status: 400, code: "invalid_request", retryable: false },
      { status: 401, code: "unauthorized", retryable: false },
      { status: 403, code: "forbidden", retryable: false },
      { status: 404, code: "not_found", retryable: false },
      { status: 409, code: "conflict", retryable: false },
      {
        status: 422,
        code: "validation_failed",
        retryable: false,
        fieldErrors: { phone: "Неверный формат" },
      },
      { status: 429, code: "rate_limited", retryable: true, retryAfterSec: 45 },
      { status: 500, code: "internal", retryable: true },
      { status: 502, code: "bad_gateway", retryable: true },
      { status: 503, code: "service_unavailable", retryable: true, retryAfterSec: 5 },
      { status: 504, code: "gateway_timeout", retryable: true },
    ];

    for (const c of cases) {
      const res = await runApiRoute(
        makeReq("http://localhost:3000/api/test-status"),
        { routeName: "test/status" },
        async () => {
          throw new ApiError(c.code, c.status, `Message for ${c.status}`, {
            retryAfterSec: c.retryAfterSec,
            fieldErrors: c.fieldErrors,
          });
        }
      );

      assert.equal(res.status, c.status, `Expected HTTP ${c.status}`);
      const headerReqId = res.headers.get("X-Request-Id");
      assert.ok(headerReqId?.startsWith("req_"), "X-Request-Id header must exist");

      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.error, c.code);
      assert.equal(typeof body.message, "string");
      assert.equal(body.requestId, headerReqId);
      assert.equal(body.retryable, c.retryable);
      assert.equal("stack" in body, false, "Must never expose stack trace");

      if (c.retryAfterSec) {
        assert.equal(res.headers.get("Retry-After"), String(c.retryAfterSec));
        assert.equal(body.retryAfterSec, c.retryAfterSec);
      }
      if (c.fieldErrors) {
        assert.deepEqual(body.fieldErrors, c.fieldErrors);
      }
    }
  });

  it("never leaks internal error messages or stack traces on unexpected Error throws", async () => {
    const res = await runApiRoute(
      makeReq("http://localhost:3000/api/test-crash"),
      { routeName: "test/crash" },
      async () => {
        throw new Error(
          "SQLITE_ERROR: secret table details /Users/a/Desktop/secret.sql"
        );
      }
    );

    assert.equal(res.status, 500);
    const text = await res.text();
    assert.equal(text.includes("SQLITE_ERROR"), false);
    assert.equal(text.includes("secret.sql"), false);
    assert.equal(text.includes("at "), false);

    const body = JSON.parse(text) as Record<string, unknown>;
    assert.equal(body.error, "internal");
    assert.equal(body.retryable, true);
    assert.ok(typeof body.requestId === "string" && body.requestId.startsWith("req_"));
  });

  it("maps SQLite BUSY/LOCKED errors to 503 retryable and upstream timeout errors to 504", () => {
    const busyErr = Object.assign(new Error("database is locked"), {
      code: "SQLITE_BUSY",
    });
    const mappedBusy = toApiError(busyErr);
    assert.equal(mappedBusy.status, 503);
    assert.equal(mappedBusy.code, "service_busy");
    assert.equal(mappedBusy.retryable, true);

    const timeoutErr = Object.assign(new Error("request timed out"), {
      name: "AbortError",
    });
    const mappedTimeout = toApiError(timeoutErr);
    assert.equal(mappedTimeout.status, 504);
    assert.equal(mappedTimeout.code, "gateway_timeout");
    assert.equal(mappedTimeout.retryable, true);
  });

  it("fixes PdfError('busy') mapping to HTTP 503 retryable with Retry-After (both direct and via runInvoiceRoute)", async () => {
    const busy = new PdfError("busy", 503, "Server is busy rendering PDFs", {
      retryAfterSec: 4,
    });
    const mapped = toApiError(busy);
    assert.equal(mapped.status, 503);
    assert.equal(mapped.code, "busy");
    assert.equal(mapped.retryable, true);
    assert.equal(mapped.retryAfterSec, 4);

    const res = await runInvoiceRoute(
      makeReq("http://localhost:3000/api/invoices/test/pdf", {
        cookie: adminCookie,
      }),
      { kind: "read", mutation: false },
      async () => {
        throw new PdfError("busy", 503, "PDF queue saturated", {
          retryAfterSec: 3,
        });
      }
    );
    assert.equal(res.status, 503);
    assert.equal(res.headers.get("Retry-After"), "3");
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.error, "busy");
    assert.equal(body.retryable, true);
    assert.equal(body.retryAfterSec, 3);
    assert.ok(typeof body.requestId === "string");
  });

  it("enforces unified error contract across real API endpoints (401, 403 CSRF, 400 fieldErrors, 404)", async () => {
    // 401 unauthorized on admin endpoint
    const unauth = await ordersGet(makeReq("http://localhost:3000/api/orders"));
    assert.equal(unauth.status, 401);
    const unauthBody = (await unauth.json()) as Record<string, unknown>;
    assert.equal(unauthBody.error, "unauthorized");
    assert.equal(unauthBody.retryable, false);
    assert.ok(typeof unauthBody.requestId === "string");
    assert.equal(unauth.headers.get("X-Request-Id"), unauthBody.requestId);

    // 403 CSRF cross-origin on admin mutation DELETE /api/orders/:id
    const csrfRes = await orderDelete(
      makeReq("http://localhost:3000/api/orders/fake-id", {
        method: "DELETE",
        origin: "https://evil.example",
        cookie: adminCookie,
      }),
      { params: Promise.resolve({ id: "fake-id" }) }
    );
    assert.equal(csrfRes.status, 403);
    const csrfBody = (await csrfRes.json()) as Record<string, unknown>;
    assert.equal(csrfBody.error, "forbidden");
    assert.equal(csrfBody.retryable, false);
    assert.ok(typeof csrfBody.requestId === "string");

    // 400 fieldErrors on POST /api/lead
    const badLead = await leadPost(
      makeReq("http://localhost:3000/api/lead", {
        method: "POST",
        origin: "http://localhost:3000",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: "", phone: "123", source: "contact" }),
      })
    );
    assert.equal(badLead.status, 400);
    const badLeadBody = (await badLead.json()) as {
      ok?: boolean;
      error?: string;
      requestId?: string;
      retryable?: boolean;
      fieldErrors?: Record<string, string>;
    };
    assert.equal(badLeadBody.ok, false);
    assert.equal(badLeadBody.error, "invalid_fields");
    assert.equal(badLeadBody.retryable, false);
    assert.ok(badLeadBody.requestId?.startsWith("req_"));
    assert.ok(badLeadBody.fieldErrors?.name);
    assert.ok(badLeadBody.fieldErrors?.phone);

    // 404 on missing product
    const notFound = await productDelete(
      makeReq("http://localhost:3000/api/products/nonexistent-product-id", {
        method: "DELETE",
        origin: "http://localhost:3000",
        cookie: adminCookie,
      }),
      { params: Promise.resolve({ id: "nonexistent-product-id" }) }
    );
    assert.equal(notFound.status, 404);
    const nfBody = (await notFound.json()) as Record<string, unknown>;
    assert.equal(nfBody.error, "not_found");
    assert.equal(nfBody.retryable, false);
    assert.ok(typeof nfBody.requestId === "string");
  });

  it("aligns linked invoice counts (including cancelled invoices) with DELETE /api/orders/:id restriction", async () => {
    const product = await createProduct({
      title: "Правовой аудит договора",
      description: "Полная юридическая экспертиза",
      price: 50_000,
      currency: "₸",
      type: "service",
      image: "",
      cover: "",
      format: "Онлайн",
      duration: "2 дня",
      includes: ["Проверка рисков"],
      active: true,
    });

    // Configure minimal valid company settings so we can issue and then cancel an invoice
    updateCompanySettings({
      legalName: "ТОО Turan Law Partners",
      shortName: "Turan Law",
      bin: "240140000123",
      legalAddress: "г. Астана, ул. Кунаева 1",
      phone: "+7 701 111 22 33",
      email: "billing@turanlaw.kz",
      website: "https://turanlaw.kz",
      bankName: "АО Kaspi Bank",
      bik: "CASPKZKA",
      iban: "KZ123456789012345678",
      kbe: "17",
      knp: "851",
      directorName: "Иванов И.И.",
      directorPosition: "Директор",
      vatPayer: false,
      vatRateBp: 0,
      vatCertificate: "",
      invoicePrefix: "TLP",
      defaultDueDays: 5,
      defaultCurrency: "KZT",
      defaultPurpose: "Юридические услуги",
      defaultTerms: "",
    });

    const order = await createOrder({
      customerName: "Тест Согласованности",
      customerPhone: "+7 701 555 44 33",
      channel: "whatsapp",
      items: [{ productId: product.id, qty: 1 }],
    });

    const drafts = await createDraftsFromOrder(order.id, "ru");
    assert.equal(drafts.length, 1);

    const { invoice: issued } = await issueInvoice(drafts[0].id);
    cancelInvoice(issued.id, "Тестовое аннулирование");

    // Even though the invoice is cancelled, countInvoicesByOrder MUST count it (1),
    // matching DELETE /api/orders/:id which blocks deletion when ANY invoice references the order.
    const counts = countInvoicesByOrder([order.id]);
    assert.equal(counts[order.id], 1);

    const detailed = countInvoicesDetailedByOrder([order.id]);
    assert.equal(detailed.counts[order.id], 1);
    assert.equal(detailed.activeCounts[order.id] ?? 0, 0);
    assert.equal(detailed.cancelledCounts[order.id], 1);

    const countsRes = await invoiceCountsGet(
      makeReq(
        `http://localhost:3000/api/invoices/counts?orderIds=${encodeURIComponent(order.id)}`,
        { cookie: adminCookie }
      )
    );
    assert.equal(countsRes.status, 200);
    const countsJson = (await countsRes.json()) as {
      counts: Record<string, number>;
      cancelledCounts: Record<string, number>;
    };
    assert.equal(countsJson.counts[order.id], 1);
    assert.equal(countsJson.cancelledCounts[order.id], 1);

    const delRes = await orderDelete(
      makeReq(`http://localhost:3000/api/orders/${order.id}`, {
        method: "DELETE",
        origin: "http://localhost:3000",
        cookie: adminCookie,
      }),
      { params: Promise.resolve({ id: order.id }) }
    );
    assert.equal(delRes.status, 409);
    const delBody = (await delRes.json()) as Record<string, unknown>;
    assert.equal(delBody.error, "has_invoices");
    assert.ok(typeof delBody.requestId === "string");
  });

  it("parses API errors (including 429 + Retry-After) and preserves previous data as stale on frontend state errors", async () => {
    // 429 Retry-After parsing
    const rateLimitedRes = apiErrorResponse(
      new ApiError("rate_limited", 429, "Слишком много запросов", {
        retryAfterSec: 30,
      }),
      "req_test_429"
    );
    const parsed429 = await parseApiErrorResponse(rateLimitedRes, "ru");
    assert.equal(parsed429.status, 429);
    assert.equal(parsed429.code, "rate_limited");
    assert.equal(parsed429.retryable, true);
    assert.equal(parsed429.retryAfterSec, 30);
    assert.equal(parsed429.requestId, "req_test_429");
    assert.ok(
      formatErrorWithRequestId(parsed429).includes("req_test_429"),
      "Formatted message should include requestId"
    );

    // Retry-After numeric & HTTP-date parsing
    assert.equal(parseRetryAfterHeaderSec("17"), 17);
    const futureHttpDate = new Date(Date.now() + 15_000).toUTCString();
    const parsedDateSec = parseRetryAfterHeaderSec(futureHttpDate);
    assert.ok(parsedDateSec !== undefined && parsedDateSec >= 10 && parsedDateSec <= 20);

    // ResourceState transitions: error before first load != empty
    const init = createInitialResourceState<Array<{ id: string; total: number }>>([]);
    assert.equal(init.status, "loading");

    const netErr = parseNetworkError(new TypeError("Failed to fetch"), "ru");
    assert.equal(netErr.isNetworkError, true);
    assert.equal(netErr.retryable, true);

    const firstLoadFailed = reduceResourceError(init, netErr);
    assert.equal(firstLoadFailed.status, "error");
    assert.equal(firstLoadFailed.loadedOnce, false);

    // Forbidden before first load
    const forbiddenState = reduceResourceError(init, {
      status: 403,
      code: "forbidden",
      message: "Доступ запрещён",
      retryable: false,
    });
    assert.equal(forbiddenState.status, "forbidden");

    // Unauthorized
    const unauthState = reduceResourceError(init, {
      status: 401,
      code: "unauthorized",
      message: "Сессия истекла",
      retryable: false,
    });
    assert.equal(unauthState.status, "unauthorized");

    // Empty state ONLY on real successful empty response
    const emptyState = reduceResourceSuccess<Array<{ id: string; total: number }>>([], true);
    assert.equal(emptyState.status, "empty");
    assert.equal(emptyState.loadedOnce, true);

    // Loaded financial data MUST NOT be zeroed or cleared on subsequent network error -> becomes "stale"
    const loaded = reduceResourceSuccess(
      [{ id: "ord-1", total: 250000 }],
      false
    );
    assert.equal(loaded.status, "success");

    const staleAfterNetErr = reduceResourceError(loaded, netErr);
    assert.equal(staleAfterNetErr.status, "stale");
    assert.equal(staleAfterNetErr.data.length, 1);
    assert.equal(staleAfterNetErr.data[0].total, 250000);
    assert.ok(staleAfterNetErr.error);
  });
});
