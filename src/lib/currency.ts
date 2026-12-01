import { majorToMinor, MINOR_FACTOR } from "@/lib/invoices/money";

export type DisplayCurrency = "KZT" | "USD" | "RUB";

export const CURRENCIES: {
  code: DisplayCurrency;
  symbol: string;
  labelRu: string;
  labelKk: string;
}[] = [
  { code: "KZT", symbol: "₸", labelRu: "Тенге", labelKk: "Теңге" },
  { code: "USD", symbol: "$", labelRu: "Доллары", labelKk: "Доллар" },
  { code: "RUB", symbol: "₽", labelRu: "Рубли", labelKk: "Рубль" },
];

const CURRENCY_ORDER: DisplayCurrency[] = ["KZT", "USD", "RUB"];

const CURRENCY_ALIASES: Record<string, DisplayCurrency> = {
  KZT: "KZT",
  "₸": "KZT",
  ТЕНГЕ: "KZT",
  USD: "USD",
  $: "USD",
  ДОЛЛАР: "USD",
  ДОЛЛАРЫ: "USD",
  RUB: "RUB",
  "₽": "RUB",
  RUR: "RUB",
  РУБ: "RUB",
  РУБЛИ: "RUB",
};

export function normalizeCurrencyCode(
  value: string | undefined | null
): DisplayCurrency {
  const v = String(value || "").trim().toUpperCase();
  return CURRENCY_ALIASES[v] ?? "KZT";
}

/** Canonical currency symbol for supported currencies, `null` for anything else. */
export function parseSupportedCurrency(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = CURRENCY_ALIASES[value.trim().toUpperCase()];
  return code ? currencySymbol(code) : null;
}

export function hasMixedCurrencies(
  lines: ReadonlyArray<{ currency?: string }>
): boolean {
  if (lines.length < 2) return false;
  const first = normalizeCurrencyCode(lines[0].currency);
  return lines.some((line) => normalizeCurrencyCode(line.currency) !== first);
}

export function currencySymbol(code: DisplayCurrency): string {
  return CURRENCIES.find((c) => c.code === code)?.symbol || "₸";
}

export type CurrencyBucketTotal = {
  currency: DisplayCurrency;
  symbol: string;
  /** Exact integer minor units (1/100) accumulated via BigInt */
  totalMinor: number;
  /** Major units derived from exact minor units */
  total: number;
};

/**
 * Exact integer (BigInt) line accumulation grouped strictly per currency.
 * Never converts or sums across KZT, USD, and RUB without an authoritative FX rate.
 */
export function groupMonetaryLinesByCurrency(
  lines: ReadonlyArray<{ price: number; qty: number; currency?: string }>
): CurrencyBucketTotal[] {
  const buckets = new Map<DisplayCurrency, bigint>();

  for (const line of lines) {
    const code = normalizeCurrencyCode(line.currency);
    const unitMinor = majorToMinor(Number(line.price) || 0);
    const qty = Math.max(0, Math.trunc(Number(line.qty) || 0));
    const lineMinor = BigInt(unitMinor) * BigInt(qty);
    buckets.set(code, (buckets.get(code) ?? BigInt(0)) + lineMinor);
  }

  const ordered: CurrencyBucketTotal[] = [];
  for (const code of CURRENCY_ORDER) {
    const minorBig = buckets.get(code);
    if (minorBig === undefined) continue;
    const totalMinor = Number(minorBig);
    ordered.push({
      currency: code,
      symbol: currencySymbol(code),
      totalMinor,
      total: totalMinor / MINOR_FACTOR,
    });
  }
  return ordered;
}

/**
 * Exact integer (BigInt) line accumulation for a single currency.
 * Throws `mixed_currency` if lines span more than one currency — never converts with fake rates.
 */
export function sumSingleCurrencyLines(
  lines: ReadonlyArray<{ price: number; qty: number; currency?: string }>
): { total: number; totalMinor: number; currency: string; code: DisplayCurrency } {
  if (lines.length === 0) {
    return { total: 0, totalMinor: 0, currency: "₸", code: "KZT" };
  }
  if (hasMixedCurrencies(lines)) {
    throw new Error("mixed_currency");
  }

  const code = normalizeCurrencyCode(lines[0].currency);
  let totalMinorBig = BigInt(0);
  for (const line of lines) {
    const unitMinor = majorToMinor(Number(line.price) || 0);
    const qty = Math.max(0, Math.trunc(Number(line.qty) || 0));
    totalMinorBig += BigInt(unitMinor) * BigInt(qty);
  }
  const totalMinor = Number(totalMinorBig);
  return {
    total: totalMinor / MINOR_FACTOR,
    totalMinor,
    currency: lines[0].currency || currencySymbol(code),
    code,
  };
}

/**
 * Safe summary for UI/cart callers: uses exact integer math when all lines share a currency.
 * When lines have mixed currencies, returns `mixed: true` and grouped `byCurrency` totals
 * WITHOUT fabricating a converted sum in KZT.
 */
export function sumMonetaryLines(
  lines: ReadonlyArray<{ price: number; qty: number; currency?: string }>
): {
  total: number;
  totalMinor: number;
  currency: string;
  mixed: boolean;
  byCurrency: CurrencyBucketTotal[];
} {
  if (lines.length === 0) {
    return { total: 0, totalMinor: 0, currency: "₸", mixed: false, byCurrency: [] };
  }

  const byCurrency = groupMonetaryLinesByCurrency(lines);
  if (byCurrency.length === 1) {
    const only = byCurrency[0];
    return {
      total: only.total,
      totalMinor: only.totalMinor,
      currency: lines[0].currency || only.symbol,
      mixed: false,
      byCurrency,
    };
  }

  return {
    total: 0,
    totalMinor: 0,
    currency: "",
    mixed: true,
    byCurrency,
  };
}

/**
 * Formats an exact minor-unit integer amount in its own currency (no FX conversion).
 */
export function formatMinorCurrency(
  minor: number,
  currency: DisplayCurrency | string
): string {
  const code = normalizeCurrencyCode(currency);
  const meta = CURRENCIES.find((c) => c.code === code) || CURRENCIES[0];
  const negative = minor < 0;
  const abs = Math.abs(Math.round(minor));
  const major = Math.floor(abs / MINOR_FACTOR);
  const frac = abs % MINOR_FACTOR;
  const majorStr = major.toLocaleString("ru-RU");
  const numStr =
    frac > 0
      ? `${majorStr},${String(frac).padStart(2, "0")}`
      : majorStr;
  return `${negative ? "-" : ""}${numStr} ${meta.symbol}`;
}

/**
 * Formats a product price strictly in its own currency (no fake FX conversion).
 */
export function formatDisplayPrice(
  amount: number,
  productCurrency: string,
  _displayCurrency?: DisplayCurrency
): string {
  void _displayCurrency;
  const code = normalizeCurrencyCode(productCurrency);
  const minor = majorToMinor(Number.isFinite(amount) && amount >= 0 ? amount : 0);
  return formatMinorCurrency(minor, code);
}
