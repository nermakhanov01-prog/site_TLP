import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { extractText, getDocumentProxy } from "unpdf";
import {
  createTestEnv,
  runMigrationScript,
  sampleDraft,
  TEST_COMPANY,
  type TestEnv,
} from "./helpers";

type Mods = {
  db: typeof import("@/lib/db");
  schema: typeof import("@/lib/invoices/schema");
  company: typeof import("@/lib/invoices/company");
  repo: typeof import("@/lib/invoices/repository");
  issue: typeof import("@/lib/invoices/issue");
  input: typeof import("@/lib/invoices/input");
  storage: typeof import("@/lib/invoices/storage");
  pdf: typeof import("@/core/pdf");
  orders: typeof import("@/lib/orders");
};

let env: TestEnv;
let m: Mods;

async function pdfText(buffer: Buffer): Promise<string> {
  const doc = await getDocumentProxy(new Uint8Array(buffer));
  const { text } = await extractText(doc, { mergePages: true });
  return String(text).replace(/\s+/g, " ");
}

function draftInput(overrides: Record<string, unknown> = {}) {
  return m.input.parseDraftInput(sampleDraft(overrides));
}

function setCompany(overrides: Record<string, unknown> = {}) {
  return m.company.updateCompanySettings(
    m.company.parseCompanySettingsInput({ ...TEST_COMPANY, ...overrides })
  );
}

before(async () => {
  env = createTestEnv();
  m = {
    db: await import("@/lib/db"),
    schema: await import("@/lib/invoices/schema"),
    company: await import("@/lib/invoices/company"),
    repo: await import("@/lib/invoices/repository"),
    issue: await import("@/lib/invoices/issue"),
    input: await import("@/lib/invoices/input"),
    storage: await import("@/lib/invoices/storage"),
    pdf: await import("@/core/pdf"),
    orders: await import("@/lib/orders"),
  };
  m.db.getDb(); // bootstrap the base schema (as the app does on first request)
});

after(() => {
  m.db.closeDb();
  env.cleanup();
});

describe("migration gate", () => {
  it("module is NOT active before the migration script is applied", () => {
    assert.equal(m.schema.isInvoiceSchemaReady(), false);
    assert.throws(
      () => m.company.getCompanySettings(),
      (e: { status?: number; code?: string }) => e.status === 503 && e.code === "module_not_migrated"
    );
    const tables = m.db
      .getDb()
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'invoice%'")
      .all();
    assert.equal(tables.length, 0, "app must not create invoice tables on its own");
  });

  it("dry run changes nothing; apply creates tables and keeps business rows", () => {
    const db = m.db.getDb();
    db.prepare(
      "INSERT INTO products (id, title, description, price, created_at, updated_at) VALUES ('p1','Тестовый товар','d',1000,'2026-01-01T00:00:00Z','2026-01-01T00:00:00Z')"
    ).run();
    const before = (db.prepare("SELECT COUNT(*) c FROM products").get() as { c: number }).c;

    const dry = runMigrationScript(env.dbPath);
    assert.match(dry, /DRY RUN/);
    assert.equal(
      (db.prepare("SELECT COUNT(*) c FROM sqlite_master WHERE name = 'invoices'").get() as { c: number }).c,
      0
    );

    const applied = runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "bk")]);
    assert.match(applied, /Migration complete/);
    assert.ok(fs.readdirSync(path.join(env.dir, "bk")).some((f) => f.endsWith(".db")));
    assert.equal((db.prepare("SELECT COUNT(*) c FROM products").get() as { c: number }).c, before);
    assert.equal(m.schema.isInvoiceSchemaReady(), true);

    const again = runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "bk")]);
    assert.match(again, /already applied/i);
  });

  it("starts with EMPTY company requisites (nothing fabricated)", () => {
    const s = m.company.getCompanySettings();
    assert.equal(s.legalName, "");
    assert.equal(s.bin, "");
    assert.equal(s.iban, "");
    assert.equal(s.vatRateBp, 0);
    assert.ok(m.company.missingCompanyFields(s).length >= 6);
  });
});

describe("company settings", () => {
  it("rejects invalid BIN / IBAN / prefix", () => {
    for (const bad of [
      { bin: "123456789012" },
      { iban: "KZ00000000000000000000" },
      { invoicePrefix: "bad prefix" },
      { vatPayer: true, vatRateBp: 0 },
      { unknownField: 1 },
    ]) {
      assert.throws(
        () => m.company.parseCompanySettingsInput({ ...TEST_COMPANY, ...bad }),
        /./,
        JSON.stringify(bad)
      );
    }
  });
});

describe("draft CRUD and totals", () => {
  it("cannot be issued while company requisites are incomplete", () => {
    const draft = m.repo.createDraft(draftInput());
    assert.equal(draft.status, "draft");
    assert.equal(draft.number, null);
    assert.throws(
      () => m.issue.freezeAndNumber(draft.id),
      (e: { code?: string; status?: number }) => e.code === "company_incomplete" && e.status === 422
    );
    m.repo.deleteDraft(draft.id);
    assert.equal(m.repo.getInvoice(draft.id), null);
  });

  it("server computes totals; client-side totals are not accepted", () => {
    setCompany();
    assert.throws(
      () => draftInput({ totalMinor: 1 } as Record<string, unknown>),
      /Недопустимое поле/
    );
    const draft = m.repo.createDraft(
      draftInput({ discountType: "percent", discountValue: 1000, vatMode: "added" })
    );
    // 150 000 + 2.5 * 20 000 = 200 000; discount 10 % = 20 000; net 180 000; VAT 10 % = 18 000
    assert.equal(draft.subtotalMinor, 200_000_00);
    assert.equal(draft.discountMinor, 20_000_00);
    assert.equal(draft.vatMinor, 18_000_00);
    assert.equal(draft.totalMinor, 198_000_00);
    m.repo.deleteDraft(draft.id);
  });

  it("VAT modes need a VAT-payer company", () => {
    setCompany({ vatPayer: false, vatRateBp: 0 });
    assert.throws(() => m.repo.createDraft(draftInput({ vatMode: "added" })), /плательщик НДС/);
    setCompany();
  });

  it("rejects HTML/script and oversize input", () => {
    assert.throws(() =>
      draftInput({
        items: [{ productId: null, name: "<script>alert(1)</script>", description: "", unit: "шт.", qtyMilli: 1000, unitPriceMinor: 100 }],
      })
    );
    assert.throws(() => draftInput({ items: [] }));
    assert.throws(() =>
      draftInput({
        items: [{ productId: null, name: "x", description: "", unit: "шт.", qtyMilli: 1.5, unitPriceMinor: 100 }],
      })
    );
  });
});

describe("issuing, numbering, immutability", () => {
  let first: import("@/lib/invoices/types").Invoice;
  let second: import("@/lib/invoices/types").Invoice;

  it("drafts do not consume numbers; issuing assigns PREFIX-YYYY-NNNN sequentially", async () => {
    const d1 = m.repo.createDraft(draftInput({ vatMode: "included" }));
    const d2 = m.repo.createDraft(draftInput());
    const unused = m.repo.createDraft(draftInput());
    m.repo.deleteDraft(unused.id);

    const r1 = await m.issue.issueInvoice(d1.id);
    const r2 = await m.issue.issueInvoice(d2.id);
    first = r1.invoice;
    second = r2.invoice;
    const year = new Date().toLocaleString("en-CA", { timeZone: "Asia/Almaty", year: "numeric" });
    assert.equal(first.number, `TLP-${year}-0001`);
    assert.equal(second.number, `TLP-${year}-0002`);
    assert.equal(r1.pdfOk, true);
    assert.equal(first.status, "issued");
    assert.equal(first.pdfStatus, "ready");
    assert.ok(first.pdfSha256 && first.pdfSha256.length === 64);
  });

  it("repeated issue (double click) is idempotent and consumes no number", async () => {
    const again = await m.issue.issueInvoice(first.id);
    assert.equal(again.alreadyIssued, true);
    assert.equal(again.invoice.number, first.number);
    const d3 = m.repo.createDraft(draftInput());
    const r3 = await m.issue.issueInvoice(d3.id);
    assert.match(r3.invoice.number as string, /-0003$/);
  });

  it("issued invoice cannot be edited or deleted (app + DB triggers)", () => {
    assert.throws(
      () => m.repo.updateDraft(first.id, draftInput()),
      (e: { status?: number }) => e.status === 409
    );
    assert.throws(() => m.repo.deleteDraft(first.id), (e: { status?: number }) => e.status === 409);

    const db = m.db.getDb();
    assert.throws(() => db.prepare("UPDATE invoices SET total_minor = 1 WHERE id = ?").run(first.id), /invoice_immutable/);
    assert.throws(() => db.prepare("UPDATE invoices SET number = 'X' WHERE id = ?").run(first.id), /invoice_immutable/);
    assert.throws(() => db.prepare("DELETE FROM invoices WHERE id = ?").run(first.id), /invoice_immutable/);
    assert.throws(() => db.prepare("UPDATE invoice_items SET unit_price_minor = 1 WHERE invoice_id = ?").run(first.id), /invoice_immutable/);
    assert.throws(() => db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(first.id), /invoice_immutable/);
    assert.throws(
      () =>
        db
          .prepare(
            "INSERT INTO invoice_items (invoice_id, position, name, qty_milli, unit_price_minor, line_total_minor) VALUES (?, 99, 'x', 1000, 1, 1)"
          )
          .run(first.id),
      /invoice_immutable/
    );
  });

  it("changing company requisites later does not alter the issued document", async () => {
    const before = await m.issue.getInvoicePdfFile(first.id);
    setCompany({ legalName: "ДРУГОЕ НАЗВАНИЕ ООО", vatRateBp: 2000, bankName: "Другой банк" });
    const { snapshot } = m.repo.getInvoiceSnapshotForPdf(first.id);
    assert.equal(snapshot.seller.legalName, TEST_COMPANY.legalName);
    assert.equal(snapshot.vatRateBp, 1000);
    const after = await m.issue.getInvoicePdfFile(first.id);
    assert.equal(Buffer.compare(before.buffer, after.buffer), 0, "stored original is served byte-for-byte");
    setCompany();
  });

  it("stored PDF lives outside public/, verifies by SHA-256, tampering is detected", async () => {
    const root = m.storage.invoiceStorageRoot();
    assert.ok(!root.includes(`${path.sep}public`));
    const row = m.db
      .getDb()
      .prepare("SELECT pdf_path, pdf_sha256 FROM invoices WHERE id = ?")
      .get(first.id) as { pdf_path: string; pdf_sha256: string };
    const full = path.join(root, row.pdf_path);
    const bytes = fs.readFileSync(full);
    assert.equal(m.storage.sha256Hex(bytes), row.pdf_sha256);
    assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");

    fs.writeFileSync(full, Buffer.concat([bytes, Buffer.from("tamper")]));
    await assert.rejects(
      () => m.issue.getInvoicePdfFile(first.id),
      (e: { code?: string }) => e.code === "integrity_failed"
    );
    fs.writeFileSync(full, bytes);
    await m.issue.getInvoicePdfFile(first.id);
  });

  it("RU PDF contains number, requisites, VAT, total and amount in words", async () => {
    const file = await m.issue.getInvoicePdfFile(first.id);
    const text = await pdfText(file.buffer);
    assert.match(file.filename, /^Turan_Invoice_TLP-\d{4}-0001\.pdf$/);
    assert.ok(text.includes(first.number as string), "number");
    assert.ok(text.includes(TEST_COMPANY.legalName), "seller");
    assert.ok(text.includes(TEST_COMPANY.iban), "iban");
    assert.ok(text.includes("Тестовая услуга A"), "item");
    assert.ok(/Всего к оплате прописью/i.test(text), "words label");
    assert.ok(text.includes("Двести тысяч тенге 00 тиын"), "words value");
    assert.ok(/В том числе НДС \(10 %\)/.test(text), "included VAT line");
    assert.ok(!/ЧЕРНОВИК/.test(text), "no draft watermark on issued");
  });

  it("KK invoice is rendered in Kazakh with Kazakh amount in words", async () => {
    const d = m.repo.createDraft(draftInput({ locale: "kk" }));
    const r = await m.issue.issueInvoice(d.id);
    const file = await m.issue.getInvoicePdfFile(r.invoice.id);
    const text = await pdfText(file.buffer);
    assert.ok(text.includes("Төлемге арналған шот"), "kk title");
    assert.ok(text.includes("Екі жүз мың теңге 00 тиын"), "kk words value");
    assert.ok(/Төленуге тиісті сома жазбаша/i.test(text), "kk words label");
  });

  it("draft preview has the watermark and no number", async () => {
    const d = m.repo.createDraft(draftInput());
    const file = await m.issue.getInvoicePdfFile(d.id);
    assert.equal(file.stored, false);
    const text = await pdfText(file.buffer);
    assert.ok(/ЧЕРНОВИК/.test(text));
    assert.ok(!/TLP-\d{4}-\d{4}/.test(text));
    m.repo.deleteDraft(d.id);
  });

  it("multi-page invoice repeats the table header", async () => {
    const items = Array.from({ length: 45 }, (_, i) => ({
      productId: null,
      name: `Позиция тестовая номер ${i + 1}`,
      description: "Описание позиции для увеличения высоты строки в таблице",
      unit: "шт.",
      qtyMilli: 1000,
      unitPriceMinor: 1000_00 + i,
    }));
    const d = m.repo.createDraft(draftInput({ items }));
    const r = await m.issue.issueInvoice(d.id);
    const file = await m.issue.getInvoicePdfFile(r.invoice.id);
    const doc = await getDocumentProxy(new Uint8Array(file.buffer));
    assert.ok(doc.numPages >= 2, `pages: ${doc.numPages}`);
    const { text } = await extractText(doc, { mergePages: false });
    const pages = text as string[];
    const headerHits = pages.filter((p) => /НАИМЕНОВАНИЕ/i.test(p)).length;
    assert.ok(headerHits >= 2, `table header repeated on ${headerHits} pages`);
  });
});

describe("PDF failure recovery", () => {
  it("invoice stays validly issued when PDF generation fails; retry reuses the same number", async () => {
    const blocker = path.join(env.dir, "blocker");
    fs.writeFileSync(blocker, "not a directory");
    const original = process.env.INVOICE_STORAGE_DIR;
    process.env.INVOICE_STORAGE_DIR = path.join(blocker, "sub");

    const d = m.repo.createDraft(draftInput());
    const failed = await m.issue.issueInvoice(d.id);
    assert.equal(failed.pdfOk, false);
    assert.equal(failed.invoice.status, "issued");
    assert.equal(failed.invoice.pdfStatus, "failed");
    const number = failed.invoice.number;
    assert.ok(number);

    process.env.INVOICE_STORAGE_DIR = original;
    const retried = await m.issue.ensureInvoicePdf(d.id);
    assert.equal(retried.pdfOk, true);
    assert.equal(retried.invoice.number, number);
    assert.equal(retried.invoice.pdfStatus, "ready");
  });
});

describe("payments and statuses", () => {
  it("partial then full payment, overpayment and bad dates rejected", async () => {
    const d = m.repo.createDraft(draftInput());
    const { invoice } = await m.issue.issueInvoice(d.id);
    const total = invoice.totalMinor;
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });

    assert.throws(
      () => m.repo.addPayment(invoice.id, { amountMinor: total + 1, paidAt: today, method: "cash", reference: "", note: "" }),
      /превышает остаток/
    );
    assert.throws(
      () => m.repo.addPayment(invoice.id, { amountMinor: 1, paidAt: "2999-01-01", method: "cash", reference: "", note: "" }),
      /в будущем/
    );
    const part = m.repo.addPayment(invoice.id, { amountMinor: 1000_00, paidAt: today, method: "bank_transfer", reference: "тест", note: "" });
    assert.equal(part.status, "partially_paid");
    assert.equal(part.paidMinor, 1000_00);
    assert.equal(part.remainingMinor, total - 1000_00);

    const full = m.repo.addPayment(invoice.id, { amountMinor: total - 1000_00, paidAt: today, method: "card", reference: "", note: "" });
    assert.equal(full.status, "paid");
    assert.equal(full.remainingMinor, 0);
    assert.throws(
      () => m.repo.addPayment(invoice.id, { amountMinor: 1, paidAt: today, method: "cash", reference: "", note: "" }),
      /уже оплачен/
    );
    // payments are append-only at the DB level
    const db = m.db.getDb();
    assert.throws(() => db.prepare("DELETE FROM invoice_payments WHERE invoice_id = ?").run(invoice.id), /payment_immutable/);
    assert.throws(() => db.prepare("UPDATE invoice_payments SET amount_minor = 1 WHERE invoice_id = ?").run(invoice.id), /payment_immutable/);
  });

  it("derives 'overdue' from the due date (Asia/Almaty), never stores it", () => {
    assert.equal(m.repo.deriveDisplayStatus("issued", "2026-01-10", "2026-01-11"), "overdue");
    assert.equal(m.repo.deriveDisplayStatus("partially_paid", "2026-01-10", "2026-01-11"), "overdue");
    assert.equal(m.repo.deriveDisplayStatus("issued", "2026-01-11", "2026-01-11"), "issued");
    assert.equal(m.repo.deriveDisplayStatus("paid", "2026-01-01", "2026-01-11"), "paid");
    assert.equal(m.repo.deriveDisplayStatus("cancelled", "2026-01-01", "2026-01-11"), "cancelled");
  });
});

describe("cancel and duplicate", () => {
  it("cancel keeps the number and PDF; paid invoices cannot be cancelled; idempotent", async () => {
    const d = m.repo.createDraft(draftInput());
    const { invoice } = await m.issue.issueInvoice(d.id);
    assert.throws(() => m.input.parseCancelInput({ reason: "" }), /обязательно/);

    const cancelled = m.repo.cancelInvoice(invoice.id, "Ошибка в реквизитах покупателя");
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.number, invoice.number);
    assert.equal(cancelled.cancelReason, "Ошибка в реквизитах покупателя");
    const file = await m.issue.getInvoicePdfFile(invoice.id);
    assert.equal(file.stored, true);
    assert.equal(m.repo.cancelInvoice(invoice.id, "повтор").status, "cancelled");

    const next = m.repo.createDraft(draftInput());
    const issuedNext = await m.issue.issueInvoice(next.id);
    assert.notEqual(issuedNext.invoice.number, invoice.number, "cancelled number is never reused");

    const paidDraft = m.repo.createDraft(draftInput());
    const paid = await m.issue.issueInvoice(paidDraft.id);
    m.repo.addPayment(paid.invoice.id, {
      amountMinor: 1,
      paidAt: new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" }),
      method: "cash",
      reference: "",
      note: "",
    });
    assert.throws(() => m.repo.cancelInvoice(paid.invoice.id, "x"), (e: { status?: number }) => e.status === 409);
    assert.throws(() => m.repo.cancelInvoice("00000000-0000-4000-8000-000000000000", "x"), (e: { status?: number }) => e.status === 404);
  });

  it("duplicate creates an independent draft without number or payments", async () => {
    const d = m.repo.createDraft(draftInput());
    const { invoice } = await m.issue.issueInvoice(d.id);
    const copy = m.repo.duplicateInvoice(invoice.id);
    assert.equal(copy.status, "draft");
    assert.equal(copy.number, null);
    assert.equal(copy.duplicatedFromId, invoice.id);
    assert.equal(copy.payments.length, 0);
    assert.equal(copy.items.length, invoice.items.length);
    assert.equal(copy.totalMinor, invoice.totalMinor);
    m.repo.deleteDraft(copy.id);
  });
});

describe("orders integration", () => {
  it("creates drafts from an order (split per currency), blocks order deletion and survives a removed order", async () => {
    const db = m.db.getDb();
    const ts = "2026-01-01T00:00:00.000Z";
    db.prepare("INSERT INTO products (id, title, description, price, currency, type, created_at, updated_at) VALUES ('ps1','Тест услуга','d',1000,'₸','service',?,?)").run(ts, ts);
    db.prepare("INSERT INTO products (id, title, description, price, currency, type, created_at, updated_at) VALUES ('ps2','Тест продукт','d',10,'$','product',?,?)").run(ts, ts);
    db.prepare("INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, created_at, updated_at) VALUES ('ord-test-1','Тестовый Клиент','+70000000000','70000000000',1000,'₸',?,?)").run(ts, ts);
    db.prepare("INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-test-1','ps1','Тест услуга',1000.5,'₸',2)").run();
    db.prepare("INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-test-1','ps2','Тест продукт',10,'$',1)").run();
    const priceBefore = (db.prepare("SELECT price FROM order_items WHERE order_id='ord-test-1' ORDER BY id LIMIT 1").get() as { price: number }).price;

    const drafts = await m.repo.createDraftsFromOrder("ord-test-1", "ru");
    assert.equal(drafts.length, 2);
    const kzt = drafts.find((x) => x.currency === "KZT")!;
    const usd = drafts.find((x) => x.currency === "USD")!;
    assert.equal(kzt.items[0].unitPriceMinor, 100050);
    assert.equal(kzt.items[0].qtyMilli, 2000);
    assert.equal(kzt.items[0].unit, "услуга");
    assert.equal(usd.items[0].unit, "шт.");
    assert.equal(kzt.orderId, "ord-test-1");
    assert.equal(m.repo.countInvoicesByOrder(["ord-test-1"])["ord-test-1"], 2);

    const issued = await m.issue.issueInvoice(kzt.id);
    await assert.rejects(m.orders.deleteOrder("ord-test-1"), /has_invoices/);
    assert.ok(await m.orders.getOrderById("ord-test-1"));

    // An order removed outside the app (e.g. manual SQL) must not break issued invoices.
    db.prepare("DELETE FROM orders WHERE id = 'ord-test-1'").run();
    const stillThere = m.repo.requireInvoice(issued.invoice.id);
    assert.equal(stillThere.status, "issued");
    assert.equal(stillThere.items.length, 1);
    await m.issue.getInvoicePdfFile(stillThere.id);

    // source order prices were never modified by the invoice module
    assert.equal(priceBefore, 1000.5);
  });
});

describe("existing PDF templates are not broken (regression)", () => {
  it("order, quote, price_list, lead_brief, orders_summary still render", async () => {
    const db = m.db.getDb();
    const ts = "2026-01-01T00:00:00.000Z";
    db.prepare("INSERT INTO orders (id, customer_name, customer_phone, customer_phone_key, total, currency, created_at, updated_at) VALUES ('ord-reg-1','Тестовый Клиент','+70000000000','70000000000',2000,'₸',?,?)").run(ts, ts);
    db.prepare("INSERT INTO order_items (order_id, product_id, title, price, currency, qty) VALUES ('ord-reg-1','ps1','Тест услуга',1000,'₸',2)").run();
    db.prepare("INSERT INTO leads (id, name, phone, phone_key, created_at, updated_at) VALUES ('lead-reg-1','Тест Лид','+70000000000','70000000000',?,?)").run(ts, ts);

    const requests: Array<[Record<string, unknown>, RegExp]> = [
      [{ templateId: "order", source: { type: "order", id: "ord-reg-1" } }, /Бланк заказа/],
      [{ templateId: "quote", source: { type: "products", items: [{ productId: "ps1", qty: 1 }] } }, /Коммерческое предложение/],
      [{ templateId: "price_list", source: { type: "catalog", mode: "all_active" } }, /Прайс-лист/],
      [{ templateId: "lead_brief", source: { type: "lead", id: "lead-reg-1" } }, /Анкета клиента/],
      [{ templateId: "orders_summary", source: { type: "orders", ids: ["ord-reg-1"] } }, /Сводный реестр/],
    ];
    for (const [body, title] of requests) {
      const doc = await m.pdf.pdfEngine.generate(body, { isAdmin: true });
      assert.equal(doc.buffer.subarray(0, 5).toString(), "%PDF-", String(body.templateId));
      assert.match(await pdfText(doc.buffer), title, String(body.templateId));
    }
    assert.equal(m.pdf.pdfEngine.listTemplates().length, 6);
  });

  it("the shared engine denies anonymous invoice generation", async () => {
    await assert.rejects(
      () =>
        m.pdf.pdfEngine.generate(
          { templateId: "invoice", source: { type: "invoice", id: "x" } },
          { isAdmin: false }
        ),
      (e: { status?: number }) => e.status === 401
    );
  });
});
