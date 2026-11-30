/**
 * Canonical KZ mobile: 11 digits starting with 7 (7XXXXXXXXXX).
 * Accepts:
 *  - +7 7XX XXX XX XX (international with +, must have all 11 digits)
 *  - 8 7XX XXX XX XX  (11-digit domestic starting with 8)
 *  - 7 7XX XXX XX XX  (11-digit starting with 7)
 *  - 7XX XXX XX XX    (10-digit national mobile without country prefix)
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
  } else if (digits.length === 10 && /^7(0|4|5|6|7)\d{8}$/.test(digits)) {
    digits = `7${digits}`;
  }

  return digits;
}

export function isValidKzPhone(phone: string): boolean {
  const key = normalizePhoneKey(phone);
  // KZ mobiles: 70x / 74x / 75x / 76x / 77x after country code 7
  return /^7(0|4|5|6|7)\d{9}$/.test(key);
}

export function toWhatsAppPhone(phone: string): string | null {
  const key = normalizePhoneKey(phone);
  return isValidKzPhone(key) ? key : null;
}
