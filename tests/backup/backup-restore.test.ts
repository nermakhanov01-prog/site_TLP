import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  createFullPlatformEnv,
  runNodeCli,
  type FullTestPlatformEnv,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

let env: FullTestPlatformEnv;
let cleanSnapshotPath: string;
const origEnv = { ...process.env };

let dbMod: typeof import("@/lib/db");
let schemaMod: typeof import("@/lib/invoices/schema");
let companyMod: typeof import("@/lib/invoices/company");
let ordersMod: typeof import("@/lib/orders");
let leadsMod: typeof import("@/lib/leads");
let invoicesRepo: typeof import("@/lib/invoices/repository");
let issueMod: typeof import("@/lib/invoices/issue");
let storageMod: typeof import("@/lib/invoices/storage");

before(async () => {
  env = await createFullPlatformEnv("turan-backup-");
  dbMod = await import("@/lib/db");
  schemaMod = await import("@/lib/invoices/schema");
  companyMod = await import("@/lib/invoices/company");
  ordersMod = await import("@/lib/orders");
  leadsMod = await import("@/lib/leads");
  invoicesRepo = await import("@/lib/invoices/repository");
  issueMod = await import("@/lib/invoices/issue");
  storageMod = await import("@/lib/invoices/storage");

  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );
  const db = dbMod.getDb();
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO products (
      id, title, description, price, currency, type, image, cover, format, duration, includes_json, active, created_at, updated_at
    ) VALUES (?, 'Бэкап Услуга', 'Описание', 90000, '₸', 'service', '', '', 'Онлайн', '1 ч', '[]', 1, ?, ?)`
  ).run("prod-bk-1", now, now);

  db.pragma("wal_checkpoint(TRUNCATE)");
  cleanSnapshotPath = path.join(env.dir, "clean-template.db");
  dbMod.closeDb();
  fs.copyFileSync(env.dbPath, cleanSnapshotPath);
  dbMod.getDb(env.dbPath);
});

after(async () => {
  Object.assign(process.env, origEnv);
  if (env) await env.cleanup();
});

beforeEach(() => {
  fs.rmSync(env.backupDir, { recursive: true, force: true });
  fs.mkdirSync(env.backupDir, { recursive: true });
  fs.rmSync(env.storageDir, { recursive: true, force: true });
  fs.mkdirSync(env.storageDir, { recursive: true });

  dbMod.closeDb();
  schemaMod.clearInvoiceSchemaCache();
  for (const suffix of ["", "-wal", "-shm"]) {
    const f = `${env.dbPath}${suffix}`;
    if (fs.existsSync(f)) fs.unlinkSync(f);
  }
  fs.copyFileSync(cleanSnapshotPath, env.dbPath);
  dbMod.getDb(env.dbPath);
});

describe("Backup & Restore Suite: Active WAL Snapshots, Tamper Detection & Disaster Recovery", () => {
  it("creates consistent backup under active WAL, verifies restore, detects tampering, and restores wiped state", async () => {
    const { lead } = await leadsMod.submitLead({
      name: "Бэкап Клиент",
      phone: "+7 701 321 43 54",
      message: "Важная заявка",
    });
    const order = await ordersMod.createOrder({
      customerName: "Бэкап Клиент",
      customerPhone: "+7 701 321 43 54",
      channel: "whatsapp",
      items: [{ productId: "prod-bk-1", qty: 1 }],
    });
    const draft = invoicesRepo.createDraft(sampleDraft({ orderId: order.id }));
    const { invoice } = await issueMod.issueInvoice(draft.id);
    const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
    invoicesRepo.recordPayment(invoice.id, {
      amountMinor: 50_000_00,
      paidAt: today,
      method: "bank_transfer",
      reference: "BK-PAY-1",
      note: "Частичная предоплата",
    });

    const db = dbMod.getDb();
    const pdfRow = db
      .prepare("SELECT pdf_path, pdf_sha256 FROM invoices WHERE id = ?")
      .get(invoice.id) as { pdf_path: string; pdf_sha256: string };
    assert.ok(pdfRow.pdf_path);

    // Leave uncheckpointed WAL frames active while taking online backup
    db.pragma("wal_autocheckpoint = 0");
    await leadsMod.submitLead({
      name: "WAL-активный лид",
      phone: "+7 702 111 99 88",
    });

    const backupRun = runNodeCli("scripts/backup-sqlite.mjs", [
      "--db",
      env.dbPath,
      "--backup-dir",
      env.backupDir,
      "--docs-dir",
      env.storageDir,
    ]);
    assert.equal(backupRun.status, 0, `backup stderr: ${backupRun.stderr}`);

    const verifyOk = runNodeCli("scripts/verify-backup-restore.mjs", [
      "--backup-dir",
      env.backupDir,
    ]);
    assert.equal(verifyOk.status, 0, `verify stderr: ${verifyOk.stderr}`);

    const backupDbFile = fs
      .readdirSync(env.backupDir)
      .filter((f) => /^turan-.*\.db$/.test(f))
      .sort()
      .pop()!;
    const backupDbPath = path.join(env.backupDir, backupDbFile);
    const backedPdfPath = path.join(env.backupDir, "invoice-docs", pdfRow.pdf_path);
    assert.ok(fs.existsSync(backedPdfPath));

    // Tamper backed-up PDF -> verify-backup-restore MUST fail (exit code != 0)!
    const origPdfBytes = fs.readFileSync(backedPdfPath);
    fs.writeFileSync(backedPdfPath, Buffer.from("corrupted-pdf-backup"));
    const verifyCorruptPdf = runNodeCli("scripts/verify-backup-restore.mjs", [
      "--backup-dir",
      env.backupDir,
      "--backup",
      backupDbPath,
    ]);
    assert.notEqual(verifyCorruptPdf.status, 0);

    // Missing PDF in backup -> MUST fail!
    fs.unlinkSync(backedPdfPath);
    const verifyMissingPdf = runNodeCli("scripts/verify-backup-restore.mjs", [
      "--backup-dir",
      env.backupDir,
      "--backup",
      backupDbPath,
    ]);
    assert.notEqual(verifyMissingPdf.status, 0);

    // Restore valid PDF and confirm clean verification
    fs.writeFileSync(backedPdfPath, origPdfBytes);
    const verifyRestoredValid = runNodeCli("scripts/verify-backup-restore.mjs", [
      "--backup-dir",
      env.backupDir,
      "--backup",
      backupDbPath,
    ]);
    assert.equal(verifyRestoredValid.status, 0);

    // Full disaster simulation: wipe DB, WAL/SHM, and invoice storage completely
    dbMod.closeDb();
    schemaMod.clearInvoiceSchemaCache();
    for (const f of [env.dbPath, `${env.dbPath}-wal`, `${env.dbPath}-shm`]) {
      if (fs.existsSync(f)) fs.unlinkSync(f);
    }
    fs.rmSync(env.storageDir, { recursive: true, force: true });

    // Restore from backup
    fs.copyFileSync(backupDbPath, env.dbPath);
    fs.cpSync(path.join(env.backupDir, "invoice-docs"), env.storageDir, {
      recursive: true,
    });

    const restoredDb = dbMod.getDb(env.dbPath);
    assert.deepEqual(restoredDb.pragma("integrity_check", { simple: true }), "ok");
    assert.equal(
      (restoredDb.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c,
      2
    );
    assert.equal(
      (restoredDb.prepare("SELECT COUNT(*) AS c FROM orders WHERE id = ?").get(order.id) as { c: number }).c,
      1
    );
    const restoredInv = invoicesRepo.requireInvoice(invoice.id);
    assert.equal(restoredInv.number, invoice.number);
    assert.equal(restoredInv.paidMinor, 50_000_00);
    assert.ok(restoredInv.id !== lead.id);

    const readBack = storageMod.readInvoicePdf(pdfRow.pdf_path, pdfRow.pdf_sha256);
    assert.equal(readBack.equals(origPdfBytes), true);
  });
});
