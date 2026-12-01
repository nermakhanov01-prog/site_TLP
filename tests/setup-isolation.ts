import { AsyncLocalStorage } from "node:async_hooks";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

if (typeof (globalThis as Record<string, unknown>).AsyncLocalStorage === "undefined") {
  (globalThis as Record<string, unknown>).AsyncLocalStorage = AsyncLocalStorage;
}

/**
 * Global isolated test-environment bootstrap (`node --import ./tests/setup-isolation.ts`).
 *
 * Guarantees that automated tests:
 *   1) Never touch the production database (`./data/turan.db`) or `./data/invoice-docs`.
 *   2) Scrub real integration credentials from `process.env`.
 *   3) Block unmocked outbound HTTP(S) calls to external hosts (OpenAI, Bitrix24, Telegram, etc.).
 */

const workspaceDataDir = path.resolve(process.cwd(), "data");

function isInsideDir(targetPath: string, parentDir: string): boolean {
  const rel = path.relative(path.resolve(parentDir), path.resolve(targetPath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

if (!process.env.NODE_ENV) {
  (process.env as Record<string, string>).NODE_ENV = "test";
}

// Scrub real external integration secrets so tests cannot reach live APIs
const SCRUBBED_INTEGRATION_VARS = [
  "OPENAI_API_KEY",
  "OPENAI_BASE_URL",
  "BITRIX24_WEBHOOK_URL",
  "TELEGRAM_BOT_TOKEN",
  "TELEGRAM_CHAT_ID",
] as const;

for (const envKey of SCRUBBED_INTEGRATION_VARS) {
  delete process.env[envKey];
}

// Ensure default isolated fallback paths in os.tmpdir()
const fallbackDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-test-suite-"));

if (!process.env.DATABASE_PATH?.trim()) {
  process.env.DATABASE_PATH = path.join(fallbackDir, "isolated.db");
} else if (isInsideDir(process.env.DATABASE_PATH, workspaceDataDir)) {
  throw new Error(
    `Refusing to run tests with DATABASE_PATH inside production data/: ${process.env.DATABASE_PATH}`
  );
}

if (!process.env.INVOICE_STORAGE_DIR?.trim()) {
  process.env.INVOICE_STORAGE_DIR = path.join(fallbackDir, "invoice-docs");
} else if (isInsideDir(process.env.INVOICE_STORAGE_DIR, workspaceDataDir)) {
  throw new Error(
    `Refusing to run tests with INVOICE_STORAGE_DIR inside production data/: ${process.env.INVOICE_STORAGE_DIR}`
  );
}

process.once("exit", () => {
  try {
    fs.rmSync(fallbackDir, { recursive: true, force: true });
  } catch {
    // Ignore temp cleanup failure on exit
  }
});

// Block accidental real outbound fetch requests unless a test explicitly mocks globalThis.fetch
// or targets loopback (localhost / 127.0.0.1 / ::1).
const originalFetch = globalThis.fetch;
if (typeof originalFetch === "function") {
  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    let hostname = "";
    try {
      hostname = new URL(rawUrl).hostname.toLowerCase();
    } catch {
      throw new Error(
        `[test-isolation] Blocked invalid/unmocked fetch URL in isolated test run: ${rawUrl}`
      );
    }

    const isLoopback =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]";

    if (!isLoopback) {
      throw new Error(
        `[test-isolation] Blocked real external network request to "${hostname}" (${rawUrl}). Mock globalThis.fetch in the test instead.`
      );
    }

    return originalFetch(input, init);
  };
}
