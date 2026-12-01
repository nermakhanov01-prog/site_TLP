import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { amountInWords } from "@/lib/invoices/words";
import {
  addDaysIso,
  todayInAlmaty,
  validateBik,
  validateBinIin,
  validateInvoicePrefix,
  validateIsoDate,
  validateKbe,
  validateKnp,
  validateKzIban,
} from "@/lib/invoices/validators";

describe("amount in words: RU", () => {
  const cases: Array<[number, string]> = [
    [0, "Ноль тенге 00 тиын"],
    [100, "Один тенге 00 тиын"],
    [200, "Два тенге 00 тиын"],
    [12100, "Сто двадцать один тенге 00 тиын"],
    [100_000, "Одна тысяча тенге 00 тиын"],
    [200_000, "Две тысячи тенге 00 тиын"],
    [500_000, "Пять тысяч тенге 00 тиын"],
    [1_100_000, "Одиннадцать тысяч тенге 00 тиын"],
    [2_100_000, "Двадцать одна тысяча тенге 00 тиын"],
    [12_345_678, "Сто двадцать три тысячи четыреста пятьдесят шесть тенге 78 тиын"],
    [100_000_000, "Один миллион тенге 00 тиын"],
    [220_000_000, "Два миллиона двести тысяч тенге 00 тиын"],
    [1_000_000_000_00, "Один миллиард тенге 00 тиын"],
    [5, "Ноль тенге 05 тиын"],
  ];
  for (const [minor, expected] of cases) {
    it(`${minor} -> ${expected}`, () => {
      assert.equal(amountInWords(minor, "KZT", "ru"), expected);
    });
  }

  it("declines other currencies", () => {
    assert.equal(amountInWords(100, "USD", "ru"), "Один доллар США 00 центов");
    assert.equal(amountInWords(201, "USD", "ru"), "Два доллара США 01 цент");
    assert.equal(amountInWords(500, "RUB", "ru"), "Пять рублей 00 копеек");
    assert.equal(amountInWords(2102, "RUB", "ru"), "Двадцать один рубль 02 копейки");
  });
});

describe("amount in words: KK", () => {
  const cases: Array<[number, string]> = [
    [0, "Нөл теңге 00 тиын"],
    [100, "Бір теңге 00 тиын"],
    [12_345_678, "Жүз жиырма үш мың төрт жүз елу алты теңге 78 тиын"],
    [100_000, "Бір мың теңге 00 тиын"],
    [100_000_000, "Бір миллион теңге 00 тиын"],
  ];
  for (const [minor, expected] of cases) {
    it(`${minor} -> ${expected}`, () => {
      assert.equal(amountInWords(minor, "KZT", "kk"), expected);
    });
  }

  it("formats USD and RUB currencies accurately in Kazakh (RUB minor = копейка)", () => {
    assert.equal(amountInWords(502, "RUB", "kk"), "Бес рубль 02 копейка");
    assert.equal(amountInWords(100, "RUB", "kk"), "Бір рубль 00 копейка");
    assert.equal(amountInWords(250, "USD", "kk"), "Екі АҚШ доллары 50 цент");
  });
});

describe("amount in words: guards", () => {
  it("rejects negative and non-integer", () => {
    assert.throws(() => amountInWords(-1, "KZT", "ru"), RangeError);
    assert.throws(() => amountInWords(1.5, "KZT", "ru"), RangeError);
  });
});

/** Builds a synthetic number with a correct BIN/IIN check digit (test data only). */
function withBinCheckDigit(prefix11: string): string | null {
  const d = prefix11.split("").map(Number);
  let sum = 0;
  for (let i = 0; i < 11; i += 1) sum += d[i] * (i + 1);
  let c = sum % 11;
  if (c === 10) {
    sum = 0;
    for (let i = 0; i < 11; i += 1) sum += d[i] * (((i + 2) % 11) + 1);
    c = sum % 11;
    if (c === 10) return null;
  }
  return `${prefix11}${c}`;
}

describe("validators", () => {
  it("BIN/IIN checksum on synthetic numbers", () => {
    let validCount = 0;
    for (let i = 0; i < 200; i += 1) {
      const prefix = String(100000000000 + i * 7919).slice(0, 11).padStart(11, "0");
      const full = withBinCheckDigit(prefix);
      if (!full) continue;
      validCount += 1;
      assert.equal(validateBinIin(full), true, full);
      const wrong = full.slice(0, 11) + String((Number(full[11]) + 1) % 10);
      assert.equal(validateBinIin(wrong), false, wrong);
    }
    assert.ok(validCount > 100);
    assert.equal(validateBinIin("12345"), false);
    assert.equal(validateBinIin("abcdefghijkl"), false);
    assert.equal(validateBinIin(""), false);
  });

  it("IBAN mod-97 on a synthetic KZ IBAN", () => {
    const body = "0000000000000001"; // 16 chars, synthetic
    const rearranged = body + "KZ00";
    let rem = 0;
    for (const ch of rearranged) {
      const code = ch.charCodeAt(0);
      const piece = code >= 65 ? String(code - 55) : ch;
      for (const digit of piece) rem = (rem * 10 + Number(digit)) % 97;
    }
    const check = String(98 - rem).padStart(2, "0");
    const iban = `KZ${check}${body}`;
    assert.equal(validateKzIban(iban), true);
    assert.equal(validateKzIban(iban.replace(/(.{4})/g, "$1 ")), true);
    const broken = `KZ${String((Number(check) + 1) % 100).padStart(2, "0")}${body}`;
    assert.equal(validateKzIban(broken), false);
    assert.equal(validateKzIban("KZ12"), false);
    assert.equal(validateKzIban("DE89370400440532013000"), false);
  });

  it("BIK, Kbe, KNP, prefix, dates", () => {
    assert.equal(validateBik("ABCDKZKA"), true);
    assert.equal(validateBik("ABCDKZKAXXX"), true);
    assert.equal(validateBik("abc"), false);
    assert.equal(validateKbe("17"), true);
    assert.equal(validateKbe("1"), false);
    assert.equal(validateKnp("859"), true);
    assert.equal(validateKnp("85"), false);
    assert.equal(validateInvoicePrefix("TLP"), true);
    assert.equal(validateInvoicePrefix("tlp"), false);
    assert.equal(validateInvoicePrefix("TOO-LONG-PREFIX"), false);
    assert.equal(validateIsoDate("2026-02-29"), false);
    assert.equal(validateIsoDate("2028-02-29"), true);
    assert.equal(validateIsoDate("2026-13-01"), false);
    assert.equal(addDaysIso("2026-12-30", 5), "2027-01-04");
  });

  it("Almaty year boundary", () => {
    // 2026-12-31 20:00 UTC = 2027-01-01 01:00 Asia/Almaty (UTC+5)
    assert.equal(todayInAlmaty(new Date("2026-12-31T20:00:00Z")), "2027-01-01");
    assert.equal(todayInAlmaty(new Date("2026-12-31T18:59:00Z")), "2026-12-31");
  });
});
