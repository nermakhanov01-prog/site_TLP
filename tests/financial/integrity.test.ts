import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { extractText, getDocumentProxy } from "unpdf";
import {
  createTestEnv,
  runMigrationScript,
  sampleDraft,
  TEST_COMPANY,
  type TestEnv,
} from "../invoices/helpers";

type Mods = {
  db: typeof import("@/lib/db");
  auth: typeof import("@/lib/admin-auth");
  currency: typeof import("@/lib/currency");
  clients: typeof import("@/lib/clients");
  orders: typeof import("@/lib/orders");
  ordersRoute: typeof import("@/app/api/orders/route");
  schema: typeof import("@/lib/invoices/schema");
  company: typeof import("@/lib/invoices/company");
  repo: typeof import("@/lib/invoices/repository");
  issue: typeof import("@/lib/invoices/issue");
  input: typeof import("@/lib/invoices/input");
  storage: typeof import("@/lib/invoices/storage");
  words: typeof import("@/lib/invoices/words");
  pdf: typeof import("@/core/pdf");
  issueRoute: typeof import("@/app/api/invoices/[id]/issue/route");
  adjustmentsRoute: typeof import("@/app/api/invoices/[id]/adjustments/route");
  repairRoute: typeof import("@/app/api/invoices/[id]/pdf/repair/route");
};

let env: TestEnv;
let m: Mods;
const origEnv = { ...process.env };

async function pdfText(buffer: Buffer): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(doc, { mergePages: true });
  return String(text).replace(/\s+/g, " ");
}

function adminHeaders(token: string, extra: Record<string, string> = {}) {
  return {
    host: "turan.test",
    origin: "http://turan.test",
    "sec-fetch-site": "same-origin",
    "content-type": "application/json",
    cookie: `${m.auth.ADMIN_COOKIE}=${token}`,
    ...extra,
  };
}

before(async () => {
  env = createTestEnv();
  process.env.ADMIN_PASSWORD = "test-password";
  process.env.ADMIN_SESSION_SECRET = "test-secret-0123456789abcdef0123456789";

  m = {
    db: await import("@/lib/db"),
    auth: await import("@/lib/admin-auth"),
    currency: await import("@/lib/currency"),
    clients: await import("@/lib/clients"),
    orders: await import("@/lib/orders"),
    ordersRoute: await import("@/app/api/orders/route"),
    schema: await import("@/lib/invoices/schema"),
    company: await import("@/lib/invoices/company"),
    repo: await import("@/lib/invoices/repository"),
    issue: await import("@/lib/invoices/issue"),
    input: await import("@/lib/invoices/input"),
    storage: await import("@/lib/invoices/storage"),
    words: await import("@/lib/invoices/words"),
    pdf: await import("@/core/pdf"),
    issueRoute: await import("@/app/api/invoices/[id]/issue/route"),
    adjustmentsRoute: await import("@/app/api/invoices/[id]/adjustments/route"),
    repairRoute: await import("@/app/api/invoices/[id]/pdf/repair/route"),
  };

  m.db.getDb();
  runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "bk")]);
  execFileSync(
    process.execPath,
    [
      "scripts/migrate-security.mjs",
      "--db",
      env.dbPath,
      "--apply",
      "--backup-dir",
      path.join(env.dir, "bk"),
    ],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
  );
  m.company.updateCompanySettings(m.company.parseCompanySettingsInput(TEST_COMPANY));
});

after(() => {
  Object.assign(process.env, origEnv);
  m.db.closeDb();
  env.cleanup();
});

describe("1. Multi-currency atomic draft creation & safeText validation", () => {
  it("rolls back ALL drafts if any currency item fails validation (no partial drafts)", async () => {
    const db = m.db.getDb();
    const ts = "2026-03-01T10:00:00.000Z";
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, created_at, updated_at) VALUES ('ord-atomic-bad','Алия Серикова','+7 701 555 44 33','77015554433',1000,'₸',?,?)"
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-atomic-bad','p-kzt','Валидная услуга KZT',5000,'₸',1)"
    ).run();
    // Second currency item violates safeText (script tag)
    db.prepare(
      "INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-atomic-bad','p-usd','<script>alert(1)</script>',25,'$',1)"
    ).run();

    await assert.rejects(
      () => m.repo.createDraftsFromOrder("ord-atomic-bad", "ru"),
      (e: { code?: string }) => e.code === "invalid_request"
    );

    const remaining = (
      db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE order_id = 'ord-atomic-bad'").get() as {
        c: number;
      }
    ).c;
    assert.equal(remaining, 0, "first KZT draft must have been rolled back atomically");
  });

  it("rejects unsafe customer name via safeText when creating drafts from order", async () => {
    const db = m.db.getDb();
    const ts = "2026-03-01T10:00:00.000Z";
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, created_at, updated_at) VALUES ('ord-bad-name','<b>Evil</b>','+7 701 555 44 34','77015554434',1000,'₸',?,?)"
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-bad-name','p-kzt','Услуга',1000,'₸',1)"
    ).run();

    await assert.rejects(
      () => m.repo.createDraftsFromOrder("ord-bad-name", "ru"),
      (e: { code?: string }) => e.code === "invalid_request"
    );
  });
});

describe("2. Currency integrity (no fake FX rates, separate grouping, BigInt precision)", () => {
  it("groups mixed currencies separately without converting KZT/USD/RUB", () => {
    const grouped = m.currency.sumMonetaryLines([
      { price: 1000.1, currency: "₸", qty: 1 },
      { price: 0.2, currency: "KZT", qty: 1 },
      { price: 19.99, currency: "$", qty: 3 },
      { price: 250.5, currency: "₽", qty: 2 },
    ]);
    assert.equal(grouped.mixed, true);
    assert.equal(grouped.total, 0, "mixed currency must never return a fabricated combined sum");
    assert.equal(grouped.byCurrency.length, 3);

    const byCode = Object.fromEntries(grouped.byCurrency.map((b) => [b.currency, b]));
    assert.equal(byCode.KZT.totalMinor, 100030);
    assert.equal(byCode.KZT.total, 1000.3);
    assert.equal(byCode.USD.totalMinor, 5997);
    assert.equal(byCode.USD.total, 59.97);
    assert.equal(byCode.RUB.totalMinor, 50100);
    assert.equal(byCode.RUB.total, 501);
  });

  it("computes single-currency sums with exact integer BigInt arithmetic (0.1 + 0.2 === 0.3)", () => {
    const res = m.currency.sumSingleCurrencyLines([
      { price: 0.1, currency: "USD", qty: 1 },
      { price: 0.2, currency: "$", qty: 1 },
      { price: 123456.78, currency: "USD", qty: 7 },
    ]);
    assert.equal(res.totalMinor, 86419776);
    assert.equal(res.total, 864197.76);
  });

  it("groups multi-currency client spending separately in CRM stats", async () => {
    const db = m.db.getDb();
    const ts = "2026-03-02T10:00:00.000Z";
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, status, created_at, updated_at) VALUES ('ord-crm-kzt','Мультивалютный Клиент','+7 705 888 77 66','77058887766',50000,'₸','done',?,?)"
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, status, created_at, updated_at) VALUES ('ord-crm-usd','Мультивалютный Клиент','+7 705 888 77 66','77058887766',100,'$','done',?,?)"
    ).run(ts, ts);

    const clients = await m.clients.getClientsWithStats();
    const client = clients.find((c) => c.phone.includes("705 888 77 66"));
    assert.ok(client);
    assert.equal(client.mixedCurrency, true);
    assert.equal(client.spentByCurrency.length, 2);
    const kztBucket = client.spentByCurrency.find((b) => b.currency === "KZT");
    const usdBucket = client.spentByCurrency.find((b) => b.currency === "USD");
    assert.equal(kztBucket?.total, 50000);
    assert.equal(usdBucket?.total, 100);
  });
});

describe("3. PDF generation concurrency, integrity diagnosis, safe repair, schema cache", () => {
  it("deduplicates concurrent ensureInvoicePdf calls safely", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    m.issue.freezeAndNumber(draft.id);

    const results = await Promise.all([
      m.issue.ensureInvoicePdf(draft.id),
      m.issue.ensureInvoicePdf(draft.id),
      m.issue.ensureInvoicePdf(draft.id),
      m.issue.ensureInvoicePdf(draft.id),
    ]);
    assert.ok(results.every((r) => r.pdfOk));
    const hashes = new Set(results.map((r) => r.invoice.pdfSha256));
    assert.equal(hashes.size, 1);

    const readyEvents = m.repo
      .listInvoiceEvents(draft.id)
      .filter((e) => e.type === "pdf_ready");
    assert.equal(readyEvents.length, 1, "concurrent calls must log exactly one pdf_ready event");
  });

  it("diagnoses tampered/missing issued PDF without silent overwrite, then repairs with audit trail", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const issued = await m.issue.issueInvoice(draft.id);
    assert.equal(issued.pdfOk, true);
    const origSha = issued.invoice.pdfSha256!;
    const origNumber = issued.invoice.number!;

    const row = m.db
      .getDb()
      .prepare("SELECT pdf_path FROM invoices WHERE id = ?")
      .get(draft.id) as { pdf_path: string };
    const fullPath = path.join(m.storage.invoiceStorageRoot(), row.pdf_path);

    // Corrupt stored PDF on disk
    fs.writeFileSync(fullPath, Buffer.from("%PDF-corrupted"));

    // ensureInvoicePdf must detect tampering, mark failed, log pdf_integrity_failed, and NOT overwrite!
    const diagnosed = await m.issue.ensureInvoicePdf(draft.id);
    assert.equal(diagnosed.pdfOk, false);
    assert.equal(diagnosed.integrityError, "hash_mismatch");
    assert.equal(diagnosed.invoice.pdfStatus, "failed");
    assert.equal(fs.readFileSync(fullPath).toString(), "%PDF-corrupted", "must not silently overwrite");

    // Repeated ensureInvoicePdf / getInvoicePdfFile must still refuse silent replacement
    const diagnosedAgain = await m.issue.ensureInvoicePdf(draft.id);
    assert.equal(diagnosedAgain.pdfOk, false);
    assert.equal(diagnosedAgain.integrityError, "requires_repair");
    await assert.rejects(
      () => m.issue.getInvoicePdfFile(draft.id),
      (e: { code?: string }) => e.code === "integrity_failed"
    );

    // Mutate company settings BEFORE repair to verify repair renders strictly from immutable snapshot!
    m.company.updateCompanySettings(
      m.company.parseCompanySettingsInput({ ...TEST_COMPANY, legalName: "ИЗМЕНЁННАЯ КОМПАНИЯ ТОО" })
    );

    const session = m.auth.createAdminSession();
    const repairReq = new NextRequest(
      `http://turan.test/api/invoices/${draft.id}/pdf/repair`,
      {
        method: "POST",
        headers: adminHeaders(session.token),
        body: JSON.stringify({
          reason: "Повреждение файла на диске — восстановление из снимка",
        }),
      }
    );
    const repairRes = await m.repairRoute.POST(repairReq, {
      params: Promise.resolve({ id: draft.id }),
    });
    assert.equal(repairRes.status, 200);
    const repairedBody = (await repairRes.json()) as {
      repaired: boolean;
      previousSha256: string;
      newSha256: string;
      invoice: { pdfStatus: string; number: string };
    };
    assert.equal(repairedBody.repaired, true);
    assert.equal(repairedBody.previousSha256, origSha);
    assert.equal(repairedBody.invoice.pdfStatus, "ready");
    assert.equal(repairedBody.invoice.number, origNumber);

    // Repaired PDF contains original snapshot seller name (NOT altered company settings)
    const repairedFile = await m.issue.getInvoicePdfFile(draft.id);
    const text = await pdfText(repairedFile.buffer);
    assert.ok(text.includes(TEST_COMPANY.legalName));
    assert.ok(!text.includes("ИЗМЕНЁННАЯ КОМПАНИЯ ТОО"));

    const events = m.repo.listInvoiceEvents(draft.id).map((e) => e.type);
    assert.ok(events.includes("pdf_integrity_failed"));
    assert.ok(events.includes("pdf_repaired"));

    // Restore test company settings
    m.company.updateCompanySettings(m.company.parseCompanySettingsInput(TEST_COMPANY));
  });

  it("does not suffer from stale path-based schema cache when DB at same path is recreated", () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-schema-cache-"));
    const samePath = path.join(tmpDir, "reused.db");
    const prevDbPath = process.env.DATABASE_PATH;
    try {
      process.env.DATABASE_PATH = samePath;
      m.db.getDb();
      assert.equal(m.schema.isInvoiceSchemaReady(), false);

      runMigrationScript(samePath, ["--apply", "--backup-dir", path.join(tmpDir, "bk")]);
      assert.equal(m.schema.isInvoiceSchemaReady(), true);

      // Close and replace with a brand new unmigrated DB at the EXACT SAME path
      m.db.closeDb(samePath);
      fs.rmSync(samePath, { force: true });
      fs.rmSync(`${samePath}-wal`, { force: true });
      fs.rmSync(`${samePath}-shm`, { force: true });

      m.db.getDb();
      assert.equal(
        m.schema.isInvoiceSchemaReady(),
        false,
        "schema cache must be keyed per Database instance, not file path"
      );
    } finally {
      m.db.closeDb(samePath);
      process.env.DATABASE_PATH = prevDbPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

describe("4. Optimistic locking & monotonic updatedAt", () => {
  it("prevents silent concurrent overwrites on drafts, company settings, issue, payments, and cancel", async () => {
    // Draft optimistic locking
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const v1 = draft.updatedAt;
    const updated = m.repo.updateDraft(
      draft.id,
      m.input.parseDraftInput(sampleDraft({ note: "Первое изменение" })),
      { ifUpdatedAt: v1 }
    );
    assert.ok(updated.updatedAt > v1, "updatedAt must be strictly monotonic");

    // Stale version from concurrent tab must fail with 409 conflict
    assert.throws(
      () =>
        m.repo.updateDraft(
          draft.id,
          m.input.parseDraftInput(sampleDraft({ note: "Устаревшая правка" })),
          { ifUpdatedAt: v1 }
        ),
      (e: { code?: string; status?: number }) => e.code === "conflict" && e.status === 409
    );

    // Issue with stale updatedAt fails with 409
    assert.throws(
      () => m.issue.freezeAndNumber(draft.id, new Date(), { ifUpdatedAt: v1 }),
      (e: { code?: string; status?: number }) => e.code === "conflict" && e.status === 409
    );

    // Issue with fresh updatedAt succeeds
    const issued = await m.issue.issueInvoice(draft.id, new Date(), {
      ifUpdatedAt: updated.updatedAt,
    });
    assert.ok(issued.invoice.updatedAt > updated.updatedAt);

    // Payment with stale updatedAt fails with 409
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    assert.throws(
      () =>
        m.repo.recordPayment(
          draft.id,
          {
            amountMinor: 1000_00,
            paidAt: today,
            method: "cash",
            reference: "STALE",
            note: "",
          },
          { ifUpdatedAt: updated.updatedAt }
        ),
      (e: { code?: string; status?: number }) => e.code === "conflict" && e.status === 409
    );

    // Cancel with stale updatedAt fails with 409
    assert.throws(
      () => m.repo.cancelInvoice(draft.id, "Тест", { ifUpdatedAt: updated.updatedAt }),
      (e: { code?: string; status?: number }) => e.code === "conflict" && e.status === 409
    );

    // Company settings optimistic locking
    const cs1 = m.company.getCompanySettings();
    const cs2 = m.company.updateCompanySettings(
      m.company.parseCompanySettingsInput({ ...TEST_COMPANY, defaultDueDays: 7 }),
      { ifUpdatedAt: cs1.updatedAt }
    );
    assert.ok(cs2.updatedAt > cs1.updatedAt);
    assert.throws(
      () =>
        m.company.updateCompanySettings(
          m.company.parseCompanySettingsInput({ ...TEST_COMPANY, defaultDueDays: 10 }),
          { ifUpdatedAt: cs1.updatedAt }
        ),
      (e: { code?: string; status?: number }) => e.code === "conflict" && e.status === 409
    );
    // Reset
    m.company.updateCompanySettings(m.company.parseCompanySettingsInput(TEST_COMPANY));
  });
});

describe("5. Refunds & storno without deleting original payments (invoices_v3)", () => {
  it("supports partial refund, full storno -> reopen issued -> cancel, idempotency, balance cap, and DB immutability", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const { invoice } = await m.issue.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const session = m.auth.createAdminSession();

    // Pay in full with one payment
    const paid = m.repo.addPayment(invoice.id, {
      amountMinor: invoice.totalMinor,
      paidAt: today,
      method: "bank_transfer",
      reference: "PP-REFUND-1",
      note: "Полная оплата",
    });
    assert.equal(paid.status, "paid");
    const origPayment = paid.payments[0];
    assert.ok(origPayment);

    // Direct cancel while paid_minor > 0 is blocked
    assert.throws(
      () => m.repo.cancelInvoice(invoice.id, "Попытка отменить оплаченный"),
      (e: { status?: number }) => e.status === 409
    );

    // Partial refund via API route with Idempotency-Key
    const partialAmount = 50_000_00;
    const makeAdjReq = (body: Record<string, unknown>, key: string) =>
      new NextRequest(`http://turan.test/api/invoices/${invoice.id}/adjustments`, {
        method: "POST",
        headers: adminHeaders(session.token, { "idempotency-key": key }),
        body: JSON.stringify(body),
      });

    const partialBody = {
      originalPaymentId: origPayment.id,
      kind: "refund",
      amountMinor: partialAmount,
      adjustedAt: today,
      reason: "Частичный возврат по соглашению сторон",
    };

    const res1 = await m.adjustmentsRoute.POST(makeAdjReq(partialBody, "adj-partial-0001"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    assert.equal(res1.status, 201);
    const body1 = (await res1.json()) as {
      invoice: import("@/lib/invoices/types").Invoice;
      adjustment: import("@/lib/invoices/types").InvoicePaymentAdjustment;
      replayed: boolean;
      accountingOnly: boolean;
      notice: string;
    };
    assert.equal(body1.replayed, false);
    assert.equal(body1.accountingOnly, true);
    assert.match(body1.notice, /не подтверждает фактический возврат/i);
    assert.equal(body1.invoice.status, "partially_paid");
    assert.equal(body1.invoice.paidMinor, invoice.totalMinor - partialAmount);
    assert.equal(body1.invoice.adjustedMinor, partialAmount);
    assert.equal(body1.invoice.payments.length, 1, "original payment is never deleted");
    assert.equal(body1.invoice.adjustments.length, 1);
    assert.match(body1.adjustment.adminActor, /^admin:/);

    // Idempotent replay with same key & params -> 200, no duplicate
    const resReplay = await m.adjustmentsRoute.POST(makeAdjReq(partialBody, "adj-partial-0001"), {
      params: Promise.resolve({ id: invoice.id }),
    });
    assert.equal(resReplay.status, 200);
    const replayData = (await resReplay.json()) as { replayed: boolean; invoice: { adjustments: unknown[] } };
    assert.equal(replayData.replayed, true);
    assert.equal(replayData.invoice.adjustments.length, 1);

    // Reusing same key with different amount -> 409 conflict
    const resConflict = await m.adjustmentsRoute.POST(
      makeAdjReq({ ...partialBody, amountMinor: 1000 }, "adj-partial-0001"),
      { params: Promise.resolve({ id: invoice.id }) }
    );
    assert.equal(resConflict.status, 409);

    // Over-refund exceeding remaining refundable amount on original payment -> 400
    const remainingOnPayment = invoice.totalMinor - partialAmount;
    const resOver = await m.adjustmentsRoute.POST(
      makeAdjReq(
        {
          originalPaymentId: origPayment.id,
          kind: "storno",
          amountMinor: remainingOnPayment + 1,
          adjustedAt: today,
          reason: "Попытка возврата сверх остатка",
        },
        "adj-over-0001"
      ),
      { params: Promise.resolve({ id: invoice.id }) }
    );
    assert.equal(resOver.status, 400);

    // Storno remaining balance -> paidMinor becomes 0 -> invoice reopens to 'issued'
    const resFull = await m.adjustmentsRoute.POST(
      makeAdjReq(
        {
          originalPaymentId: origPayment.id,
          kind: "storno",
          amountMinor: remainingOnPayment,
          adjustedAt: today,
          reason: "Сторнирование ошибочного платежа",
        },
        "adj-storno-full-0001"
      ),
      { params: Promise.resolve({ id: invoice.id }) }
    );
    assert.equal(resFull.status, 201);
    const fullData = (await resFull.json()) as {
      invoice: import("@/lib/invoices/types").Invoice;
    };
    assert.equal(fullData.invoice.status, "issued");
    assert.equal(fullData.invoice.paidMinor, 0);
    assert.equal(fullData.invoice.adjustedMinor, invoice.totalMinor);
    assert.equal(fullData.invoice.payments.length, 1);
    assert.equal(fullData.invoice.adjustments.length, 2);

    // Now that paidMinor === 0, explicit cancellation is allowed!
    const cancelled = m.repo.cancelInvoice(
      invoice.id,
      "Аннулирование после полного сторнирования оплат"
    );
    assert.equal(cancelled.status, "cancelled");

    // DB triggers enforce append-only immutability on both payments and adjustments
    const db = m.db.getDb();
    assert.throws(
      () => db.prepare("DELETE FROM invoice_payment_adjustments WHERE invoice_id = ?").run(invoice.id),
      /adjustment_immutable/
    );
    assert.throws(
      () => db.prepare("UPDATE invoice_payment_adjustments SET amount_minor = 1 WHERE invoice_id = ?").run(invoice.id),
      /adjustment_immutable/
    );
    assert.throws(
      () => db.prepare("DELETE FROM invoice_payments WHERE invoice_id = ?").run(invoice.id),
      /payment_immutable/
    );

    const eventTypes = m.repo.listInvoiceEvents(invoice.id).map((e) => e.type);
    assert.ok(eventTypes.includes("payment_added"));
    assert.ok(eventTypes.includes("payment_refund"));
    assert.ok(eventTypes.includes("payment_storno"));
    assert.ok(eventTypes.includes("cancelled"));
  });
});

describe("6. Strict order validation (API + service: qty, duplicates before limit, expectedTotal)", () => {
  it("merges duplicate items BEFORE checking MAX_ITEMS (35 raw lines -> 20 distinct products succeeds)", async () => {
    const db = m.db.getDb();
    const ts = new Date().toISOString();
    for (let i = 0; i < 20; i += 1) {
      db.prepare(
        "INSERT OR REPLACE INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES (?, ?, 'd', 1000, '₸', 'service', '[]', 1, ?, ?)"
      ).run(`dup-p-${i}`, `Услуга ${i}`, ts, ts);
    }

    const rawLines = [
      ...Array.from({ length: 20 }, (_, i) => ({ productId: `dup-p-${i}`, qty: 1 })),
      ...Array.from({ length: 15 }, (_, i) => ({ productId: `dup-p-${i}`, qty: 1 })),
    ];
    assert.equal(rawLines.length, 35);

    const order = await m.orders.createOrder({
      customerName: "Тест Дубликаты",
      customerPhone: "+7 702 111 22 33",
      channel: "whatsapp",
      items: rawLines,
    });
    assert.equal(order.items.length, 20);
    assert.equal(order.total, 35_000, "none of the 35 lines may be silently dropped");
  });

  it("API POST /api/orders rejects invalid qty (0, -1, 1.5, string, >20) and bad expectedTotal", async () => {
    const db = m.db.getDb();
    const ts = new Date().toISOString();
    db.prepare(
      "INSERT OR REPLACE INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES ('ord-api-p1', 'Консультация', 'd', 15000, '₸', 'service', '[]', 1, ?, ?)"
    ).run(ts, ts);

    const postOrder = (body: Record<string, unknown>, ip: string) =>
      m.ordersRoute.POST(
        new NextRequest("http://turan.test/api/orders", {
          method: "POST",
          headers: {
            host: "turan.test",
            origin: "http://turan.test",
            "sec-fetch-site": "same-origin",
            "content-type": "application/json",
            "x-real-ip": ip,
          },
          body: JSON.stringify(body),
        })
      );

    for (const [idx, badQty] of [0, -2, 1.5, "2", null, 21].entries()) {
      const res = await postOrder(
        {
          customerName: "Клиент",
          customerPhone: "+7 701 999 88 77",
          channel: "whatsapp",
          items: [{ productId: "ord-api-p1", qty: badQty }],
        },
        `10.20.0.${idx + 1}`
      );
      assert.equal(res.status, 400, `bad qty ${String(badQty)} must be rejected with 400`);
    }

    const badExpected = await postOrder(
      {
        customerName: "Клиент",
        customerPhone: "+7 701 999 88 77",
        channel: "whatsapp",
        expectedTotal: -100,
        items: [{ productId: "ord-api-p1", qty: 1 }],
      },
      "10.20.0.50"
    );
    assert.equal(badExpected.status, 400);

    const staleExpected = await postOrder(
      {
        customerName: "Клиент",
        customerPhone: "+7 701 999 88 77",
        channel: "whatsapp",
        expectedTotal: 10000,
        expectedCurrency: "₸",
        items: [{ productId: "ord-api-p1", qty: 1 }],
      },
      "10.20.0.51"
    );
    assert.equal(staleExpected.status, 409);
  });
});

describe("7 & 8. Financial PDFs (BigInt, legacy itemless orders, currency grouping) & KK RUB localization", () => {
  it("orders_summary preserves stored total for historical orders without order_items and groups currencies separately", async () => {
    const db = m.db.getDb();
    const ts = "2025-12-01T10:00:00.000Z";
    // Historical order WITHOUT any rows in order_items
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, status, created_at, updated_at) VALUES ('ord-legacy-no-items','Исторический Клиент','+7 701 333 22 11','77013332211',75000,'₸','done',?,?)"
    ).run(ts, ts);
    // Second order in USD with items
    db.prepare(
      "INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, status, created_at, updated_at) VALUES ('ord-summary-usd','USD Клиент','+7 701 333 22 12','77013332212',250,'$','done',?,?)"
    ).run(ts, ts);
    db.prepare(
      "INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-summary-usd','p-usd','Консультация USD',125,'$',2)"
    ).run();

    const doc = await m.pdf.pdfEngine.generate(
      {
        templateId: "orders_summary",
        source: { type: "orders", ids: ["ord-legacy-no-items", "ord-summary-usd"] },
        options: { locale: "ru" },
      },
      { isAdmin: true }
    );
    const text = await pdfText(doc.buffer);
    assert.ok(text.includes("75 000") || text.includes("75000"), "legacy stored total must NOT be zero");
    assert.ok(text.includes("250"), "USD total must be present separately");
    assert.match(text, /детализация позиций отсутствует/i);
    assert.match(text, /без конвертации/i);
  });

  it("quote PDF computes multi-currency totals separately via BigInt and rejects invalid qty", async () => {
    const db = m.db.getDb();
    const ts = new Date().toISOString();
    db.prepare(
      "INSERT OR REPLACE INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES ('q-kzt', 'Услуга KZT', 'd', 1000.1, '₸', 'service', '[]', 1, ?, ?)"
    ).run(ts, ts);
    db.prepare(
      "INSERT OR REPLACE INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES ('q-usd', 'Услуга USD', 'd', 19.99, '$', 'service', '[]', 1, ?, ?)"
    ).run(ts, ts);

    await assert.rejects(
      () =>
        m.pdf.pdfEngine.generate(
          {
            templateId: "quote",
            source: { type: "products", items: [{ productId: "q-kzt", qty: 1.5 }] },
          },
          { isAdmin: true }
        ),
      /qty|целым/i
    );

    const doc = await m.pdf.pdfEngine.generate(
      {
        templateId: "quote",
        source: {
          type: "products",
          items: [
            { productId: "q-kzt", qty: 3 },
            { productId: "q-usd", qty: 3 },
          ],
        },
        options: { locale: "ru" },
      },
      { isAdmin: true }
    );
    const text = await pdfText(doc.buffer);
    assert.ok(text.includes("3 000,30") || text.includes("3 000.30"));
    assert.ok(text.includes("59,97") || text.includes("59.97"));
    assert.match(text, /без конвертации/i);
  });

  it("renders Kazakh RUB invoice with 'копейка' instead of 'тиын'", async () => {
    assert.equal(m.words.amountInWords(12505, "RUB", "kk"), "Жүз жиырма бес рубль 05 копейка");
    const draft = m.repo.createDraft(
      m.input.parseDraftInput(
        sampleDraft({
          locale: "kk",
          currency: "RUB",
          items: [
            {
              productId: null,
              name: "Кеңес беру қызметі",
              description: "",
              unit: "қызмет",
              qtyMilli: 1000,
              unitPriceMinor: 502,
            },
          ],
        })
      )
    );
    const issued = await m.issue.issueInvoice(draft.id);
    const file = await m.issue.getInvoicePdfFile(issued.invoice.id);
    const text = await pdfText(file.buffer);
    assert.ok(text.includes("Бес рубль 02 копейка"), `KK RUB PDF text: ${text}`);
    assert.ok(!text.includes("тиын"), "KK RUB invoice must never say тиын");
  });
});
