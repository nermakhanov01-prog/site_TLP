import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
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
  company: typeof import("@/lib/invoices/company");
  repo: typeof import("@/lib/invoices/repository");
  issue: typeof import("@/lib/invoices/issue");
  input: typeof import("@/lib/invoices/input");
  paymentsRoute: typeof import("@/app/api/invoices/[id]/payments/route");
  productUtils: typeof import("@/lib/product-utils");
  products: typeof import("@/lib/products");
  orders: typeof import("@/lib/orders");
  leads: typeof import("@/lib/leads");
  id: typeof import("@/lib/id");
};

let env: TestEnv;
let m: Mods;
const origEnv = { ...process.env };

before(async () => {
  env = createTestEnv();
  process.env.ADMIN_PASSWORD = "test-password";
  process.env.ADMIN_SESSION_SECRET = "test-secret-0123456789abcdef0123456789";

  m = {
    db: await import("@/lib/db"),
    auth: await import("@/lib/admin-auth"),
    company: await import("@/lib/invoices/company"),
    repo: await import("@/lib/invoices/repository"),
    issue: await import("@/lib/invoices/issue"),
    input: await import("@/lib/invoices/input"),
    paymentsRoute: await import("@/app/api/invoices/[id]/payments/route"),
    productUtils: await import("@/lib/product-utils"),
    products: await import("@/lib/products"),
    orders: await import("@/lib/orders"),
    leads: await import("@/lib/leads"),
    id: await import("@/lib/id"),
  };

  m.db.getDb();
  runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "bk")]);
  execFileSync(
    process.execPath,
    ["scripts/migrate-security.mjs", "--db", env.dbPath, "--apply", "--backup-dir", path.join(env.dir, "bk")],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
  );
  m.company.updateCompanySettings(m.company.parseCompanySettingsInput(TEST_COMPANY));
});

after(() => {
  Object.assign(process.env, origEnv);
  m.db.closeDb();
  env.cleanup();
});

describe("payment idempotency (AUD-004)", () => {
  it("replays identical key+params (even after full payment -> paid) and creates exactly 1 record", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const { invoice } = await m.issue.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const session = m.auth.createAdminSession();

    const makePayReq = (amountMinor: number, key: string) =>
      new NextRequest(`http://turan.test/api/invoices/${invoice.id}/payments`, {
        method: "POST",
        headers: {
          host: "turan.test",
          origin: "http://turan.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${m.auth.ADMIN_COOKIE}=${session.token}`,
          "idempotency-key": key,
        },
        body: JSON.stringify({
          amountMinor,
          paidAt: today,
          method: "bank_transfer",
          reference: "PP-101",
          note: "Первый платёж",
        }),
      });

    // Full payment in one shot
    const key = "pay-full-00000001";
    const first = await m.paymentsRoute.POST(makePayReq(invoice.totalMinor, key), {
      params: Promise.resolve({ id: invoice.id }),
    });
    assert.equal(first.status, 201);
    const body1 = (await first.json()) as { invoice: { status: string; paidMinor: number; payments: unknown[] }; replayed: boolean };
    assert.equal(body1.replayed, false);
    assert.equal(body1.invoice.status, "paid");
    assert.equal(body1.invoice.payments.length, 1);

    // Retry with same key and same params after network timeout -> 200 replayed, NO duplicate!
    const retry = await m.paymentsRoute.POST(makePayReq(invoice.totalMinor, key), {
      params: Promise.resolve({ id: invoice.id }),
    });
    assert.equal(retry.status, 200);
    const body2 = (await retry.json()) as { invoice: { status: string; paidMinor: number; payments: unknown[] }; replayed: boolean };
    assert.equal(body2.replayed, true);
    assert.equal(body2.invoice.paidMinor, invoice.totalMinor);
    assert.equal(body2.invoice.payments.length, 1);

    const dbCount = (
      m.db
        .getDb()
        .prepare("SELECT COUNT(*) AS c FROM invoice_payments WHERE invoice_id = ?")
        .get(invoice.id) as { c: number }
    ).c;
    assert.equal(dbCount, 1);
  });

  it("handles concurrent payment requests with the same Idempotency-Key atomically without duplicates", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const { invoice } = await m.issue.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const half = Math.floor(invoice.totalMinor / 2);
    const key = "pay-concurrent-key-01";

    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        Promise.resolve().then(() =>
          m.repo.recordPayment(invoice.id, {
            amountMinor: half,
            paidAt: today,
            method: "card",
            reference: "RACE",
            note: "",
            idempotencyKey: key,
          })
        )
      )
    );

    const createdCount = results.filter((r) => !r.replayed).length;
    const replayedCount = results.filter((r) => r.replayed).length;
    assert.equal(createdCount, 1);
    assert.equal(replayedCount, 7);

    const stored = m.repo.requireInvoice(invoice.id);
    assert.equal(stored.payments.length, 1);
    assert.equal(stored.paidMinor, half);
  });

  it("returns 409 conflict when reusing an Idempotency-Key with a different amount or parameters", async () => {
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const { invoice } = await m.issue.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    const session = m.auth.createAdminSession();
    const key = "pay-conflict-key-01";

    m.repo.recordPayment(invoice.id, {
      amountMinor: 1000_00,
      paidAt: today,
      method: "cash",
      reference: "R1",
      note: "",
      idempotencyKey: key,
    });

    const conflictReq = new NextRequest(
      `http://turan.test/api/invoices/${invoice.id}/payments`,
      {
        method: "POST",
        headers: {
          host: "turan.test",
          origin: "http://turan.test",
          "sec-fetch-site": "same-origin",
          "content-type": "application/json",
          cookie: `${m.auth.ADMIN_COOKIE}=${session.token}`,
          "idempotency-key": key,
        },
        body: JSON.stringify({
          amountMinor: 2000_00, // altered amount!
          paidAt: today,
          method: "cash",
          reference: "R1",
          note: "",
        }),
      }
    );

    const res = await m.paymentsRoute.POST(conflictReq, {
      params: Promise.resolve({ id: invoice.id }),
    });
    assert.equal(res.status, 409);

    // Immutability triggers remain intact
    assert.throws(
      () =>
        m.db
          .getDb()
          .prepare("DELETE FROM invoice_payments WHERE invoice_id = ?")
          .run(invoice.id),
      /payment_immutable/
    );
  });
});

describe("hardened invoice status transition & payment triggers (AUD-025)", () => {
  it("blocks invalid status transitions and paid_minor tampering at the SQLite level", async () => {
    const db = m.db.getDb();
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });

    // Draft -> cannot jump directly to paid, partially_paid, or cancelled
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(draft.id),
      /invalid_status_transition|CHECK constraint/
    );
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(draft.id),
      /invalid_status_transition|CHECK constraint/
    );
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO invoice_payments (id, invoice_id, amount_minor, paid_at, created_at) VALUES ('p-bad-1', ?, 100, ?, ?)"
          )
          .run(draft.id, today, new Date().toISOString()),
      /invoice_not_payable/
    );

    // Issued -> cannot revert to draft or jump to paid without matching payment row
    const issued = (await m.issue.issueInvoice(draft.id)).invoice;
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'draft' WHERE id = ?").run(issued.id),
      /invalid_status_transition|invoice_immutable/
    );
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'paid' WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );
    assert.throws(
      () => db.prepare("UPDATE invoices SET paid_minor = 100 WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );

    // Partially paid -> cannot revert to issued or move to cancelled
    const part = m.repo.addPayment(issued.id, {
      amountMinor: 1000_00,
      paidAt: today,
      method: "cash",
      reference: "",
      note: "",
    });
    assert.equal(part.status, "partially_paid");
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'issued' WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );

    // Paid -> cannot transition anywhere else
    const paid = m.repo.addPayment(issued.id, {
      amountMinor: issued.totalMinor - 1000_00,
      paidAt: today,
      method: "cash",
      reference: "",
      note: "",
    });
    assert.equal(paid.status, "paid");
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'partially_paid' WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'cancelled' WHERE id = ?").run(issued.id),
      /invalid_status_transition/
    );

    // Cancelled -> cannot re-open
    const d2 = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const i2 = (await m.issue.issueInvoice(d2.id)).invoice;
    m.repo.cancelInvoice(i2.id, "Тест отмены");
    assert.throws(
      () => db.prepare("UPDATE invoices SET status = 'issued' WHERE id = ?").run(i2.id),
      /invalid_status_transition/
    );
  });
});

describe("product image URL validation & CSPRNG ID generators (AUD-022, AUD-031)", () => {
  it("validates product image URLs strictly", async () => {
    assert.equal(m.productUtils.validateProductImageUrl(""), "");
    assert.equal(
      m.productUtils.validateProductImageUrl("  /images/service-1.webp  "),
      "/images/service-1.webp"
    );
    assert.equal(
      m.productUtils.validateProductImageUrl("https://cdn.example.kz/img.png"),
      "https://cdn.example.kz/img.png"
    );

    for (const bad of [
      "javascript:alert(1)",
      "data:image/svg+xml,<svg onload=alert(1)>",
      "http://insecure.example.com/a.jpg",
      "//evil.example.com/a.jpg",
      "/../etc/passwd",
      "https://user:pass@example.com/a.jpg",
      "https://example.com/a b.jpg",
    ]) {
      assert.equal(m.productUtils.validateProductImageUrl(bad), null, bad);
      await assert.rejects(
        () =>
          m.products.createProduct({
            title: "Test",
            description: "Desc",
            price: 1000,
            currency: "₸",
            type: "service",
            image: bad,
            cover: "",
            format: "",
            duration: "",
            includes: [],
            active: true,
          }),
        /invalid_image_url/
      );
    }
  });

  it("generates CSPRNG UUID-backed IDs compatible with existing validators", async () => {
    const product = await m.products.createProduct({
      title: "CSPRNG Услуга",
      description: "Описание",
      price: 5000,
      currency: "₸",
      type: "service",
      image: "/images/consult.jpg",
      cover: "",
      format: "Онлайн",
      duration: "1 час",
      includes: ["Разбор"],
      active: true,
    });
    const order = await m.orders.createOrder({
      customerName: "Тест Клиент",
      customerPhone: "+7 707 111 22 33",
      channel: "whatsapp",
      items: [{ productId: product.id, qty: 1 }],
    });
    const leadRes = await m.leads.submitLead({
      name: "Тест Лид",
      phone: "+7 707 111 22 33",
      locale: "ru",
      source: "website",
    });

    const entityRe = /^[a-zA-Z0-9_-]{1,128}$/;
    assert.match(product.id, /^p[0-9a-f-]{36}$/);
    assert.match(order.id, /^o[0-9a-f-]{36}$/);
    assert.match(leadRes.lead.id, /^l[0-9a-f-]{36}$/);
    assert.ok(entityRe.test(product.id));
    assert.ok(entityRe.test(order.id));
    assert.ok(entityRe.test(leadRes.lead.id));
    assert.ok(m.id.isValidIdempotencyKey(m.id.generateSecureId("pay-")));
  });
});

describe("versioned upgrade migration from legacy invoices_v1 DB", () => {
  it("upgrades an isolated v1 DB cleanly to auth_sessions_v1 + invoices_v2 preserving all rows", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-v1-upgrade-"));
    try {
      const legacyDbPath = path.join(dir, "legacy.db");
      // Build a full v1-style database (invoices_v1 without invoices_v2 columns/triggers)
      const Database = m.db.getDb().constructor as typeof import("better-sqlite3");
      const rawDb = new Database(legacyDbPath);
      rawDb.exec(`
        CREATE TABLE schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL, details_json TEXT);
        CREATE TABLE products (id TEXT PRIMARY KEY, title TEXT NOT NULL, description TEXT NOT NULL, price REAL NOT NULL, currency TEXT NOT NULL DEFAULT '₸', type TEXT NOT NULL DEFAULT 'service', image TEXT NOT NULL DEFAULT '', cover TEXT NOT NULL DEFAULT '', format TEXT NOT NULL DEFAULT '', duration TEXT NOT NULL DEFAULT '', includes_json TEXT NOT NULL DEFAULT '[]', active INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE clients (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, phone_key TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
        CREATE TABLE orders (id TEXT PRIMARY KEY, customer_name TEXT NOT NULL, customer_phone TEXT NOT NULL, customer_phone_key TEXT NOT NULL, total REAL NOT NULL, currency TEXT NOT NULL DEFAULT '₸', channel TEXT NOT NULL DEFAULT 'whatsapp', status TEXT NOT NULL DEFAULT 'new', idempotency_key TEXT, telegram_notified_at TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE order_items (id INTEGER PRIMARY KEY AUTOINCREMENT, order_id TEXT NOT NULL, product_id TEXT NOT NULL, title TEXT NOT NULL, price REAL NOT NULL, currency TEXT NOT NULL DEFAULT '₸', qty INTEGER NOT NULL);
        CREATE TABLE leads (id TEXT PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL, phone_key TEXT NOT NULL, message TEXT, locale TEXT NOT NULL DEFAULT 'ru', source TEXT NOT NULL DEFAULT 'website', answers_json TEXT, status TEXT NOT NULL DEFAULT 'new', delivery TEXT NOT NULL DEFAULT 'local_only', delivery_error TEXT, telegram_notified_at TEXT, idempotency_key TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE rate_limits (key TEXT PRIMARY KEY, count INTEGER NOT NULL, reset_at INTEGER NOT NULL);
        CREATE TABLE company_settings (id INTEGER PRIMARY KEY CHECK (id = 1), legal_name TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL);
        CREATE TABLE invoice_number_counters (year INTEGER PRIMARY KEY, last_seq INTEGER NOT NULL);
        CREATE TABLE invoices (
          id TEXT PRIMARY KEY, number TEXT, number_year INTEGER, number_seq INTEGER,
          status TEXT NOT NULL DEFAULT 'draft', locale TEXT NOT NULL DEFAULT 'ru',
          currency TEXT NOT NULL DEFAULT 'KZT', order_id TEXT, duplicated_from_id TEXT,
          customer_name TEXT NOT NULL DEFAULT '', customer_bin TEXT NOT NULL DEFAULT '',
          customer_address TEXT NOT NULL DEFAULT '', customer_phone TEXT NOT NULL DEFAULT '',
          customer_email TEXT NOT NULL DEFAULT '', customer_contact TEXT NOT NULL DEFAULT '',
          issue_date TEXT, due_date TEXT, discount_type TEXT NOT NULL DEFAULT 'none',
          discount_value INTEGER NOT NULL DEFAULT 0, vat_mode TEXT NOT NULL DEFAULT 'none',
          vat_rate_bp INTEGER NOT NULL DEFAULT 0, purpose TEXT NOT NULL DEFAULT '',
          terms TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '',
          subtotal_minor INTEGER NOT NULL DEFAULT 0, discount_minor INTEGER NOT NULL DEFAULT 0,
          vat_minor INTEGER NOT NULL DEFAULT 0, total_minor INTEGER NOT NULL DEFAULT 1000,
          paid_minor INTEGER NOT NULL DEFAULT 0, snapshot_json TEXT,
          pdf_status TEXT NOT NULL DEFAULT 'none', pdf_path TEXT, pdf_sha256 TEXT, pdf_size INTEGER,
          issued_at TEXT, cancelled_at TEXT, cancel_reason TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL
        );
        CREATE TABLE invoice_items (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id TEXT NOT NULL, position INTEGER NOT NULL, name TEXT NOT NULL, qty_milli INTEGER NOT NULL, unit_price_minor INTEGER NOT NULL, line_total_minor INTEGER NOT NULL);
        CREATE TABLE invoice_payments (id TEXT PRIMARY KEY, invoice_id TEXT NOT NULL, amount_minor INTEGER NOT NULL, paid_at TEXT NOT NULL, method TEXT NOT NULL DEFAULT 'bank_transfer', reference TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
        CREATE TABLE invoice_events (id INTEGER PRIMARY KEY AUTOINCREMENT, invoice_id TEXT NOT NULL, type TEXT NOT NULL, meta TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL);
        INSERT INTO schema_migrations VALUES ('invoices_v1', '2026-01-01T00:00:00Z', '{}');
        INSERT INTO invoices (id, number, number_year, number_seq, status, total_minor, paid_minor, created_at, updated_at) VALUES ('inv-legacy-1', 'TLP-2026-0001', 2026, 1, 'issued', 1000, 0, '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z');
      `);
      rawDb.close();

      // Dry run changes nothing
      const dry = execFileSync(
        process.execPath,
        ["scripts/migrate-security.mjs", "--db", legacyDbPath, "--status"],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      assert.match(dry, /Pending migrations: auth_sessions_v1, invoices_v2/);

      // Apply creates backup, upgrades both, preserves existing invoice
      const out = execFileSync(
        process.execPath,
        ["scripts/migrate-security.mjs", "--db", legacyDbPath, "--apply", "--backup-dir", path.join(dir, "bk")],
        { cwd: process.cwd(), encoding: "utf8" }
      );
      assert.match(out, /Security migration complete/);
      assert.ok(fs.readdirSync(path.join(dir, "bk")).some((f) => f.endsWith(".db")));

      const checkDb = new Database(legacyDbPath);
      const migrations = (
        checkDb.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as Array<{ id: string }>
      ).map((r) => r.id);
      assert.deepEqual(migrations, ["auth_sessions_v1", "invoices_v1", "invoices_v2"]);
      assert.equal(
        (checkDb.prepare("SELECT COUNT(*) AS c FROM invoices").get() as { c: number }).c,
        1
      );
      assert.throws(
        () => checkDb.prepare("UPDATE invoices SET status = 'draft' WHERE id = 'inv-legacy-1'").run(),
        /invalid_status_transition|invoice_immutable/
      );
      checkDb.close();
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
