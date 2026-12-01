import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function runNodeScript(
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

describe("ТЗ №7: Technical Debt, Migrations & Unified Validation", () => {
  let tmpRoot: string;
  let dbPath: string;
  let m: {
    db: typeof import("@/lib/db");
    phone: typeof import("@/lib/phone");
    validators: typeof import("@/lib/invoices/validators");
    i18n: typeof import("@/lib/i18n");
    clients: typeof import("@/lib/clients");
    products: typeof import("@/lib/products");
    leadRoute: typeof import("@/app/api/lead/route");
    ordersRoute: typeof import("@/app/api/orders/route");
    orderTool: typeof import("@/core/ai/tools/order.tool");
  };

  before(async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "turan-stage07-"));
    dbPath = path.join(tmpRoot, "main.db");
    process.env.DATABASE_PATH = dbPath;
    m = {
      db: await import("@/lib/db"),
      phone: await import("@/lib/phone"),
      validators: await import("@/lib/invoices/validators"),
      i18n: await import("@/lib/i18n"),
      clients: await import("@/lib/clients"),
      products: await import("@/lib/products"),
      leadRoute: await import("@/app/api/lead/route"),
      ordersRoute: await import("@/app/api/orders/route"),
      orderTool: await import("@/core/ai/tools/order.tool"),
    };
  });

  after(() => {
    m.db.closeDb();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  describe("1. Read-only db:status and zero mutation guarantee (AUD-014)", () => {
    it("does not create a database or directory when --status runs on a missing path", () => {
      const missingDir = path.join(tmpRoot, "does-not-exist");
      const missingDb = path.join(missingDir, "turan.db");
      const res = runNodeScript("scripts/migrate-sqlite.mjs", [
        "--status",
        "--db",
        missingDb,
      ]);
      assert.equal(res.ok, true, res.stderr);
      const json = JSON.parse(res.stdout) as { exists: boolean; readOnly: boolean };
      assert.equal(json.exists, false);
      assert.equal(json.readOnly, true);
      assert.equal(fs.existsSync(missingDb), false);
      assert.equal(fs.existsSync(missingDir), false);
    });

    it("reads WAL database via --status without mutating .db, .db-wal, mtime, or creating -shm (including chmod 0555 RO dir)", () => {
      const roDir = path.join(tmpRoot, "ro-wal-dir");
      fs.mkdirSync(roDir, { recursive: true });
      const walDb = path.join(roDir, "wal-test.db");

      // Create a WAL DB with an uncommitted WAL frame (close without checkpoint by using raw connection or leaving WAL)
      const conn = m.db.getDb(walDb);
      const now = new Date().toISOString();
      conn
        .prepare(
          "INSERT INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES ('p-ro', 'RO Product', 'desc', 5000, '₸', 'service', '[]', 1, ?, ?)"
        )
        .run(now, now);
      // Copy while WAL is active so -wal sibling is guaranteed non-empty
      const snapDir = path.join(tmpRoot, "ro-snap-dir");
      fs.mkdirSync(snapDir, { recursive: true });
      const snapDb = path.join(snapDir, "turan.db");
      fs.copyFileSync(walDb, snapDb);
      if (fs.existsSync(`${walDb}-wal`)) {
        fs.copyFileSync(`${walDb}-wal`, `${snapDb}-wal`);
      }
      m.db.closeDb(walDb);

      const beforeFiles = fs.readdirSync(snapDir).sort();
      const beforeDbHash = sha256File(snapDb);
      const beforeDbMtime = fs.statSync(snapDb).mtimeMs;
      const hasWal = fs.existsSync(`${snapDb}-wal`);
      const beforeWalHash = hasWal ? sha256File(`${snapDb}-wal`) : null;
      const beforeWalMtime = hasWal ? fs.statSync(`${snapDb}-wal`).mtimeMs : null;

      // Make directory strictly read-only to prove zero filesystem writes
      fs.chmodSync(snapDir, 0o555);
      try {
        const res = runNodeScript("scripts/migrate-sqlite.mjs", [
          "--status",
          "--db",
          snapDb,
        ]);
        assert.equal(res.ok, true, res.stderr);
        const parsed = JSON.parse(res.stdout) as {
          readOnly: boolean;
          counts: { products: number };
        };
        assert.equal(parsed.readOnly, true);
        assert.equal(parsed.counts.products, 1);
      } finally {
        fs.chmodSync(snapDir, 0o755);
      }

      assert.deepEqual(fs.readdirSync(snapDir).sort(), beforeFiles);
      assert.equal(sha256File(snapDb), beforeDbHash);
      assert.equal(fs.statSync(snapDb).mtimeMs, beforeDbMtime);
      if (hasWal) {
        assert.equal(sha256File(`${snapDb}-wal`), beforeWalHash);
        assert.equal(fs.statSync(`${snapDb}-wal`).mtimeMs, beforeWalMtime);
      }
    });
  });

  describe("2. Disabled implicit legacy JSON import & controlled explicit import (AUD-014, AUD-029)", () => {
    it("never auto-imports stale JSON files during getDb() runtime initialization or default migrate-sqlite.mjs", () => {
      const legacyDir = path.join(tmpRoot, "legacy-auto-guard");
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(
        path.join(legacyDir, "products.json"),
        JSON.stringify([
          {
            id: "stale-p1",
            title: "Stale JSON Product",
            description: "Should not be auto-imported",
            price: 9999,
            currency: "₸",
          },
        ])
      );
      fs.writeFileSync(
        path.join(legacyDir, "leads.json"),
        JSON.stringify([
          {
            id: "stale-l1",
            name: "Старый Клиент",
            phone: "+7 701 555 44 33",
            idempotencyKey: "raw-key-1",
          },
        ])
      );

      // 1) Runtime getDb() must NOT import stale JSON
      const runtimeDbPath = path.join(legacyDir, "runtime.db");
      const conn = m.db.getDb(runtimeDbPath);
      const prodCount = (conn.prepare("SELECT COUNT(*) AS c FROM products").get() as { c: number }).c;
      const leadCount = (conn.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c;
      assert.equal(prodCount, 0, "getDb() must not implicitly import products.json");
      assert.equal(leadCount, 0, "getDb() must not implicitly import leads.json");
      m.db.closeDb(runtimeDbPath);

      // 2) Default CLI `migrate-sqlite.mjs` without `--import-legacy-json` must NOT import stale JSON
      const cliDbPath = path.join(legacyDir, "cli-default.db");
      const migrateRes = runNodeScript("scripts/migrate-sqlite.mjs", [
        "--db",
        cliDbPath,
      ]);
      assert.equal(migrateRes.ok, true, migrateRes.stderr);
      const migrateJson = JSON.parse(migrateRes.stdout) as {
        legacyImport: { requested: boolean; skipped: boolean; skipReason: string };
        counts: { products: number; leads: number };
      };
      assert.equal(migrateJson.legacyImport.requested, false);
      assert.equal(migrateJson.legacyImport.skipped, true);
      assert.equal(migrateJson.counts.products, 0);
      assert.equal(migrateJson.counts.leads, 0);
    });

    it("blocks legacy JSON import in production without explicit confirmation and enforces non-empty/idempotency guards", () => {
      const legacyDir = path.join(tmpRoot, "legacy-explicit");
      fs.mkdirSync(legacyDir, { recursive: true });
      fs.writeFileSync(
        path.join(legacyDir, "products.json"),
        JSON.stringify([
          { id: "leg-p1", title: "Услуга из JSON", description: "d", price: 12000, currency: "₸" },
        ])
      );
      fs.writeFileSync(
        path.join(legacyDir, "leads.json"),
        JSON.stringify([
          {
            id: "leg-l1",
            name: "Алия",
            phone: "+7 701 111 22 33",
            idempotencyKey: "k-abc",
          },
        ])
      );
      fs.writeFileSync(
        path.join(legacyDir, "orders.json"),
        JSON.stringify([
          {
            id: "leg-o1",
            customerName: "Алия",
            customerPhone: "+7 701 111 22 33",
            items: [
              { productId: "leg-p1", title: "Услуга", price: 1000, currency: "₸", qty: 1 },
              { productId: "leg-p2", title: "USD", price: 10, currency: "$", qty: 1 },
            ],
            total: 1000,
            currency: "₸",
            idempotencyKey: "ord-k1",
          },
        ])
      );

      const targetDb = path.join(legacyDir, "target.db");

      // Blocked in NODE_ENV=production without LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION=yes
      const prodBlocked = runNodeScript(
        "scripts/migrate-sqlite.mjs",
        ["--db", targetDb, "--import-legacy-json"],
        { NODE_ENV: "production", LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION: undefined }
      );
      assert.equal(prodBlocked.ok, false);
      assert.match(prodBlocked.stderr, /LEGACY_JSON_IMPORT_CONFIRM_PRODUCTION=yes/);

      // Programmatic runLegacyJsonMigration also blocks in production without confirmation
      const prevEnv = process.env.NODE_ENV;
      (process.env as Record<string, string | undefined>).NODE_ENV = "production";
      try {
        assert.throws(
          () => m.db.runLegacyJsonMigration({ dbPath: targetDb, jsonDir: legacyDir }),
          /legacy_json_import_blocked_in_production/
        );
      } finally {
        (process.env as Record<string, string | undefined>).NODE_ENV = prevEnv;
      }

      // Explicit controlled import succeeds on empty DB
      const imported = runNodeScript("scripts/migrate-sqlite.mjs", [
        "--db",
        targetDb,
        "--import-legacy-json",
      ]);
      assert.equal(imported.ok, true, imported.stderr);
      const parsed = JSON.parse(imported.stdout) as {
        legacyImport: {
          skipped: boolean;
          productsImported: number;
          leadsImported: number;
          ordersImported: number;
        };
      };
      assert.equal(parsed.legacyImport.skipped, false);
      assert.equal(parsed.legacyImport.productsImported, 1);
      assert.equal(parsed.legacyImport.leadsImported, 1);
      assert.equal(parsed.legacyImport.ordersImported, 1);

      // Verify consistent `phoneKey:` idempotency prefix on BOTH leads and orders, and no fake FX total
      const conn = m.db.getDb(targetDb);
      const leadRow = conn
        .prepare("SELECT idempotency_key FROM leads WHERE id = 'leg-l1'")
        .get() as { idempotency_key: string };
      assert.equal(leadRow.idempotency_key, "77011112233:k-abc");
      const orderRow = conn
        .prepare("SELECT total, idempotency_key FROM orders WHERE id = 'leg-o1'")
        .get() as { total: number; idempotency_key: string };
      assert.equal(orderRow.total, 1000, "mixed-currency historical order must not use fake FX rates");
      assert.equal(orderRow.idempotency_key, "77011112233:ord-k1");
      m.db.closeDb(targetDb);

      // Re-running without --force is skipped cleanly
      const secondRun = runNodeScript("scripts/migrate-sqlite.mjs", [
        "--db",
        targetDb,
        "--import-legacy-json",
      ]);
      assert.equal(secondRun.ok, true, secondRun.stderr);
      const secondParsed = JSON.parse(secondRun.stdout) as {
        legacyImport: { skipped: boolean; skipReason: string };
      };
      assert.equal(secondParsed.legacyImport.skipped, true);
      assert.equal(secondParsed.legacyImport.skipReason, "already_migrated");

      // Non-empty DB without `legacy_json_v1` also refuses implicit merge unless --force
      const populatedDb = path.join(legacyDir, "already-live.db");
      const popConn = m.db.getDb(populatedDb);
      const ts = new Date().toISOString();
      popConn
        .prepare(
          "INSERT INTO products (id, title, description, price, currency, type, includes_json, active, created_at, updated_at) VALUES ('live-p1', 'Live Product', 'd', 50000, '₸', 'service', '[]', 1, ?, ?)"
        )
        .run(ts, ts);
      m.db.closeDb(populatedDb);

      const guardRun = runNodeScript("scripts/migrate-sqlite.mjs", [
        "--db",
        populatedDb,
        "--import-legacy-json",
      ]);
      assert.equal(guardRun.ok, true, guardRun.stderr);
      const guardParsed = JSON.parse(guardRun.stdout) as {
        legacyImport: { skipped: boolean; skipReason: string };
        counts: { products: number };
      };
      assert.equal(guardParsed.legacyImport.skipped, true);
      assert.equal(guardParsed.legacyImport.skipReason, "non_empty_database");
      assert.equal(guardParsed.counts.products, 1);
    });
  });

  describe("3. Unified phone validation across frontend, backend, invoices & RU/KK (AUD-029, AUD-017)", () => {
    it("accepts KZ mobile and KZ landline numbers while rejecting non-KZ, incomplete, and noisy inputs", () => {
      // Valid KZ mobiles
      for (const valid of [
        "+7 707 123 45 67",
        "8 701 555 44 33",
        "77471112233",
        "777 999 88 77",
        "+7 (705) 123-45-67",
      ]) {
        assert.equal(m.phone.isValidKzPhone(valid), true, `expected valid KZ phone: ${valid}`);
        assert.equal(m.phone.isValidKzMobilePhone(valid), true, `expected valid KZ mobile: ${valid}`);
      }

      // Valid KZ corporate/landline numbers (Almaty +7 727, Astana +7 7172)
      for (const landline of [
        "+7 727 300 00 00",
        "8 (7172) 12-34-56",
        "7273000000",
        "7 717 212 34 56",
      ]) {
        assert.equal(m.phone.isValidKzPhone(landline), true, `expected valid KZ landline: ${landline}`);
        assert.equal(m.phone.isValidKzMobilePhone(landline), false, `landline is not mobile: ${landline}`);
        assert.equal(m.phone.toWhatsAppPhone(landline)?.length, 11);
      }

      // Invalid numbers (non-KZ +7, incomplete, extra digits, letters/garbage)
      for (const invalid of [
        "+7 495 123 45 67", // Moscow RU
        "+7 999 123 45 67", // RU mobile
        "+7 000 000 00 00", // not KZ 77x
        "+7 707 123 45 6", // 10 digits with explicit '+'
        "+7 707 123 45 678", // 12 digits
        "call +7 707 123 45 67", // embedded letters
        "++7 707 123 45 67", // duplicate '+'
        "12345",
        "",
      ]) {
        assert.equal(m.phone.isValidKzPhone(invalid), false, `expected invalid KZ phone: ${invalid}`);
      }
    });

    it("unifies business/invoice phone validation (rejecting non-digit noise like '1-----')", () => {
      assert.equal(m.validators.validatePhoneLoose("+7 727 300 00 00"), true);
      assert.equal(m.validators.validatePhoneLoose("+7 000 000 00 00"), true);
      assert.equal(m.validators.validatePhoneLoose("+1 212 555 0199"), true);
      assert.equal(m.validators.validatePhoneLoose("1-----"), false);
      assert.equal(m.validators.validatePhoneLoose("++++++"), false);
      assert.equal(m.validators.validatePhoneLoose("12345"), false);
      assert.equal(m.validators.validatePhoneLoose("abc 1234567"), false);
    });

    it("matches placeholders and RU/KK phone error messages between i18n and API routes", async () => {
      const ruDict = m.i18n.getDictionary("ru");
      const kkDict = m.i18n.getDictionary("kk");

      assert.equal(ruDict.form.phonePlaceholder, "+7 7XX XXX XX XX");
      assert.equal(kkDict.form.phonePlaceholder, "+7 7XX XXX XX XX");
      assert.equal(ruDict.cart.checkoutPhoneError, m.phone.getKzPhoneErrorMessage("ru"));
      assert.equal(kkDict.cart.checkoutPhoneError, m.phone.getKzPhoneErrorMessage("kk"));
      assert.ok(ruDict.cart.checkoutPhoneError.includes("+7 7XX XXX XX XX"));
      assert.ok(kkDict.cart.checkoutPhoneError.includes("+7 7XX XXX XX XX"));

      // Backend /api/lead returns matching KK error when locale === 'kk'
      const badKkLead = await m.leadRoute.POST(
        new NextRequest("http://turan.test/api/lead", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Айжан", phone: "+7 495 123 45 67", locale: "kk" }),
        })
      );
      assert.equal(badKkLead.status, 400);
      const badKkBody = (await badKkLead.json()) as { fieldErrors?: { phone?: string } };
      assert.equal(badKkBody.fieldErrors?.phone, kkDict.cart.checkoutPhoneError);

      // Backend /api/lead accepts KZ landline (+7 727) consistently with frontend
      const goodLandlineLead = await m.leadRoute.POST(
        new NextRequest("http://turan.test/api/lead", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "ТОО Алматы", phone: "+7 727 300 00 00", locale: "ru" }),
        })
      );
      assert.equal(goodLandlineLead.status, 200);

      // AI order tool rejects invalid qty strictly instead of silently clamping (AUD-017)
      const badQtyResult = await m.orderTool.orderTool.execute(
        {
          customerName: "Алия",
          customerPhone: "+7 707 123 45 67",
          productId: "p1",
          qty: -5,
        },
        { locale: "ru", channel: "web" }
      );
      assert.equal((badQtyResult.data as { created: boolean; error: string }).created, false);
      assert.equal((badQtyResult.data as { error: string }).error, "invalid_qty");
    });
  });

  describe("4. Proven dead-code cleanup verification (AUD-027)", () => {
    it("confirms legacy src/lib/aiym.ts and unused client exports are removed while active exports remain", () => {
      assert.equal(
        fs.existsSync(path.join(process.cwd(), "src", "lib", "aiym.ts")),
        false,
        "unused legacy facade src/lib/aiym.ts must be deleted"
      );
      const clientExports = m.clients as Record<string, unknown>;
      assert.equal(typeof clientExports.getClients, "undefined");
      assert.equal(typeof clientExports.syncClientsFromOrders, "undefined");
      assert.equal(typeof clientExports.upsertClient, "undefined");
      assert.equal(typeof clientExports.upsertClientInTx, "function");
      assert.equal(typeof clientExports.getClientsWithStats, "function");
      assert.equal(typeof clientExports.deleteClient, "function");
    });
  });
});
