import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import {
  createTestEnv,
  runMigrationScript,
  sampleDraft,
  TEST_COMPANY,
  type TestEnv,
} from "./helpers";

let env: TestEnv;
let db: typeof import("@/lib/db");
let company: typeof import("@/lib/invoices/company");
let repo: typeof import("@/lib/invoices/repository");
let issue: typeof import("@/lib/invoices/issue");
let input: typeof import("@/lib/invoices/input");

function runWorker(count: number): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      ["--import", "tsx", path.join("tests", "invoices", "_worker.ts")],
      {
        cwd: process.cwd(),
        env: { ...process.env, WORKER_COUNT: String(count) },
        stdio: ["ignore", "pipe", "pipe"],
      }
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (c) => (out += c));
    child.stderr.on("data", (c) => (err += c));
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error(`worker exit ${code}: ${err.slice(0, 500)}`));
      resolve(JSON.parse(out) as string[]);
    });
  });
}

before(async () => {
  env = createTestEnv();
  db = await import("@/lib/db");
  company = await import("@/lib/invoices/company");
  repo = await import("@/lib/invoices/repository");
  issue = await import("@/lib/invoices/issue");
  input = await import("@/lib/invoices/input");
  db.getDb();
  runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "bk")]);
  company.updateCompanySettings(company.parseCompanySettingsInput(TEST_COMPANY));
});

after(() => {
  db.closeDb();
  env.cleanup();
});

describe("numbering under concurrency", () => {
  it("6 processes x 6 invoices -> 36 unique, gap-free sequential numbers", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () => runWorker(6)));
    const all = results.flat();
    assert.equal(all.length, 36);
    assert.equal(new Set(all).size, 36, "no duplicates");
    const seqs = all.map((n) => Number(n.split("-")[2])).sort((a, b) => a - b);
    assert.deepEqual(seqs, Array.from({ length: 36 }, (_, i) => i + 1), "contiguous 1..36");
    const years = new Set(all.map((n) => n.split("-")[1]));
    assert.equal(years.size, 1);
  });

  it("a rolled-back issue does not consume a number", () => {
    const before = (
      db.getDb().prepare("SELECT last_seq FROM invoice_number_counters").get() as { last_seq: number }
    ).last_seq;
    const bad = repo.createDraft(input.parseDraftInput(sampleDraft({ customer: { name: "  ", binIin: "", address: "", phone: "", email: "", contact: "" } })));
    assert.throws(() => issue.freezeAndNumber(bad.id), /покупател/i);
    const after = (
      db.getDb().prepare("SELECT last_seq FROM invoice_number_counters").get() as { last_seq: number }
    ).last_seq;
    assert.equal(after, before);
  });

  it("year boundary uses the Asia/Almaty calendar and restarts the sequence", () => {
    const a = repo.createDraft(input.parseDraftInput(sampleDraft()));
    const b = repo.createDraft(input.parseDraftInput(sampleDraft()));
    // 2027-01-01 01:00 in Almaty (UTC+5) while still 2026-12-31 in UTC
    const newYear = issue.freezeAndNumber(a.id, new Date("2026-12-31T20:00:00Z"));
    assert.equal(newYear.invoice.number, "TLP-2027-0001");
    assert.equal(newYear.invoice.issueDate, "2027-01-01");
    const oldYear = issue.freezeAndNumber(b.id, new Date("2026-12-31T18:59:00Z"));
    assert.match(oldYear.invoice.number as string, /^TLP-2026-00\d\d$/);
    assert.equal(oldYear.invoice.issueDate, "2026-12-31");
  });
});
