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

/** Approximate rates vs KZT */
const KZT_PER_UNIT: Record<DisplayCurrency, number> = {
  KZT: 1,
  USD: 510,
  RUB: 5.5,
};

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

export function normalizeCurrencyCode(value: string | undefined | null): DisplayCurrency {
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

export function currencySymbol(code: DisplayCurrency) {
  return CURRENCIES.find((c) => c.code === code)?.symbol || "₸";
}

export function toKzt(amount: number, from: DisplayCurrency) {
  return amount * (KZT_PER_UNIT[from] || 1);
}

export function convertCurrency(
  amount: number,
  from: DisplayCurrency,
  to: DisplayCurrency
) {
  if (from === to) return amount;
  const inKzt = toKzt(amount, from);
  const value = inKzt / (KZT_PER_UNIT[to] || 1);
  if (to === "USD") return Math.round(value * 100) / 100;
  return Math.round(value);
}

/**
 * Sums line items safely across single or mixed currencies.
 * If all items share the same currency, preserves that currency and exact total;
 * if mixed currencies are present, converts all lines to KZT ("₸").
 */
export function sumMonetaryLines(
  lines: ReadonlyArray<{ price: number; qty: number; currency?: string }>
): { total: number; currency: string } {
  if (lines.length === 0) {
    return { total: 0, currency: "₸" };
  }

  const firstCode = normalizeCurrencyCode(lines[0].currency);
  const allSame = lines.every(
    (line) => normalizeCurrencyCode(line.currency) === firstCode
  );

  if (allSame) {
    const rawTotal = lines.reduce(
      (sum, line) => sum + line.price * line.qty,
      0
    );
    const total =
      firstCode === "USD"
        ? Math.round(rawTotal * 100) / 100
        : Math.round(rawTotal);
    return { total, currency: lines[0].currency || currencySymbol(firstCode) };
  }

  const totalKzt = lines.reduce((sum, line) => {
    const code = normalizeCurrencyCode(line.currency);
    return sum + convertCurrency(line.price * line.qty, code, "KZT");
  }, 0);

  return { total: Math.round(totalKzt), currency: "₸" };
}

export function formatDisplayPrice(
  amount: number,
  productCurrency: string,
  displayCurrency: DisplayCurrency
) {
  const from = normalizeCurrencyCode(productCurrency);
  const meta = CURRENCIES.find((c) => c.code === displayCurrency) || CURRENCIES[0];
  const value = convertCurrency(amount, from, displayCurrency);
  const formatted =
    displayCurrency === "USD"
      ? value.toLocaleString("ru-RU", {
          minimumFractionDigits: value % 1 ? 2 : 0,
          maximumFractionDigits: 2,
        })
      : value.toLocaleString("ru-RU");
  return `${formatted} ${meta.symbol}`;
}

/** Legacy helper kept for places that still assume KZT base */
export function convertFromKzt(amountKzt: number, to: DisplayCurrency) {
  return convertCurrency(amountKzt, "KZT", to);
}
