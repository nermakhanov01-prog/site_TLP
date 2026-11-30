import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  calcInvoiceTotals,
  calcLineTotalMinor,
  formatBp,
  formatMinor,
  formatQtyMilli,
  majorToMinor,
  mulDivRound,
  parseDecimalToMinor,
  parsePercentToBp,
  parseQtyToMilli,
  MoneyError,
} from "@/lib/invoices/money";

describe("money: parsing and formatting", () => {
  it("parses decimals without floats", () => {
    assert.equal(parseDecimalToMinor("1 234,56"), 123456);
    assert.equal(parseDecimalToMinor("0,1"), 10);
    assert.equal(parseDecimalToMinor("19.99"), 1999);
    assert.equal(parseDecimalToMinor("1000"), 100000);
  });

  it("rejects invalid or oversize amounts", () => {
    for (const bad of ["", "-1", "1,234", "abc", "1e5", "1..2", "99999999999999"]) {
      assert.throws(() => parseDecimalToMinor(bad), MoneyError, bad);
    }
  });

  it("parses quantity and percent", () => {
    assert.equal(parseQtyToMilli("1,5"), 1500);
    assert.equal(parseQtyToMilli("2"), 2000);
    assert.equal(parseQtyToMilli("0,001"), 1);
    assert.throws(() => parseQtyToMilli("0"), MoneyError);
    assert.throws(() => parseQtyToMilli("1,2345"), MoneyError);
    assert.equal(parsePercentToBp("12"), 1200);
    assert.equal(parsePercentToBp("5,25"), 525);
    assert.throws(() => parsePercentToBp("101"), MoneyError);
  });

  it("formats exactly", () => {
    assert.equal(formatMinor(123456789, "KZT"), "1\u00a0234\u00a0567,89\u00a0₸");
    assert.equal(formatMinor(5, "USD"), "0,05\u00a0$");
    assert.equal(formatQtyMilli(1500), "1,5");
    assert.equal(formatQtyMilli(2000), "2");
    assert.equal(formatQtyMilli(1250), "1,25");
    assert.equal(formatBp(1200), "12");
    assert.equal(formatBp(525), "5,25");
  });

  it("converts legacy major prices to minor", () => {
    assert.equal(majorToMinor(150000), 15000000);
    assert.equal(majorToMinor(19.99), 1999);
    assert.equal(majorToMinor(0.29), 29);
  });
});

describe("money: rounding", () => {
  it("rounds half-up exactly", () => {
    assert.equal(mulDivRound(1, 1, 2), 1);
    assert.equal(mulDivRound(1, 1, 3), 0);
    assert.equal(mulDivRound(2, 1, 3), 1);
    assert.equal(mulDivRound(5, 1, 2), 3);
  });

  it("line total = round(qty * price)", () => {
    assert.equal(calcLineTotalMinor(1500, 10001), 15002); // 1.5 * 100.01 = 150.015 -> 150.02
    assert.equal(calcLineTotalMinor(1000, 12345), 12345);
    assert.equal(calcLineTotalMinor(333, 100), 33); // 0.333 * 1.00 = 0.333 -> 0.33
  });

  it("rejects invalid line input", () => {
    assert.throws(() => calcLineTotalMinor(0, 100), MoneyError);
    assert.throws(() => calcLineTotalMinor(1000, -1), MoneyError);
    assert.throws(() => calcLineTotalMinor(1.5, 100), MoneyError);
  });
});

describe("money: invoice totals", () => {
  const items = [
    { qtyMilli: 1000, unitPriceMinor: 10_000_00 },
    { qtyMilli: 2000, unitPriceMinor: 5_000_00 },
  ];

  it("no discount, no VAT", () => {
    const t = calcInvoiceTotals({
      items,
      discountType: "none",
      discountValue: 0,
      vatMode: "none",
      vatRateBp: 0,
    });
    assert.equal(t.subtotalMinor, 20_000_00);
    assert.equal(t.discountMinor, 0);
    assert.equal(t.vatMinor, 0);
    assert.equal(t.totalMinor, 20_000_00);
  });

  it("percent discount", () => {
    const t = calcInvoiceTotals({
      items,
      discountType: "percent",
      discountValue: 1000, // 10%
      vatMode: "none",
      vatRateBp: 0,
    });
    assert.equal(t.discountMinor, 2_000_00);
    assert.equal(t.totalMinor, 18_000_00);
  });

  it("fixed discount cannot exceed subtotal", () => {
    assert.throws(
      () =>
        calcInvoiceTotals({
          items,
          discountType: "fixed",
          discountValue: 20_000_01,
          vatMode: "none",
          vatRateBp: 0,
        }),
      MoneyError
    );
    const ok = calcInvoiceTotals({
      items,
      discountType: "fixed",
      discountValue: 20_000_00,
      vatMode: "none",
      vatRateBp: 0,
    });
    assert.equal(ok.totalMinor, 0);
  });

  it("VAT added on top (rate comes from the caller, never hardcoded)", () => {
    const t = calcInvoiceTotals({
      items,
      discountType: "none",
      discountValue: 0,
      vatMode: "added",
      vatRateBp: 1000, // synthetic 10 % test rate
    });
    assert.equal(t.vatMinor, 2_000_00);
    assert.equal(t.totalMinor, 22_000_00);
    assert.equal(t.amountExVatMinor, 20_000_00);
  });

  it("VAT included inside the price", () => {
    const t = calcInvoiceTotals({
      items: [{ qtyMilli: 1000, unitPriceMinor: 11_000_00 }],
      discountType: "none",
      discountValue: 0,
      vatMode: "included",
      vatRateBp: 1000,
    });
    assert.equal(t.totalMinor, 11_000_00);
    assert.equal(t.vatMinor, 1_000_00);
    assert.equal(t.amountExVatMinor, 10_000_00);
  });

  it("VAT mode requires a configured rate", () => {
    assert.throws(
      () =>
        calcInvoiceTotals({
          items,
          discountType: "none",
          discountValue: 0,
          vatMode: "added",
          vatRateBp: 0,
        }),
      MoneyError
    );
  });

  it("discount then VAT; invariants hold for many random cases", () => {
    let seed = 12345;
    const rnd = (n: number) => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed % n;
    };
    for (let i = 0; i < 500; i += 1) {
      const rows = Array.from({ length: 1 + rnd(5) }, () => ({
        qtyMilli: 1 + rnd(20000),
        unitPriceMinor: rnd(10_000_000),
      }));
      const mode = (["none", "included", "added"] as const)[rnd(3)];
      const discType = (["none", "percent", "fixed"] as const)[rnd(3)];
      const sub = rows.reduce(
        (s, r) => s + calcLineTotalMinor(r.qtyMilli, r.unitPriceMinor),
        0
      );
      const discValue =
        discType === "percent" ? rnd(10001) : discType === "fixed" ? rnd(sub + 1) : 0;
      const t = calcInvoiceTotals({
        items: rows,
        discountType: discType,
        discountValue: discValue,
        vatMode: mode,
        vatRateBp: 1 + rnd(3000),
      });
      assert.equal(t.subtotalMinor, sub);
      assert.equal(t.netMinor, t.subtotalMinor - t.discountMinor);
      assert.ok(Number.isSafeInteger(t.totalMinor) && t.totalMinor >= 0);
      if (mode === "added") assert.equal(t.totalMinor, t.netMinor + t.vatMinor);
      else assert.equal(t.totalMinor, t.netMinor);
      assert.equal(t.amountExVatMinor + (mode === "added" ? 0 : t.vatMinor), mode === "added" ? t.netMinor : t.netMinor);
    }
  });

  it("rejects empty invoices and overflow", () => {
    assert.throws(
      () =>
        calcInvoiceTotals({
          items: [],
          discountType: "none",
          discountValue: 0,
          vatMode: "none",
          vatRateBp: 0,
        }),
      MoneyError
    );
    assert.throws(
      () =>
        calcInvoiceTotals({
          items: [
            { qtyMilli: 1_000_000_000, unitPriceMinor: 10_000_000_000_000 },
          ],
          discountType: "none",
          discountValue: 0,
          vatMode: "none",
          vatRateBp: 0,
        }),
      MoneyError
    );
  });
});
