/**
 * Single source of truth for phone number normalization, validation,
 * placeholders, and localized RU/KK error messages across frontend & backend.
 *
 * Profiles:
 *  1. Kazakhstan phone (`isValidKzPhone` / `normalizePhoneKey`):
 *     Canonical 11-digit KZ number `77XXXXXXXXX` (country code `7` + 10-digit
 *     Kazakhstan national number starting with `7` — covers both mobile
 *     `70x / 747 / 75x / 76x / 77x` and geographic/corporate landlines
 *     `71x / 72x` such as Astana `+7 7172 ...` and Almaty `+7 727 ...`).
 *  2. Kazakhstan mobile (`isValidKzMobilePhone`):
 *     Strict KZ mobile operator codes `770x / 774x / 775x / 776x / 777x`.
 *  3. Business / invoice phone (`isValidBusinessPhone` / `validatePhoneLoose`):
 *     ITU-T E.164-compatible phone (7–15 digits, optional leading `+`,
 *     separators `space`, `-`, `(`, `)`) used in B2B invoices & company settings
 *     supporting KZT, USD, and RUB counterparts.
 */

export const KZ_PHONE_PLACEHOLDER = "+7 7XX XXX XX XX";
export const KZ_PHONE_MAX_LENGTH = 32;
export const BUSINESS_PHONE_MAX_LENGTH = 25;

const ALLOWED_PHONE_CHARS_RE = /^\+?[\d\s()-]+$/;
const KZ_PHONE_KEY_RE = /^77\d{9}$/;
const KZ_MOBILE_KEY_RE = /^77(0|4|5|6|7)\d{8}$/;

/** Returns true only when the raw string contains valid phone formatting characters and at least one digit. */
export function hasAllowedPhoneChars(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > KZ_PHONE_MAX_LENGTH) return false;
  if (!ALLOWED_PHONE_CHARS_RE.test(trimmed)) return false;
  // Reject multiple '+' signs or unbalanced noise with no digits
  const plusIndex = trimmed.indexOf("+");
  if (plusIndex > 0) return false;
  if (plusIndex === 0 && trimmed.indexOf("+", 1) !== -1) return false;
  return /\d/.test(trimmed);
}

/**
 * Normalizes a Kazakhstan phone number into canonical 11-digit key `77XXXXXXXXX`.
 * Accepts:
 *  - +7 7XX XXX XX XX (international with +, must include all 11 digits)
 *  - 8 7XX XXX XX XX  (11-digit domestic starting with 8)
 *  - 7 7XX XXX XX XX  (11-digit starting with 7)
 *  - 7XX XXX XX XX    (10-digit national KZ mobile or landline without country prefix)
 */
export function normalizePhoneKey(phone: string): string {
  const trimmed = phone.trim();
  let digits = trimmed.replace(/\D/g, "");

  // If explicitly prefixed with '+', require the full international number —
  // never prepend '7' to an incomplete 10-digit '+7...' input.
  if (trimmed.startsWith("+")) {
    return digits;
  }

  if (digits.length === 11 && digits.startsWith("8")) {
    digits = `7${digits.slice(1)}`;
  } else if (digits.length === 10 && digits.startsWith("7")) {
    digits = `7${digits}`;
  }

  return digits;
}

/** Validates any Kazakhstan phone number (mobile or landline/corporate, 11 digits `77XXXXXXXXX`). */
export function isValidKzPhone(phone: string): boolean {
  if (!hasAllowedPhoneChars(phone)) return false;
  const key = normalizePhoneKey(phone);
  return KZ_PHONE_KEY_RE.test(key);
}

/** Validates strictly Kazakhstan mobile numbers (`770x / 774x / 775x / 776x / 777x`). */
export function isValidKzMobilePhone(phone: string): boolean {
  if (!hasAllowedPhoneChars(phone)) return false;
  const key = normalizePhoneKey(phone);
  return KZ_MOBILE_KEY_RE.test(key);
}

/**
 * Validates B2B / international contact phone numbers for invoices and company settings.
 * Requires 7–15 digits (ITU-T E.164 range), allowed phone characters only,
 * and starting with '+' or a digit.
 */
export function isValidBusinessPhone(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > BUSINESS_PHONE_MAX_LENGTH) return false;
  if (!/^[+\d]/.test(trimmed)) return false;
  if (!hasAllowedPhoneChars(trimmed)) return false;
  const digits = trimmed.replace(/\D/g, "");
  return digits.length >= 7 && digits.length <= 15;
}

/** Returns canonical 11-digit KZ phone for `https://wa.me/<digits>` links, or `null` if invalid. */
export function toWhatsAppPhone(phone: string): string | null {
  if (!isValidKzPhone(phone)) return null;
  return normalizePhoneKey(phone);
}

export function getKzPhoneErrorMessage(locale: "ru" | "kk" | string = "ru"): string {
  if (locale === "kk") {
    return "Қазақстандық нөмірді +7 7XX XXX XX XX форматында енгізіңіз (11 цифр, ұялы немесе қалалық).";
  }
  return "Введите казахстанский номер в формате +7 7XX XXX XX XX (11 цифр, мобильный или городской).";
}

export function getBusinessPhoneErrorMessage(locale: "ru" | "kk" | string = "ru"): string {
  if (locale === "kk") {
    return "Дұрыс телефон нөмірін енгізіңіз (7-ден 15 цифрға дейін, мысалы +7 7XX XXX XX XX).";
  }
  return "Укажите корректный номер телефона (7–15 цифр, например +7 7XX XXX XX XX).";
}
