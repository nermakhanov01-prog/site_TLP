import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { InvoiceDraftInput } from "@/lib/invoices/types";

/** Synthetic (test-only) 12-digit BIN/IIN with a valid checksum. */
export function syntheticBin(seed: number): string {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const prefix = String(100000000000 + ((seed + attempt) * 7919) % 899999999999)
      .slice(0, 11)
      .padStart(11, "0");
    const d = prefix.split("").map(Number);
    let sum = 0;
    for (let i = 0; i < 11; i += 1) sum += d[i] * (i + 1);
    let c = sum % 11;
    if (c === 10) {
      sum = 0;
      for (let i = 0; i < 11; i += 1) sum += d[i] * (((i + 2) % 11) + 1);
      c = sum % 11;
      if (c === 10) continue;
    }
    return `${prefix}${c}`;
  }
  throw new Error("no synthetic BIN");
}

/** Synthetic (test-only) KZ IBAN with a valid mod-97 check. */
export function syntheticIban(body16 = "0000000000000001"): string {
  const rearranged = `${body16}KZ00`;
  let rem = 0;
  for (const ch of rearranged) {
    const code = ch.charCodeAt(0);
    const piece = code >= 65 ? String(code - 55) : ch;
    for (const digit of piece) rem = (rem * 10 + Number(digit)) % 97;
  }
  return `KZ${String(98 - rem).padStart(2, "0")}${body16}`;
}

export const TEST_COMPANY = {
  legalName: "ТЕСТОВАЯ КОМПАНИЯ ООО",
  shortName: "Тест",
  bin: syntheticBin(1),
  legalAddress: "Тестовый город, тестовая улица, 1",
  phone: "+7 000 000 00 00",
  email: "test@example.invalid",
  website: "",
  bankName: "Тестовый банк",
  bik: "TESTKZKA",
  iban: syntheticIban(),
  kbe: "17",
  knp: "859",
  directorName: "Тестов Тест Тестович",
  directorPosition: "Директор",
  vatPayer: true,
  vatRateBp: 1000, // synthetic test rate, deliberately not a real-world value
  vatCertificate: "ТЕСТ-0000",
  invoicePrefix: "TLP",
  defaultDueDays: 5,
  defaultCurrency: "KZT" as const,
  defaultPurpose: "",
  defaultTerms: "Тестовые условия оплаты.",
};

export type TestEnv = {
  dir: string;
  dbPath: string;
  storageDir: string;
  cleanup: () => void;
};

/** Creates an isolated temp DB + storage dir and points the app env at them. */
export function createTestEnv(): TestEnv {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-inv-test-"));
  const dbPath = path.join(dir, "turan.db");
  const storageDir = path.join(dir, "invoice-docs");
  process.env.DATABASE_PATH = dbPath;
  process.env.INVOICE_STORAGE_DIR = storageDir;
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  return {
    dir,
    dbPath,
    storageDir,
    cleanup: () => fs.rmSync(dir, { recursive: true, force: true }),
  };
}

export function runMigrationScript(dbPath: string, extraArgs: string[] = []): string {
  return execFileSync(
    process.execPath,
    ["scripts/migrate-invoices.mjs", "--db", dbPath, ...extraArgs],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
  );
}

export function sampleDraft(
  overrides: Partial<InvoiceDraftInput> = {}
): InvoiceDraftInput {
  return {
    locale: "ru",
    currency: "KZT",
    orderId: null,
    customer: {
      name: "ТОО Тестовый Покупатель",
      binIin: syntheticBin(77),
      address: "Тестовый адрес 5",
      phone: "+7 111 111 11 11",
      email: "buyer@example.invalid",
      contact: "Тестов Т.",
    },
    dueDate: null,
    discountType: "none",
    discountValue: 0,
    vatMode: "none",
    purpose: "",
    terms: "",
    note: "",
    items: [
      {
        productId: null,
        name: "Тестовая услуга A",
        description: "Описание услуги A",
        unit: "услуга",
        qtyMilli: 1000,
        unitPriceMinor: 150_000_00,
      },
      {
        productId: null,
        name: "Тестовая услуга B",
        description: "",
        unit: "час",
        qtyMilli: 2500,
        unitPriceMinor: 20_000_00,
      },
    ],
    ...overrides,
  };
}
