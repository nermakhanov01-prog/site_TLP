import { execFileSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { NextRequest } from "next/server";
import { PdfMakeRenderer } from "@/core/pdf/renderers/pdfmake.renderer";
import { TEST_COMPANY } from "../invoices/helpers";

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/**
 * Builds a minimal valid Stored-mode ZIP buffer from filename -> content entries.
 * Suitable for generating authentic OOXML `.docx` buffers readable by `mammoth` and `assertSafeZip`.
 */
export function buildZipBuffer(entries: Array<{ name: string; data: Buffer }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, "utf8");
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // compression: STORE
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(size, 18);
    localHeader.writeUInt32LE(size, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    localParts.push(localHeader, nameBuf, entry.data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10); // STORE
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + size;
  }

  const centralDir = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(centralDir.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, eocd]);
}

/**
 * Generates an authentic minimal OOXML `.docx` document parsed cleanly by `mammoth`.
 */
export function buildValidDocxBuffer(paragraphs: string[]): Buffer {
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const bodyXml = paragraphs
    .map(
      (p) =>
        `<w:p><w:r><w:t xml:space="preserve">${escapeXml(p)}</w:t></w:r></w:p>`
    )
    .join("");

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}<w:sectPr/></w:body>
</w:document>`;

  return buildZipBuffer([
    { name: "[Content_Types].xml", data: Buffer.from(contentTypes, "utf8") },
    { name: "_rels/.rels", data: Buffer.from(rels, "utf8") },
    { name: "word/document.xml", data: Buffer.from(documentXml, "utf8") },
  ]);
}

/**
 * Builds a synthetic ZIP buffer whose central directory declares an unsafe uncompressed size
 * or excessive entry count (`assertSafeZip` must reject before inflation).
 */
export function buildSyntheticZipBombBuffer(options?: {
  declaredUncompressedBytes?: number;
  entries?: number;
  zip64?: boolean;
}): Buffer {
  const entries = options?.entries ?? 1;
  const declared = options?.zip64
    ? 0xffffffff
    : (options?.declaredUncompressedBytes ?? 100 * 1024 * 1024);

  const local = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
  const cdOffset = local.length;
  const cdEntry = Buffer.alloc(46 + 1);
  cdEntry.writeUInt32LE(0x02014b50, 0);
  cdEntry.writeUInt32LE(declared >>> 0, 24);
  cdEntry.writeUInt16LE(1, 28); // filename length 1
  cdEntry.writeUInt8(0x61, 46); // "a"

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries > 0xffff ? 0xffff : entries, 8);
  eocd.writeUInt16LE(entries > 0xffff ? 0xffff : entries, 10);
  eocd.writeUInt32LE(cdEntry.length, 12);
  eocd.writeUInt32LE(cdOffset, 16);

  return Buffer.concat([local, cdEntry, eocd]);
}

/**
 * Generates an authentic PDF document containing known text via the platform's own PdfMakeRenderer.
 */
export async function buildValidPdfBuffer(lines: string[]): Promise<Buffer> {
  const renderer = new PdfMakeRenderer();
  return renderer.render({
    documentDefinition: {
      pageSize: "A4",
      defaultStyle: { font: "NotoSans", fontSize: 11 },
      content: lines.map((text) => ({ text, margin: [0, 0, 0, 6] })),
    },
  });
}

export function buildNextRequest(
  url: string,
  options?: {
    method?: string;
    headers?: Record<string, string>;
    body?: unknown;
    rawBody?: string | Uint8Array;
    ip?: string;
  }
): NextRequest {
  const parsedUrl = new URL(url);
  const method = options?.method ?? "GET";
  const headers: Record<string, string> = {
    host: parsedUrl.host,
    ...(options?.body !== undefined ? { "content-type": "application/json" } : {}),
    ...(options?.headers ?? {}),
  };

  let bodyInit: string | Uint8Array | undefined;
  if (options?.rawBody !== undefined) {
    bodyInit = options.rawBody;
  } else if (options?.body !== undefined) {
    bodyInit = JSON.stringify(options.body);
  }

  const req = new NextRequest(url, {
    method,
    headers,
    ...(bodyInit !== undefined ? { body: bodyInit as BodyInit } : {}),
  });
  if (options?.ip) {
    Object.defineProperty(req, "ip", { value: options.ip, configurable: true });
  }
  return req;
}

export function runNodeCli(
  scriptRelPath: string,
  args: string[],
  envOverrides: Record<string, string | undefined> = {}
): { ok: boolean; stdout: string; stderr: string; status: number } {
  const env: NodeJS.ProcessEnv = { ...process.env, NODE_ENV: "test" };
  for (const [k, v] of Object.entries(envOverrides)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  try {
    const stdout = execFileSync(process.execPath, [scriptRelPath, ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { ok: true, stdout, stderr: "", status: 0 };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return {
      ok: false,
      stdout: String(e.stdout || ""),
      stderr: String(e.stderr || ""),
      status: e.status ?? 1,
    };
  }
}

export type FullTestPlatformEnv = {
  dir: string;
  dbPath: string;
  storageDir: string;
  backupDir: string;
  adminPassword: string;
  adminSecret: string;
  cleanup: () => Promise<void>;
};

export async function createFullPlatformEnv(
  prefix = "turan-qa-"
): Promise<FullTestPlatformEnv> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const dbPath = path.join(dir, "turan.db");
  const storageDir = path.join(dir, "invoice-docs");
  const backupDir = path.join(dir, "backups");

  process.env.DATABASE_PATH = dbPath;
  process.env.INVOICE_STORAGE_DIR = storageDir;
  process.env.BACKUP_DIR = backupDir;
  process.env.ADMIN_PASSWORD = "QaStrongAdminPassword!2026";
  process.env.ADMIN_SESSION_SECRET = "qa-session-secret-0123456789abcdef01234567";
  process.env.OUTBOX_WORKER_DISABLED = "1";
  delete process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_BASE_URL;
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  delete process.env.TRUST_PROXY_HEADERS;
  delete process.env.TRUST_CLOUDFLARE;
  delete process.env.TRUSTED_PROXY_IPS;

  const dbMod = await import("@/lib/db");
  const schemaMod = await import("@/lib/invoices/schema");
  const companyMod = await import("@/lib/invoices/company");

  dbMod.closeDb();
  schemaMod.clearInvoiceSchemaCache();
  dbMod.getDb(dbPath);

  runNodeCli("scripts/migrate-security.mjs", [
    "--db",
    dbPath,
    "--apply",
    "--backup-dir",
    path.join(dir, "mig-bk"),
  ]);
  runNodeCli("scripts/migrate-invoices.mjs", [
    "--db",
    dbPath,
    "--apply",
    "--backup-dir",
    path.join(dir, "mig-bk"),
  ]);
  runNodeCli("scripts/migrate-integrations.mjs", [
    "--db",
    dbPath,
    "--apply",
    "--backup-dir",
    path.join(dir, "mig-bk"),
  ]);

  dbMod.closeDb();
  schemaMod.clearInvoiceSchemaCache();
  dbMod.getDb(dbPath);

  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );

  return {
    dir,
    dbPath,
    storageDir,
    backupDir,
    adminPassword: process.env.ADMIN_PASSWORD,
    adminSecret: process.env.ADMIN_SESSION_SECRET,
    cleanup: async () => {
      dbMod.closeDb();
      schemaMod.clearInvoiceSchemaCache();
      fs.rmSync(dir, { recursive: true, force: true });
    },
  };
}

export type MockExternalMode =
  | "ok"
  | "http_503"
  | "http_429"
  | "malformed_json"
  | "timeout"
  | "empty_choices";

export type MockExternalState = {
  openaiMode: MockExternalMode;
  bitrixMode: MockExternalMode;
  telegramMode: MockExternalMode;
  openaiDelayMs: number;
  bitrixDelayMs: number;
  telegramDelayMs: number;
  openaiReplyText: string;
  openaiRequests: Array<{ url: string; body: Record<string, unknown> }>;
  bitrixLeads: Array<{ id: string; fields: Record<string, unknown> }>;
  bitrixRequests: Array<{ url: string; body: Record<string, unknown> }>;
  telegramMessages: Array<{ chatId: string; text: string }>;
  telegramRequests: Array<{ url: string; body: Record<string, unknown> }>;
};

export type MockExternalServer = {
  baseUrl: string;
  openaiBaseUrl: string;
  bitrixWebhookUrl: string;
  telegramBotToken: string;
  telegramChatId: string;
  telegramApiBaseUrl: string;
  state: MockExternalState;
  reset: () => void;
  close: () => Promise<void>;
};

/**
 * Starts a real local HTTP server modeling OpenAI, Bitrix24, and Telegram contracts over TCP loopback.
 * Allows contract & failure injection tests against real HTTP adapters without touching external internet.
 */
export async function startMockExternalServer(): Promise<MockExternalServer> {
  const state: MockExternalState = {
    openaiMode: "ok",
    bitrixMode: "ok",
    telegramMode: "ok",
    openaiDelayMs: 0,
    bitrixDelayMs: 0,
    telegramDelayMs: 0,
    openaiReplyText: "Консультация по списанию и реструктуризации долгов.",
    openaiRequests: [],
    bitrixLeads: [],
    bitrixRequests: [],
    telegramMessages: [],
    telegramRequests: [],
  };

  let leadSeq = 1000;
  let tgSeq = 5000;

  const readJsonBody = async (req: http.IncomingMessage): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { raw: text };
    }
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    const body = await readJsonBody(req);

    // 1. OpenAI Chat Completions contract
    if (urlPath === "/openai/v1/chat/completions") {
      state.openaiRequests.push({ url: urlPath, body });
      if (state.openaiDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.openaiDelayMs));
      }
      if (state.openaiMode === "timeout") {
        // Hold socket open until client aborts
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.openaiMode === "http_503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Service unavailable" } }));
        return;
      }
      if (state.openaiMode === "http_429") {
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "15",
        });
        res.end(JSON.stringify({ error: { message: "Rate limit exceeded" } }));
        return;
      }
      if (state.openaiMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><body>Bad gateway HTML</body></html>");
        return;
      }
      if (state.openaiMode === "empty_choices") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ model: "gpt-4o-mini", choices: [] }));
        return;
      }

      const msgs = Array.isArray(body.messages) ? body.messages : [];
      const userText = JSON.stringify(msgs[msgs.length - 1] ?? "");
      const docSnippetMatch = userText.match(/QA_DOC_MARKER_[A-Z0-9_]+/);
      const reply = docSnippetMatch
        ? `${state.openaiReplyText} Обнаружен фрагмент документа: ${docSnippetMatch[0]}.`
        : state.openaiReplyText;

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-mock-1",
          model: String(body.model || "gpt-4o-mini"),
          choices: [
            {
              index: 0,
              message: { role: "assistant", content: reply },
            },
          ],
        })
      );
      return;
    }

    // 2. Bitrix24 Webhook REST contract
    if (urlPath.startsWith("/bitrix/")) {
      state.bitrixRequests.push({ url: urlPath, body });
      if (state.bitrixDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.bitrixDelayMs));
      }
      if (state.bitrixMode === "timeout") {
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.bitrixMode === "http_503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "ERROR_CORE", error_description: "Bitrix overloaded" }));
        return;
      }
      if (state.bitrixMode === "http_429") {
        res.writeHead(429, {
          "content-type": "application/json",
          "retry-after": "5",
        });
        res.end(
          JSON.stringify({
            error: "QUERY_LIMIT_EXCEEDED",
            error_description: "Too many requests",
          })
        );
        return;
      }
      if (state.bitrixMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>502 Proxy Glitch</html>");
        return;
      }

      if (urlPath.endsWith("/crm.lead.add.json")) {
        leadSeq += 1;
        const fields = (body.fields ?? {}) as Record<string, unknown>;
        const id = String(leadSeq);
        state.bitrixLeads.push({ id, fields });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: Number(id) }));
        return;
      }

      if (urlPath.endsWith("/crm.lead.list.json")) {
        const filter = (body.filter ?? {}) as Record<string, unknown>;
        const originId = filter["=ORIGIN_ID"];
        const matches = state.bitrixLeads
          .filter((l) => l.fields.ORIGIN_ID === originId)
          .map((l) => ({
            ID: l.id,
            ORIGINATOR_ID: l.fields.ORIGINATOR_ID,
            ORIGIN_ID: l.fields.ORIGIN_ID,
          }));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ result: matches }));
        return;
      }
    }

    // 3. Telegram Bot API contract
    if (urlPath.startsWith("/telegram/")) {
      state.telegramRequests.push({ url: urlPath, body });
      if (state.telegramDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.telegramDelayMs));
      }
      if (state.telegramMode === "timeout") {
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.telegramMode === "http_503") {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("Service Unavailable");
        return;
      }
      if (state.telegramMode === "http_429") {
        res.writeHead(429, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: "Too Many Requests: retry after 4",
            parameters: { retry_after: 4 },
          })
        );
        return;
      }
      if (state.telegramMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html>Bad Gateway</html>");
        return;
      }

      tgSeq += 1;
      state.telegramMessages.push({
        chatId: String(body.chat_id ?? ""),
        text: String(body.text ?? ""),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: tgSeq } }));
      return;
    }

    res.writeHead(404);
    res.end("Not found");
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    openaiBaseUrl: `${baseUrl}/openai/v1`,
    bitrixWebhookUrl: `${baseUrl}/bitrix/rest/1/mock-secret-key`,
    telegramBotToken: "123456:MOCK_TELEGRAM_TOKEN",
    telegramChatId: "-10011223344",
    telegramApiBaseUrl: `${baseUrl}/telegram`,
    state,
    reset() {
      state.openaiMode = "ok";
      state.bitrixMode = "ok";
      state.telegramMode = "ok";
      state.openaiDelayMs = 0;
      state.bitrixDelayMs = 0;
      state.telegramDelayMs = 0;
      state.openaiReplyText = "Консультация по списанию и реструктуризации долгов.";
      state.openaiRequests.length = 0;
      state.bitrixLeads.length = 0;
      state.bitrixRequests.length = 0;
      state.telegramMessages.length = 0;
      state.telegramRequests.length = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

/**
 * Provides Next.js workAsyncStorage context so route handlers calling revalidateTag/revalidatePath
 * run cleanly outside the Next HTTP server and let tests assert revalidated cache tags.
 */
export async function runWithNextRevalidateStore<T>(
  fn: () => Promise<T>
): Promise<{ result: T; revalidatedTags: string[] }> {
  const { AsyncLocalStorage } = await import("node:async_hooks");
  const g = globalThis as Record<string, unknown>;
  if (!g.AsyncLocalStorage) {
    g.AsyncLocalStorage = AsyncLocalStorage;
  }
  const mod = (await import(
    "next/dist/server/app-render/work-async-storage.external.js"
  )) as unknown as {
    workAsyncStorage: {
      run: <R>(store: Record<string, unknown>, cb: () => Promise<R>) => Promise<R>;
    };
  };
  const store: Record<string, unknown> = {
    route: "/api/products",
    incrementalCache: {},
    pendingRevalidatedTags: [] as string[],
    pathWasRevalidated: false,
  };
  const result = await mod.workAsyncStorage.run(store, fn);
  return {
    result,
    revalidatedTags: store.pendingRevalidatedTags as string[],
  };
}
