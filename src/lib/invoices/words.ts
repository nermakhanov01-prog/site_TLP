/**
 * Amount in words for RU and KK, exact integer arithmetic.
 *
 * Format: "<Major in words> <major unit> <NN> <minor unit>", e.g.
 *   RU: "Сто двадцать три тысячи четыреста пятьдесят шесть тенге 78 тиын"
 *   KK: "Жүз жиырма үш мың төрт жүз елу алты теңге 78 тиын"
 *
 * The minor part is written with digits (common practice in KZ payment documents).
 * NOTE: the Kazakh wording must be reviewed by a native speaker before it is
 * relied on in contractual documents (see docs/invoices-report notes).
 */

import type { InvoiceCurrency } from "./money";

export type WordsLocale = "ru" | "kk";

const RU_UNITS_M = ["", "один", "два", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"];
const RU_UNITS_F = ["", "одна", "две", "три", "четыре", "пять", "шесть", "семь", "восемь", "девять"];
const RU_TEENS = [
  "десять",
  "одиннадцать",
  "двенадцать",
  "тринадцать",
  "четырнадцать",
  "пятнадцать",
  "шестнадцать",
  "семнадцать",
  "восемнадцать",
  "девятнадцать",
];
const RU_TENS = ["", "", "двадцать", "тридцать", "сорок", "пятьдесят", "шестьдесят", "семьдесят", "восемьдесят", "девяносто"];
const RU_HUNDREDS = ["", "сто", "двести", "триста", "четыреста", "пятьсот", "шестьсот", "семьсот", "восемьсот", "девятьсот"];

type RuScale = { forms: [string, string, string]; feminine: boolean };
const RU_SCALES: RuScale[] = [
  { forms: ["", "", ""], feminine: false },
  { forms: ["тысяча", "тысячи", "тысяч"], feminine: true },
  { forms: ["миллион", "миллиона", "миллионов"], feminine: false },
  { forms: ["миллиард", "миллиарда", "миллиардов"], feminine: false },
  { forms: ["триллион", "триллиона", "триллионов"], feminine: false },
];

/** Russian plural form index: 0 -> 1 (один), 1 -> 2-4, 2 -> 5+. */
function ruPluralIndex(n: number): 0 | 1 | 2 {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 14) return 2;
  const mod10 = n % 10;
  if (mod10 === 1) return 0;
  if (mod10 >= 2 && mod10 <= 4) return 1;
  return 2;
}

function ruTriplet(n: number, feminine: boolean): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const u = n % 10;
  if (h) parts.push(RU_HUNDREDS[h]);
  if (t === 1) {
    parts.push(RU_TEENS[u]);
  } else {
    if (t) parts.push(RU_TENS[t]);
    if (u) parts.push((feminine ? RU_UNITS_F : RU_UNITS_M)[u]);
  }
  return parts.join(" ");
}

function ruIntegerToWords(n: number, feminineUnits: boolean): string {
  if (n === 0) return "ноль";
  const triplets: number[] = [];
  let rest = n;
  while (rest > 0) {
    triplets.push(rest % 1000);
    rest = Math.floor(rest / 1000);
  }
  if (triplets.length > RU_SCALES.length) {
    throw new RangeError("Сумма слишком велика для записи прописью");
  }
  const parts: string[] = [];
  for (let i = triplets.length - 1; i >= 0; i -= 1) {
    const value = triplets[i];
    if (value === 0) continue;
    const scale = RU_SCALES[i];
    const feminine = i === 0 ? feminineUnits : scale.feminine;
    parts.push(ruTriplet(value, feminine));
    if (i > 0) parts.push(scale.forms[ruPluralIndex(value)]);
  }
  return parts.join(" ");
}

const KK_UNITS = ["", "бір", "екі", "үш", "төрт", "бес", "алты", "жеті", "сегіз", "тоғыз"];
const KK_TENS = ["", "он", "жиырма", "отыз", "қырық", "елу", "алпыс", "жетпіс", "сексен", "тоқсан"];
const KK_SCALES = ["", "мың", "миллион", "миллиард", "триллион"];

function kkTriplet(n: number): string {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  const t = Math.floor((n % 100) / 10);
  const u = n % 10;
  if (h) parts.push(h === 1 ? "жүз" : `${KK_UNITS[h]} жүз`);
  if (t) parts.push(KK_TENS[t]);
  if (u) parts.push(KK_UNITS[u]);
  return parts.join(" ");
}

function kkIntegerToWords(n: number): string {
  if (n === 0) return "нөл";
  const triplets: number[] = [];
  let rest = n;
  while (rest > 0) {
    triplets.push(rest % 1000);
    rest = Math.floor(rest / 1000);
  }
  if (triplets.length > KK_SCALES.length) {
    throw new RangeError("Сома жазбаша жазу үшін тым үлкен");
  }
  const parts: string[] = [];
  for (let i = triplets.length - 1; i >= 0; i -= 1) {
    const value = triplets[i];
    if (value === 0) continue;
    // Kazakh keeps "бір" before scale words: "бір мың", "бір миллион".
    parts.push(kkTriplet(value));
    if (i > 0) parts.push(KK_SCALES[i]);
  }
  return parts.join(" ");
}

type CurrencyNames = {
  major: (n: number) => string;
  minor: (n: number) => string;
  majorFeminine: boolean;
};

const RU_CURRENCIES: Record<InvoiceCurrency, CurrencyNames> = {
  KZT: { major: () => "тенге", minor: () => "тиын", majorFeminine: false },
  USD: {
    major: (n) => ["доллар США", "доллара США", "долларов США"][ruPluralIndex(n)],
    minor: (n) => ["цент", "цента", "центов"][ruPluralIndex(n)],
    majorFeminine: false,
  },
  RUB: {
    major: (n) => ["рубль", "рубля", "рублей"][ruPluralIndex(n)],
    minor: (n) => ["копейка", "копейки", "копеек"][ruPluralIndex(n)],
    majorFeminine: false,
  },
};

const KK_CURRENCIES: Record<InvoiceCurrency, CurrencyNames> = {
  KZT: { major: () => "теңге", minor: () => "тиын", majorFeminine: false },
  USD: { major: () => "АҚШ доллары", minor: () => "цент", majorFeminine: false },
  RUB: { major: () => "рубль", minor: () => "копейка", majorFeminine: false },
};

function capitalizeFirst(text: string): string {
  return text ? text.charAt(0).toUpperCase() + text.slice(1) : text;
}

export function amountInWords(
  totalMinor: number,
  currency: InvoiceCurrency,
  locale: WordsLocale
): string {
  if (!Number.isSafeInteger(totalMinor) || totalMinor < 0) {
    throw new RangeError("Сумма должна быть неотрицательным целым числом в минорных единицах");
  }
  const major = Math.floor(totalMinor / 100);
  const minor = totalMinor % 100;
  const minorText = String(minor).padStart(2, "0");

  if (locale === "kk") {
    const names = KK_CURRENCIES[currency];
    return capitalizeFirst(
      `${kkIntegerToWords(major)} ${names.major(major)} ${minorText} ${names.minor(minor)}`
    );
  }
  const names = RU_CURRENCIES[currency];
  return capitalizeFirst(
    `${ruIntegerToWords(major, names.majorFeminine)} ${names.major(major)} ${minorText} ${names.minor(minor)}`
  );
}
