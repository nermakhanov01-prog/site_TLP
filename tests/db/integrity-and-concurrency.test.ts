import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  createFullPlatformEnv,
  type FullTestPlatformEnv,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

let env: FullTestPlatformEnv;
let cleanSnapshotPath: string;
const origEnv = { ...process.env };

let dbMod: typeof import("@/lib/db");
let schemaMod: typeof import("@/lib/invoices/schema");
let companyMod: typeof import("@/lib/invoices/company");
let invoicesRepo: typeof import("@/lib/invoices/repository");
let issueMod: typeof import("@/lib/invoices/issue");
let ordersMod: typeof import("@/lib/orders");
let leadsMod: typeof import("@/lib/leads");
let outboxMod: typeof import("@/lib/integrations/outbox");

before(async () => {
  env = await createFullPlatformEnv("turan-db-conc-");
  dbMod = await import("@/lib/db");
  schemaMod = await import("@/lib/invoices/schema");
  companyMod = await import("@/lib/invoices/company");
  invoicesRepo = await import("@/lib/invoices/repository");
  issueMod = await import("@/lib/invoices/issue");
  ordersMod = await import("@/lib/orders");
  leadsMod = await import("@/lib/leads");
  outboxMod = await import("@/lib/integrations/outbox");

  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );
  const db = dbMod.getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO products (
      id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, 'Правовой аудит', 'Описание', 100000, '₸', 'service', '', '', 'Онлайн', '1 ч', '[]', 1, ?, ?)`
  ).run("prod-db-1", now, now);

  // Save clean snapshot after WAL checkpoint so beforeEach restores cleanly even after immutable invoice tests
  db.pragma("wal_checkpoint(TRUNCATE)");
  cleanSnapshotPath = path.join(env.dir, "clean-template.db");
  dbMod.closeDb();
  fs.copyFileSync(env.dbPath, cleanSnapshotPath);
  dbMod.getDb(env.dbPath);
});

after(async () => {
  Object.assign(process.env, origEnv);
  if (env) await env.cleanup();
});

beforeEach(() => {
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

describe("Database Integrity: WAL, Foreign Keys, Triggers, Constraints & Monotonic Timestamps", () => {
  it("passes SQLite PRAGMA integrity_check, foreign_key_check, WAL mode, triggers & check constraints", () => {
    const db = dbMod.getDb();
    assert.deepEqual(db.pragma("integrity_check", { simple: true }), "ok");
    assert.deepEqual(db.pragma("foreign_key_check"), []);
    assert.equal(
      String(db.pragma("journal_mode", { simple: true })).toLowerCase(),
      "wal"
    );

    const triggers = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger'")
      .all() as Array<{ name: string }>;
    assert.ok(triggers.length >= 2, "Invoice immutability triggers must exist");

    const t0 = "2099-01-01T00:00:00.000Z";
    const t1 = dbMod.nextMonotonicIso(t0);
    const t2 = dbMod.nextMonotonicIso(t1);
    assert.ok(new Date(t1).getTime() > new Date(t0).getTime());
    assert.ok(new Date(t2).getTime() > new Date(t1).getTime());

    assert.throws(() => {
      db.prepare(
        "INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('nonexistent', 'p', 'x', 1, '₸', 1)"
      ).run();
    }, /FOREIGN KEY/);
  });

  it("blocks direct tampering with issued invoices & payments via SQLite immutability triggers", async () => {
    const draft = invoicesRepo.createDraft(sampleDraft());
    const { invoice } = await issueMod.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const paid = invoicesRepo.recordPayment(invoice.id, {
      amountMinor: 100_000_00,
      paidAt: today,
      method: "bank_transfer",
      reference: "TRIG-1",
      note: "Частичная оплата",
    });
    const paymentId = paid.invoice.payments[0].id;

    const db = dbMod.getDb();
    assert.throws(() => {
      db.prepare("UPDATE invoices SET total_minor = 1 WHERE id = ?").run(invoice.id);
    }, /invoice_immutable|invalid_status_transition|ABORT/i);

    assert.throws(() => {
      db.prepare("DELETE FROM invoice_payments WHERE id = ?").run(paymentId);
    }, /payment_immutable|ABORT/i);
  });
});

describe("Concurrency: Atomic Payments, Refunds, Invoice Issuance & Outbox Claims", () => {
  it("prevents overpayment and duplicate idempotent payments under parallel load", async () => {
    const draft = invoicesRepo.createDraft(sampleDraft());
    const { invoice } = await issueMod.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });

    const sameKeyResults = await Promise.all(
      Array.from({ length: 5 }, () =>
        Promise.resolve().then(() =>
          invoicesRepo.recordPayment(invoice.id, {
            amountMinor: 50_000_00,
            paidAt: today,
            method: "card",
            reference: "KASPI-CONC-1",
            note: "",
            idempotencyKey: "pay-same-key-concurrent",
          })
        )
      )
    );
    assert.equal(sameKeyResults.filter((r) => !r.replayed).length, 1);
    assert.equal(sameKeyResults.filter((r) => r.replayed).length, 4);

    const remaining = invoice.totalMinor - 50_000_00;
    const halfPlus = Math.floor(remaining * 0.75);
    const race = await Promise.allSettled([
      Promise.resolve().then(() =>
        invoicesRepo.recordPayment(invoice.id, {
          amountMinor: halfPlus,
          paidAt: today,
          method: "bank_transfer",
          reference: "RACE-A",
          note: "",
          idempotencyKey: "race-over-a",
        })
      ),
      Promise.resolve().then(() =>
        invoicesRepo.recordPayment(invoice.id, {
          amountMinor: halfPlus,
          paidAt: today,
          method: "bank_transfer",
          reference: "RACE-B",
          note: "",
          idempotencyKey: "race-over-b",
        })
      ),
    ]);
    assert.equal(race.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(race.filter((r) => r.status === "rejected").length, 1);

    const latest = invoicesRepo.requireInvoice(invoice.id);
    assert.equal(latest.paidMinor, 50_000_00 + halfPlus);
    assert.ok(latest.paidMinor <= latest.totalMinor);
    assert.equal(latest.payments.length, 2);
  });

  it("prevents over-refund under concurrent payment adjustments", async () => {
    const draft = invoicesRepo.createDraft(sampleDraft());
    const { invoice } = await issueMod.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const paid = invoicesRepo.recordPayment(invoice.id, {
      amountMinor: invoice.totalMinor,
      paidAt: today,
      method: "bank_transfer",
      reference: "FULL-1",
      note: "",
      idempotencyKey: "full-pay-before-adj",
    });
    const paymentId = paid.invoice.payments[0].id;

    const adjAmount = Math.floor(invoice.totalMinor * 0.6);
    const adjRace = await Promise.allSettled([
      Promise.resolve().then(() =>
        invoicesRepo.recordPaymentAdjustment(
          invoice.id,
          {
            originalPaymentId: paymentId,
            kind: "refund",
            amountMinor: adjAmount,
            reason: "Возврат 1",
            adjustedAt: today,
            idempotencyKey: "adj-race-1",
          },
          { adminActor: "admin" }
        )
      ),
      Promise.resolve().then(() =>
        invoicesRepo.recordPaymentAdjustment(
          invoice.id,
          {
            originalPaymentId: paymentId,
            kind: "refund",
            amountMinor: adjAmount,
            reason: "Возврат 2",
            adjustedAt: today,
            idempotencyKey: "adj-race-2",
          },
          { adminActor: "admin" }
        )
      ),
    ]);
    assert.equal(adjRace.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(adjRace.filter((x) => x.status === "rejected").length, 1);

    const latest = invoicesRepo.requireInvoice(invoice.id);
    assert.equal(latest.paidMinor, invoice.totalMinor - adjAmount);
    assert.ok(latest.paidMinor >= 0);
  });

  it("deduplicates concurrent issueInvoice & ensureInvoicePdf and concurrent outbox task claims", async () => {
    const draft = invoicesRepo.createDraft(sampleDraft());

    const issueResults = await Promise.all([
      issueMod.issueInvoice(draft.id),
      issueMod.issueInvoice(draft.id),
      issueMod.issueInvoice(draft.id),
    ]);
    assert.equal(issueResults.filter((r) => !r.alreadyIssued).length, 1);
    assert.equal(new Set(issueResults.map((r) => r.invoice.number)).size, 1);
    const dbPdf = dbMod
      .getDb()
      .prepare("SELECT pdf_path FROM invoices WHERE id = ?")
      .get(draft.id) as { pdf_path: string };
    assert.ok(fs.existsSync(path.join(env.storageDir, dbPdf.pdf_path)));

    await leadsMod.submitLead({
      name: "Конкурент Лид",
      phone: "+7 707 654 32 10",
    });
    await ordersMod.createOrder({
      customerName: "Конкурент Заказ",
      customerPhone: "+7 707 654 32 10",
      channel: "whatsapp",
      items: [{ productId: "prod-db-1", qty: 1 }],
    });

    const [claimA, claimB, claimC] = await Promise.all([
      Promise.resolve().then(() =>
        outboxMod.claimDueOutboxTasks({ limit: 10, leaseMs: 30_000 })
      ),
      Promise.resolve().then(() =>
        outboxMod.claimDueOutboxTasks({ limit: 10, leaseMs: 30_000 })
      ),
      Promise.resolve().then(() =>
        outboxMod.claimDueOutboxTasks({ limit: 10, leaseMs: 30_000 })
      ),
    ]);
    const allClaimedIds = [
      ...claimA.map((t) => t.id),
      ...claimB.map((t) => t.id),
      ...claimC.map((t) => t.id),
    ];
    assert.equal(allClaimedIds.length, 3);
    assert.equal(new Set(allClaimedIds).size, 3);
  });
});
