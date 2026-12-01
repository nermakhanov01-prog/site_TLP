import { getDb, nextMonotonicIso, withImmediateTransaction } from "@/lib/db";
import { getBusinessPhoneErrorMessage } from "@/lib/phone";
import { InvoiceError } from "./errors";
import { assertInvoiceSchemaReady } from "./schema";
import { safeText } from "./text";
import type { CompanySettings } from "./types";
import { isInvoiceCurrency, MAX_RATE_BP } from "./money";
import {
  normalizeIban,
  validateBik,
  validateBinIin,
  validateEmail,
  validateInvoicePrefix,
  validateKbe,
  validateKnp,
  validateKzIban,
  validatePhoneLoose,
} from "./validators";

if (typeof window !== "undefined") {
  throw new Error("src/lib/invoices/company.ts is server-only");
}

type CompanyRow = {
  legal_name: string;
  short_name: string;
  bin: string;
  legal_address: string;
  phone: string;
  email: string;
  website: string;
  bank_name: string;
  bik: string;
  iban: string;
  kbe: string;
  knp: string;
  director_name: string;
  director_position: string;
  vat_payer: number;
  vat_rate_bp: number;
  vat_certificate: string;
  invoice_prefix: string;
  default_due_days: number;
  default_currency: string;
  default_purpose: string;
  default_terms: string;
  updated_at: string;
};

function rowToSettings(row: CompanyRow): CompanySettings {
  return {
    legalName: row.legal_name,
    shortName: row.short_name,
    bin: row.bin,
    legalAddress: row.legal_address,
    phone: row.phone,
    email: row.email,
    website: row.website,
    bankName: row.bank_name,
    bik: row.bik,
    iban: row.iban,
    kbe: row.kbe,
    knp: row.knp,
    directorName: row.director_name,
    directorPosition: row.director_position,
    vatPayer: row.vat_payer === 1,
    vatRateBp: row.vat_rate_bp,
    vatCertificate: row.vat_certificate,
    invoicePrefix: row.invoice_prefix,
    defaultDueDays: row.default_due_days,
    defaultCurrency: isInvoiceCurrency(row.default_currency)
      ? row.default_currency
      : "KZT",
    defaultPurpose: row.default_purpose,
    defaultTerms: row.default_terms,
    updatedAt: row.updated_at,
  };
}

export function getCompanySettings(): CompanySettings {
  assertInvoiceSchemaReady();
  const row = getDb()
    .prepare("SELECT * FROM company_settings WHERE id = 1")
    .get() as CompanyRow | undefined;
  if (!row) {
    throw new InvoiceError(
      "module_not_migrated",
      503,
      "Настройки компании не инициализированы (повторите миграцию модуля счетов)."
    );
  }
  return rowToSettings(row);
}

function isPlain(raw: unknown): raw is Record<string, unknown> {
  return Boolean(raw) && typeof raw === "object" && !Array.isArray(raw);
}

const COMPANY_KEYS = new Set([
  "legalName",
  "shortName",
  "bin",
  "legalAddress",
  "phone",
  "email",
  "website",
  "bankName",
  "bik",
  "iban",
  "kbe",
  "knp",
  "directorName",
  "directorPosition",
  "vatPayer",
  "vatRateBp",
  "vatCertificate",
  "invoicePrefix",
  "defaultDueDays",
  "defaultCurrency",
  "defaultPurpose",
  "defaultTerms",
]);

function bad(field: string, message: string): never {
  throw new InvoiceError("invalid_request", 400, message, { fields: [field] });
}

export function parseCompanySettingsInput(
  raw: unknown
): Omit<CompanySettings, "updatedAt"> {
  if (!isPlain(raw)) {
    throw new InvoiceError("invalid_request", 400, "Некорректное тело запроса");
  }
  for (const key of Object.keys(raw)) {
    if (!COMPANY_KEYS.has(key)) {
      throw new InvoiceError("invalid_request", 400, `Недопустимое поле «${key}»`, {
        fields: [key],
      });
    }
  }

  const text = (key: string, max: number, allowUrls = false) =>
    safeText(raw[key], key, max, { allowUrls });

  const bin = text("bin", 20).replace(/[\s-]/g, "");
  if (bin && !validateBinIin(bin)) bad("bin", "БИН/ИИН указан неверно (проверьте цифры)");

  const ibanRaw = text("iban", 40);
  const iban = ibanRaw ? normalizeIban(ibanRaw) : "";
  if (iban && !validateKzIban(iban)) bad("iban", "IBAN указан неверно (формат KZ + 18 знаков, контрольная сумма)");

  const bik = text("bik", 20).replace(/\s+/g, "").toUpperCase();
  if (bik && !validateBik(bik)) bad("bik", "БИК указан неверно (8 или 11 символов)");

  const kbe = text("kbe", 4);
  if (kbe && !validateKbe(kbe)) bad("kbe", "Кбе — две цифры");

  const knp = text("knp", 6);
  if (knp && !validateKnp(knp)) bad("knp", "КНП — три цифры");

  const email = text("email", 254);
  if (email && !validateEmail(email)) bad("email", "Некорректный e-mail");

  const phone = text("phone", 40);
  if (phone && !validatePhoneLoose(phone)) {
    bad("phone", getBusinessPhoneErrorMessage("ru"));
  }

  const prefix = text("invoicePrefix", 8).toUpperCase();
  if (!validateInvoicePrefix(prefix)) {
    bad("invoicePrefix", "Префикс номера: 1–8 символов A–Z и 0–9");
  }

  const vatPayer = raw.vatPayer;
  if (typeof vatPayer !== "boolean") bad("vatPayer", "vatPayer должен быть true/false");

  const vatRateBp = raw.vatRateBp;
  if (
    typeof vatRateBp !== "number" ||
    !Number.isInteger(vatRateBp) ||
    vatRateBp < 0 ||
    vatRateBp > MAX_RATE_BP
  ) {
    bad("vatRateBp", "Ставка НДС задаётся целым числом базисных пунктов (1200 = 12 %)");
  }
  if (vatPayer && vatRateBp <= 0) {
    bad("vatRateBp", "Для плательщика НДС укажите ставку НДС");
  }

  const dueDays = raw.defaultDueDays;
  if (
    typeof dueDays !== "number" ||
    !Number.isInteger(dueDays) ||
    dueDays < 1 ||
    dueDays > 365
  ) {
    bad("defaultDueDays", "Срок оплаты по умолчанию: от 1 до 365 дней");
  }

  const currency = raw.defaultCurrency;
  if (!isInvoiceCurrency(currency)) bad("defaultCurrency", "Валюта должна быть KZT, USD или RUB");

  return {
    legalName: text("legalName", 200),
    shortName: text("shortName", 120),
    bin,
    legalAddress: text("legalAddress", 300),
    phone,
    email,
    website: text("website", 120, true),
    bankName: text("bankName", 150),
    bik,
    iban,
    kbe,
    knp,
    directorName: text("directorName", 120),
    directorPosition: text("directorPosition", 120),
    vatPayer,
    vatRateBp,
    vatCertificate: text("vatCertificate", 120),
    invoicePrefix: prefix,
    defaultDueDays: dueDays,
    defaultCurrency: currency,
    defaultPurpose: text("defaultPurpose", 300),
    defaultTerms: text("defaultTerms", 2000),
  };
}

export function updateCompanySettings(
  input: Omit<CompanySettings, "updatedAt">,
  options?: { ifUpdatedAt?: string }
): CompanySettings {
  assertInvoiceSchemaReady();
  return withImmediateTransaction((db) => {
    const current = db
      .prepare("SELECT updated_at FROM company_settings WHERE id = 1")
      .get() as { updated_at: string } | undefined;
    if (!current) {
      throw new InvoiceError(
        "module_not_migrated",
        503,
        "Настройки компании не инициализированы (повторите миграцию модуля счетов)."
      );
    }
    if (options?.ifUpdatedAt && options.ifUpdatedAt !== current.updated_at) {
      throw new InvoiceError(
        "conflict",
        409,
        "Настройки компании были изменены в другом окне. Обновите страницу."
      );
    }

    const nextUpdated = nextMonotonicIso(current.updated_at);
    const info = db
      .prepare(
        `UPDATE company_settings SET
           legal_name = ?, short_name = ?, bin = ?, legal_address = ?, phone = ?, email = ?,
           website = ?, bank_name = ?, bik = ?, iban = ?, kbe = ?, knp = ?,
           director_name = ?, director_position = ?, vat_payer = ?, vat_rate_bp = ?,
           vat_certificate = ?, invoice_prefix = ?, default_due_days = ?, default_currency = ?,
           default_purpose = ?, default_terms = ?, updated_at = ?
         WHERE id = 1 AND updated_at = ?`
      )
      .run(
        input.legalName,
        input.shortName,
        input.bin,
        input.legalAddress,
        input.phone,
        input.email,
        input.website,
        input.bankName,
        input.bik,
        input.iban,
        input.kbe,
        input.knp,
        input.directorName,
        input.directorPosition,
        input.vatPayer ? 1 : 0,
        input.vatRateBp,
        input.vatCertificate,
        input.invoicePrefix,
        input.defaultDueDays,
        input.defaultCurrency,
        input.defaultPurpose,
        input.defaultTerms,
        nextUpdated,
        current.updated_at
      );

    if (info.changes !== 1) {
      throw new InvoiceError(
        "conflict",
        409,
        "Настройки компании были изменены конкурентным запросом. Повторите попытку."
      );
    }

    const row = db
      .prepare("SELECT * FROM company_settings WHERE id = 1")
      .get() as CompanyRow;
    return rowToSettings(row);
  });
}

/** Fields that must be present before the first invoice can be issued. */
export function missingCompanyFields(settings: CompanySettings): string[] {
  const missing: string[] = [];
  if (!settings.legalName) missing.push("legalName");
  if (!settings.bin) missing.push("bin");
  if (!settings.legalAddress) missing.push("legalAddress");
  if (!settings.bankName) missing.push("bankName");
  if (!settings.bik) missing.push("bik");
  if (!settings.iban) missing.push("iban");
  if (!settings.kbe) missing.push("kbe");
  if (settings.vatPayer && settings.vatRateBp <= 0) missing.push("vatRateBp");
  return missing;
}
