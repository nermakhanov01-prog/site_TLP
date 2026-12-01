import { isValidBusinessPhone } from "@/lib/phone";

/**
 * Pure validators for Kazakhstan requisites and common invoice fields.
 * No I/O, no server-only imports (also used by the admin UI).
 */

export function digitsOnly(raw: string): string {
  return raw.replace(/[\s-]/g, "");
}

/** BIN/IIN checksum (12 digits) per the Kazakhstan algorithm. */
export function validateBinIin(raw: string): boolean {
  const value = digitsOnly(raw);
  if (!/^\d{12}$/.test(value)) return false;
  const d = value.split("").map(Number);

  let sum = 0;
  for (let i = 0; i < 11; i += 1) sum += d[i] * (i + 1);
  let control = sum % 11;

  if (control === 10) {
    sum = 0;
    for (let i = 0; i < 11; i += 1) sum += d[i] * (((i + 2) % 11) + 1);
    control = sum % 11;
    if (control === 10) return false;
  }
  return control === d[11];
}

export function normalizeIban(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

/** ISO 13616 mod-97 check; for Kazakhstan additionally requires "KZ" + 18 alphanumerics. */
export function validateKzIban(raw: string): boolean {
  const iban = normalizeIban(raw);
  if (!/^KZ\d{2}[0-9A-Z]{16}$/.test(iban)) return false;
  const rearranged = iban.slice(4) + iban.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const piece = code >= 65 && code <= 90 ? String(code - 55) : ch;
    for (const digit of piece) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

/** BIC/SWIFT: 8 or 11 alphanumeric characters. */
export function validateBik(raw: string): boolean {
  return /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(raw.replace(/\s+/g, "").toUpperCase());
}

/** Кбе: two digits. */
export function validateKbe(raw: string): boolean {
  return /^\d{2}$/.test(raw.trim());
}

/** КНП: three digits. */
export function validateKnp(raw: string): boolean {
  return /^\d{3}$/.test(raw.trim());
}

export function validateInvoicePrefix(raw: string): boolean {
  return /^[A-Z0-9]{1,8}$/.test(raw);
}

export function validateEmail(raw: string): boolean {
  return raw.length <= 254 && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(raw);
}

export function validatePhoneLoose(raw: string): boolean {
  return isValidBusinessPhone(raw);
}

/** Strict calendar date YYYY-MM-DD (no timezone games). */
export function validateIsoDate(raw: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return false;
  const [y, m, d] = raw.split("-").map(Number);
  if (y < 2000 || y > 2200) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return (
    date.getUTCFullYear() === y &&
    date.getUTCMonth() === m - 1 &&
    date.getUTCDate() === d
  );
}

export function addDaysIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d + days));
  return date.toISOString().slice(0, 10);
}

const ALMATY_TZ = "Asia/Almaty";

/** Today's calendar date in Asia/Almaty as YYYY-MM-DD. */
export function todayInAlmaty(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: ALMATY_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}
