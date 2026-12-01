import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createTestEnv, type TestEnv } from "../invoices/helpers";

type Mods = {
  db: typeof import("@/lib/db");
  orders: typeof import("@/lib/orders");
  products: typeof import("@/lib/products");
  currency: typeof import("@/lib/currency");
  http: typeof import("@/lib/http");
};

let env: TestEnv;
let m: Mods;

const customer = {
  customerName: "Тест Клиент",
  customerPhone: "+7 701 111 22 33",
  channel: "whatsapp" as const,
};

function seedProduct(id: string, price: number, currency = "₸", active = 1) {
  const now = new Date().toISOString();
  m.db
    .getDb()
    .prepare(
      `INSERT INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at)
       VALUES (?, ?, 'd', ?, ?, 'service', '[]', ?, ?, ?)`
    )
    .run(id, `Товар ${id}`, price, currency, active, now, now);
}

async function expectError(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: Error) => error.message === code);
}

before(async () => {
  env = createTestEnv();
  m = {
    db: await import("@/lib/db"),
    orders: await import("@/lib/orders"),
    products: await import("@/lib/products"),
    currency: await import("@/lib/currency"),
    http: await import("@/lib/http"),
  };
  m.db.getDb();
});

after(() => {
  m.db.closeDb();
  env.cleanup();
});

beforeEach(() => {
  const db = m.db.getDb();
  db.exec("DELETE FROM order_items; DELETE FROM orders; DELETE FROM products; DELETE FROM clients;");
  seedProduct("a", 100_000);
  seedProduct("b", 25_000);
  seedProduct("usd", 100, "$");
  seedProduct("off", 50_000, "₸", 0);
});

describe("createOrder", () => {
  it("prices items from the catalog, ignoring client-side values", async () => {
    const order = await m.orders.createOrder({
      ...customer,
      items: [
        { productId: "a", qty: 2 },
        { productId: "b", qty: 1 },
      ],
    });
    assert.equal(order.total, 225_000);
    assert.equal(order.currency, "₸");
    assert.equal(order.status, "new");
  });

  it("merges valid duplicate lines and rejects invalid or over-limit quantities without silent clamping", async () => {
    const merged = await m.orders.createOrder({
      ...customer,
      items: [
        { productId: "a", qty: 2 },
        { productId: "a", qty: 3 },
        { productId: "b", qty: 4 },
      ],
    });
    const qty = Object.fromEntries(merged.items.map((i) => [i.productId, i.qty]));
    assert.deepEqual(qty, { a: 5, b: 4 });
    assert.equal(merged.total, 600_000);

    await expectError(
      m.orders.createOrder({ ...customer, items: [{ productId: "a", qty: 1000 }] }),
      "qty_limit_exceeded"
    );
    await expectError(
      m.orders.createOrder({
        ...customer,
        items: [
          { productId: "a", qty: 15 },
          { productId: "a", qty: 6 },
        ],
      }),
      "qty_limit_exceeded"
    );
    for (const badQty of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      await expectError(
        m.orders.createOrder({ ...customer, items: [{ productId: "b", qty: badQty }] }),
        "invalid_qty"
      );
    }
  });

  it("rejects inactive and unknown products", async () => {
    await expectError(
      m.orders.createOrder({ ...customer, items: [{ productId: "off", qty: 1 }] }),
      "unavailable_items"
    );
    await expectError(
      m.orders.createOrder({ ...customer, items: [{ productId: "nope", qty: 1 }] }),
      "unavailable_items"
    );
  });

  it("detects a price change against the total the customer saw", async () => {
    await expectError(
      m.orders.createOrder({
        ...customer,
        expectedTotal: 90_000,
        expectedCurrency: "₸",
        items: [{ productId: "a", qty: 1 }],
      }),
      "price_changed"
    );
    const ok = await m.orders.createOrder({
      ...customer,
      expectedTotal: 100_000,
      expectedCurrency: "KZT",
      items: [{ productId: "a", qty: 1 }],
    });
    assert.equal(ok.total, 100_000);
  });

  it("rejects mixed currencies instead of converting at fixed rates", async () => {
    await expectError(
      m.orders.createOrder({
        ...customer,
        items: [
          { productId: "a", qty: 1 },
          { productId: "usd", qty: 1 },
        ],
      }),
      "mixed_currency"
    );
  });

  it("rejects more than 30 distinct products", async () => {
    for (let i = 0; i < 31; i += 1) seedProduct(`x${i}`, 1_000);
    const items = Array.from({ length: 31 }, (_, i) => ({ productId: `x${i}`, qty: 1 }));
    await expectError(m.orders.createOrder({ ...customer, items }), "too_many_items");
    const order = await m.orders.createOrder({ ...customer, items: items.slice(0, 30) });
    assert.equal(order.items.length, 30);
  });

  it("validates the phone and sanitizes the customer name", async () => {
    await expectError(
      m.orders.createOrder({ ...customer, customerPhone: "12345", items: [{ productId: "a", qty: 1 }] }),
      "invalid_customer"
    );
    await expectError(
      m.orders.createOrder({ ...customer, customerName: "\u0000\u200b  ", items: [{ productId: "a", qty: 1 }] }),
      "invalid_customer"
    );
    const order = await m.orders.createOrder({
      ...customer,
      customerName: `  Иван\u0000\u200b\n${"Я".repeat(500)}`,
      items: [{ productId: "a", qty: 1 }],
    });
    assert.equal(order.customerName.length, 120);
    assert.ok(order.customerName.startsWith("Иван Я"));
    assert.doesNotMatch(order.customerName, /[\u0000\u200b\n]/);
  });

  it("is idempotent per phone and key", async () => {
    const first = await m.orders.createOrder({
      ...customer,
      idempotencyKey: "ord-1",
      items: [{ productId: "a", qty: 1 }],
    });
    const replay = await m.orders.createOrder({
      ...customer,
      channel: "telegram",
      idempotencyKey: "ord-1",
      items: [{ productId: "a", qty: 1 }],
    });
    assert.equal(replay.id, first.id);
    assert.equal(replay.channel, "telegram");
    const count = m.db.getDb().prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number };
    assert.equal(count.c, 1);
  });

  it("keeps the item snapshot after the product is changed or deleted", async () => {
    const order = await m.orders.createOrder({ ...customer, items: [{ productId: "a", qty: 1 }] });
    await m.products.updateProduct("a", { price: 1, title: "Новое имя" });
    await m.products.deleteProduct("a");
    const stored = await m.orders.getOrderById(order.id);
    assert.equal(stored?.items[0].title, "Товар a");
    assert.equal(stored?.total, 100_000);
  });
});

describe("order status and deletion", () => {
  it("detects concurrent status edits", async () => {
    const order = await m.orders.createOrder({ ...customer, items: [{ productId: "a", qty: 1 }] });
    await m.orders.updateOrderStatus(order.id, "processing", { ifUpdatedAt: order.updatedAt });
    await expectError(
      m.orders.updateOrderStatus(order.id, "done", { ifUpdatedAt: order.updatedAt }),
      "conflict"
    );
  });

  it("refuses to delete an order referenced by an invoice", async () => {
    const db = m.db.getDb();
    db.exec("CREATE TABLE IF NOT EXISTS invoices (id TEXT PRIMARY KEY, order_id TEXT)");
    try {
      const linked = await m.orders.createOrder({ ...customer, items: [{ productId: "a", qty: 1 }] });
      const free = await m.orders.createOrder({ ...customer, items: [{ productId: "b", qty: 1 }] });
      db.prepare("INSERT INTO invoices (id, order_id) VALUES ('inv-1', ?)").run(linked.id);

      await expectError(m.orders.deleteOrder(linked.id), "has_invoices");
      assert.ok(await m.orders.getOrderById(linked.id));
      assert.equal(await m.orders.deleteOrder(free.id), true);
    } finally {
      db.exec("DROP TABLE invoices");
    }
  });
});

describe("currency helpers", () => {
  it("accepts only supported currencies", () => {
    assert.equal(m.currency.parseSupportedCurrency("KZT"), "₸");
    assert.equal(m.currency.parseSupportedCurrency(" usd "), "$");
    assert.equal(m.currency.parseSupportedCurrency("₽"), "₽");
    assert.equal(m.currency.parseSupportedCurrency("€"), null);
    assert.equal(m.currency.parseSupportedCurrency("EUR"), null);
    assert.equal(m.currency.parseSupportedCurrency(5), null);
  });

  it("detects mixed currencies across aliases", () => {
    assert.equal(m.currency.hasMixedCurrencies([{ currency: "₸" }, { currency: "KZT" }]), false);
    assert.equal(m.currency.hasMixedCurrencies([{ currency: "₸" }, { currency: "$" }]), true);
  });
});

describe("rejectCrossOrigin", () => {
  const url = "http://shop.test/api/orders/x";

  it("allows same-origin and non-browser requests", () => {
    const same = new Request(url, {
      method: "DELETE",
      headers: { host: "shop.test", origin: "http://shop.test", "sec-fetch-site": "same-origin" },
    });
    assert.equal(m.http.rejectCrossOrigin(same), null);
    assert.equal(m.http.rejectCrossOrigin(new Request(url, { method: "DELETE", headers: { host: "shop.test" } })), null);
  });

  it("blocks cross-site requests", () => {
    const evil = new Request(url, {
      method: "DELETE",
      headers: { host: "shop.test", origin: "https://evil.example", "sec-fetch-site": "cross-site" },
    });
    assert.equal(m.http.rejectCrossOrigin(evil)?.status, 403);
    const spoofedSite = new Request(url, {
      method: "DELETE",
      headers: { host: "shop.test", origin: "https://evil.example" },
    });
    assert.equal(m.http.rejectCrossOrigin(spoofedSite)?.status, 403);
  });
});
