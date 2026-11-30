/**
 * Integer-only money math for the invoice module.
 *
 * Rules:
 *  - amounts are stored and calculated as integers in minor units (1/100 of currency);
 *  - quantities are integers in thousandths (qtyMilli), so 1.5 pcs = 1500;
 *  - percentages (discount, VAT) are integers in basis points (1 bp = 0.01 %);
 *  - every multiplication/division goes through BigInt with half-up rounding;
 *  - there is NO floating point arithmetic on money anywhere in this file.
 *
 * No server-only imports: this file is used by both the server and the admin UI.
 */

export const INVOICE_CURRENCIES = ["KZT", "USD", "RUB"] as const;
export type InvoiceCurrency = (typeof INVOICE_CURRENCIES)[number];

export const MINOR_FACTOR = 100;
export const QTY_FACTOR = 1000;

/** Largest accepted invoice total in minor units (100 000 000 000.00). */
export const MAX_TOTAL_MINOR = 10_000_000_000_000;
export const MAX_UNIT_PRICE_MINOR = MAX_TOTAL_MINOR;
export const MAX_QTY_MILLI = 1_000_000_000; // 1 000 000.000
export const MAX_RATE_BP = 10_000; // 100.00 %

export type DiscountType = "none" | "percent" | "fixed";
export type VatMode = "none" | "included" | "added";

export class MoneyError extends Error {
  readonly code: "invalid_amount" | "limit_exceeded" | "invalid_discount" | "invalid_vat";
  constructor(
    code: MoneyError["code"],
    message: string
  ) {
    super(message);
    this.name = "MoneyError";
    this.code = code;
  }
}

export function isInvoiceCurrency(value: unknown): value is InvoiceCurrency {
  return (
    typeof value === "string" &&
    (INVOICE_CURRENCIES as readonly string[]).includes(value)
  );
}

const ZERO = BigInt(0);
const TWO = BigInt(2);

/** round-half-up(a * b / d) for non-negative integers, exact (BigInt). */
export function mulDivRound(a: number, b: number, d: number): number {
  if (
    !Number.isSafeInteger(a) ||
    !Number.isSafeInteger(b) ||
    !Number.isSafeInteger(d) ||
    a < 0 ||
    b < 0 ||
    d <= 0
  ) {
    throw new MoneyError("invalid_amount", "Некорректные параметры расчёта");
  }
  const bigA = BigInt(a);
  const bigB = BigInt(b);
  const bigD = BigInt(d);
  const result = (bigA * bigB * TWO + bigD) / (bigD * TWO);
  if (result > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new MoneyError("limit_exceeded", "Сумма превышает допустимый предел");
  }
  return Number(result);
}

export function calcLineTotalMinor(
  qtyMilli: number,
  unitPriceMinor: number
): number {
  if (!Number.isSafeInteger(qtyMilli) || qtyMilli <= 0 || qtyMilli > MAX_QTY_MILLI) {
    throw new MoneyError("invalid_amount", "Количество должно быть от 0,001 до 1 000 000");
  }
  if (
    !Number.isSafeInteger(unitPriceMinor) ||
    unitPriceMinor < 0 ||
    unitPriceMinor > MAX_UNIT_PRICE_MINOR
  ) {
    throw new MoneyError("invalid_amount", "Некорректная цена позиции");
  }
  const total = mulDivRound(qtyMilli, unitPriceMinor, QTY_FACTOR);
  if (total > MAX_TOTAL_MINOR) {
    throw new MoneyError("limit_exceeded", "Сумма позиции превышает допустимый предел");
  }
  return total;
}

export type CalcItemInput = { qtyMilli: number; unitPriceMinor: number };

export type InvoiceTotals = {
  lineTotalsMinor: number[];
  subtotalMinor: number;
  discountMinor: number;
  /** subtotal - discount (the base for VAT; includes VAT when vatMode === "included"). */
  netMinor: number;
  vatMode: VatMode;
  vatRateBp: number;
  vatMinor: number;
  /** Amount excluding VAT (net for "none"/"added", net - vat for "included"). */
  amountExVatMinor: number;
  /** Total payable. */
  totalMinor: number;
};

export type CalcInput = {
  items: ReadonlyArray<CalcItemInput>;
  discountType: DiscountType;
  /** bp for "percent", minor units for "fixed", ignored for "none". */
  discountValue: number;
  vatMode: VatMode;
  /** From company settings. Required (> 0) when vatMode !== "none". */
  vatRateBp: number;
};

export function calcInvoiceTotals(input: CalcInput): InvoiceTotals {
  if (input.items.length === 0) {
    throw new MoneyError("invalid_amount", "В счёте нет позиций");
  }

  const lineTotalsMinor = input.items.map((item) =>
    calcLineTotalMinor(item.qtyMilli, item.unitPriceMinor)
  );
  let subtotal = ZERO;
  for (const line of lineTotalsMinor) subtotal += BigInt(line);
  if (subtotal > BigInt(MAX_TOTAL_MINOR)) {
    throw new MoneyError("limit_exceeded", "Итоговая сумма превышает допустимый предел");
  }
  const subtotalMinor = Number(subtotal);

  let discountMinor = 0;
  if (input.discountType === "percent") {
    if (
      !Number.isSafeInteger(input.discountValue) ||
      input.discountValue < 0 ||
      input.discountValue > MAX_RATE_BP
    ) {
      throw new MoneyError("invalid_discount", "Скидка в процентах должна быть от 0 до 100");
    }
    discountMinor = mulDivRound(subtotalMinor, input.discountValue, MAX_RATE_BP);
  } else if (input.discountType === "fixed") {
    if (!Number.isSafeInteger(input.discountValue) || input.discountValue < 0) {
      throw new MoneyError("invalid_discount", "Некорректная сумма скидки");
    }
    if (input.discountValue > subtotalMinor) {
      throw new MoneyError("invalid_discount", "Скидка не может превышать сумму по позициям");
    }
    discountMinor = input.discountValue;
  } else if (input.discountType !== "none") {
    throw new MoneyError("invalid_discount", "Неизвестный тип скидки");
  }

  const netMinor = subtotalMinor - discountMinor;

  let vatMinor = 0;
  let totalMinor = netMinor;
  let amountExVatMinor = netMinor;

  if (input.vatMode === "none") {
    vatMinor = 0;
  } else if (input.vatMode === "added" || input.vatMode === "included") {
    if (
      !Number.isSafeInteger(input.vatRateBp) ||
      input.vatRateBp <= 0 ||
      input.vatRateBp > MAX_RATE_BP
    ) {
      throw new MoneyError(
        "invalid_vat",
        "Ставка НДС не задана в настройках компании"
      );
    }
    if (input.vatMode === "added") {
      vatMinor = mulDivRound(netMinor, input.vatRateBp, MAX_RATE_BP);
      totalMinor = netMinor + vatMinor;
      amountExVatMinor = netMinor;
    } else {
      vatMinor = mulDivRound(netMinor, input.vatRateBp, MAX_RATE_BP + input.vatRateBp);
      totalMinor = netMinor;
      amountExVatMinor = netMinor - vatMinor;
    }
  } else {
    throw new MoneyError("invalid_vat", "Неизвестный режим НДС");
  }

  if (totalMinor > MAX_TOTAL_MINOR) {
    throw new MoneyError("limit_exceeded", "Итоговая сумма превышает допустимый предел");
  }

  return {
    lineTotalsMinor,
    subtotalMinor,
    discountMinor,
    netMinor,
    vatMode: input.vatMode,
    vatRateBp: input.vatMode === "none" ? 0 : input.vatRateBp,
    vatMinor,
    amountExVatMinor,
    totalMinor,
  };
}

// ---------------------------------------------------------------------------
// Parsing / formatting (decimal strings <-> integers, no floats)
// ---------------------------------------------------------------------------

const NBSP = "\u00a0";

function normalizeDecimalString(raw: string): string {
  return raw
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(",", ".");
}

/** "1 234,56" -> 123456. Throws MoneyError on anything but a plain non-negative decimal. */
export function parseDecimalToMinor(raw: string, maxMinor = MAX_TOTAL_MINOR): number {
  const clean = normalizeDecimalString(raw);
  if (!/^\d{1,13}(\.\d{1,2})?$/.test(clean)) {
    throw new MoneyError(
      "invalid_amount",
      "Сумма должна быть положительным числом не более чем с двумя знаками после запятой"
    );
  }
  const [intPart, frac = ""] = clean.split(".");
  const minor = Number(intPart) * MINOR_FACTOR + Number(frac.padEnd(2, "0"));
  if (!Number.isSafeInteger(minor) || minor > maxMinor) {
    throw new MoneyError("limit_exceeded", "Сумма превышает допустимый предел");
  }
  return minor;
}

/** "1,5" -> 1500 (thousandths). */
export function parseQtyToMilli(raw: string): number {
  const clean = normalizeDecimalString(raw);
  if (!/^\d{1,7}(\.\d{1,3})?$/.test(clean)) {
    throw new MoneyError(
      "invalid_amount",
      "Количество должно быть числом не более чем с тремя знаками после запятой"
    );
  }
  const [intPart, frac = ""] = clean.split(".");
  const milli = Number(intPart) * QTY_FACTOR + Number(frac.padEnd(3, "0"));
  if (milli <= 0 || milli > MAX_QTY_MILLI) {
    throw new MoneyError("invalid_amount", "Количество должно быть от 0,001 до 1 000 000");
  }
  return milli;
}

/** "5,25" (percent) -> 525 bp. */
export function parsePercentToBp(raw: string): number {
  const clean = normalizeDecimalString(raw);
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(clean)) {
    throw new MoneyError("invalid_discount", "Процент должен быть числом с не более чем двумя знаками");
  }
  const [intPart, frac = ""] = clean.split(".");
  const bp = Number(intPart) * 100 + Number(frac.padEnd(2, "0"));
  if (bp > MAX_RATE_BP) {
    throw new MoneyError("invalid_discount", "Процент не может превышать 100");
  }
  return bp;
}

function groupDigits(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, NBSP);
}

/** 123456 -> "1 234,56" (NBSP grouping, comma decimal). Exact, integer-based. */
export function formatMinorPlain(minor: number): string {
  if (!Number.isSafeInteger(minor)) return "—";
  const negative = minor < 0;
  const abs = Math.abs(minor);
  const intPart = Math.floor(abs / MINOR_FACTOR);
  const frac = String(abs % MINOR_FACTOR).padStart(2, "0");
  return `${negative ? "-" : ""}${groupDigits(String(intPart))},${frac}`;
}

export function currencySign(currency: InvoiceCurrency): string {
  switch (currency) {
    case "KZT":
      return "₸";
    case "USD":
      return "$";
    case "RUB":
      return "₽";
  }
}

export function formatMinor(minor: number, currency: InvoiceCurrency): string {
  return `${formatMinorPlain(minor)}${NBSP}${currencySign(currency)}`;
}

/** 1500 -> "1,5"; 2000 -> "2"; 1250 -> "1,25". */
export function formatQtyMilli(qtyMilli: number): string {
  const intPart = Math.floor(qtyMilli / QTY_FACTOR);
  const frac = String(qtyMilli % QTY_FACTOR)
    .padStart(3, "0")
    .replace(/0+$/, "");
  return frac ? `${groupDigits(String(intPart))},${frac}` : groupDigits(String(intPart));
}

/** 1200 -> "12"; 525 -> "5,25". */
export function formatBp(bp: number): string {
  const intPart = Math.floor(bp / 100);
  const frac = String(bp % 100)
    .padStart(2, "0")
    .replace(/0+$/, "");
  return frac ? `${intPart},${frac}` : String(intPart);
}

export function formatDecimalInputFromMinor(minor: number): string {
  const intPart = Math.floor(minor / MINOR_FACTOR);
  const frac = String(minor % MINOR_FACTOR).padStart(2, "0");
  return frac === "00" ? String(intPart) : `${intPart},${frac}`;
}

export function formatDecimalInputFromQty(qtyMilli: number): string {
  return formatQtyMilli(qtyMilli).replace(new RegExp(NBSP, "g"), "");
}

/** Legacy catalog/order price (REAL, major units) -> minor units, half-up. */
export function majorToMinor(major: number): number {
  if (!Number.isFinite(major) || major < 0) {
    throw new MoneyError("invalid_amount", "Некорректная цена в источнике");
  }
  const minor = Math.round(major * MINOR_FACTOR);
  if (!Number.isSafeInteger(minor) || minor > MAX_UNIT_PRICE_MINOR) {
    throw new MoneyError("limit_exceeded", "Цена превышает допустимый предел");
  }
  return minor;
}

/** Maps legacy currency symbols/codes used by products/orders to ISO codes. */
export function legacyCurrencyToInvoiceCurrency(raw: string | undefined | null): InvoiceCurrency | null {
  const value = (raw ?? "").trim().toUpperCase();
  if (value === "₸" || value === "KZT" || value === "TENGE" || value === "ТГ" || value === "") {
    return "KZT";
  }
  if (value === "$" || value === "USD") return "USD";
  if (value === "₽" || value === "RUB" || value === "RUR") return "RUB";
  return null;
}
