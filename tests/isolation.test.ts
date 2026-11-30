import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";

describe("isolated test environment guards", () => {
  it("never points DATABASE_PATH or INVOICE_STORAGE_DIR inside production data/", () => {
    const prodData = path.resolve(process.cwd(), "data");
    const dbPath = path.resolve(process.env.DATABASE_PATH || "");
    const docsDir = path.resolve(process.env.INVOICE_STORAGE_DIR || "");

    assert.ok(dbPath.length > 0, "DATABASE_PATH must be set in test environment");
    assert.ok(docsDir.length > 0, "INVOICE_STORAGE_DIR must be set in test environment");

    const dbRel = path.relative(prodData, dbPath);
    const docsRel = path.relative(prodData, docsDir);

    assert.ok(
      dbRel.startsWith("..") || path.isAbsolute(dbRel),
      `DATABASE_PATH escaped isolation into production data/: ${dbPath}`
    );
    assert.ok(
      docsRel.startsWith("..") || path.isAbsolute(docsRel),
      `INVOICE_STORAGE_DIR escaped isolation into production data/: ${docsDir}`
    );
  });

  it("scrubs real external integration credentials at test startup", () => {
    assert.equal(process.env.OPENAI_API_KEY, undefined);
    assert.equal(process.env.OPENAI_BASE_URL, undefined);
    assert.equal(process.env.BITRIX24_WEBHOOK_URL, undefined);
    assert.equal(process.env.TELEGRAM_BOT_TOKEN, undefined);
    assert.equal(process.env.TELEGRAM_CHAT_ID, undefined);
  });

  it("blocks unmocked outbound HTTP requests to external integrations", async () => {
    await assert.rejects(
      () => fetch("https://api.openai.com/v1/chat/completions", { method: "POST" }),
      /Blocked real external network request/
    );
    await assert.rejects(
      () => fetch("https://example.bitrix24.kz/rest/1/abc/crm.lead.add.json"),
      /Blocked real external network request/
    );
    await assert.rejects(
      () => fetch("https://api.telegram.org/bot000/sendMessage"),
      /Blocked real external network request/
    );
  });
});
