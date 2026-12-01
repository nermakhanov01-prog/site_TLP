import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { NextRequest } from "next/server";
import {
  createTestEnv,
  runMigrationScript,
  sampleDraft,
  TEST_COMPANY,
  type TestEnv,
} from "../invoices/helpers";

type Mods = {
  db: typeof import("@/lib/db");
  auth: typeof import("@/lib/admin-auth");
  company: typeof import("@/lib/invoices/company");
  repo: typeof import("@/lib/invoices/repository");
  issue: typeof import("@/lib/invoices/issue");
  input: typeof import("@/lib/invoices/input");
  redact: typeof import("@/lib/observability/redact");
  context: typeof import("@/lib/observability/context");
  logger: typeof import("@/lib/observability/logger");
  env: typeof import("@/lib/observability/env");
  alerts: typeof import("@/lib/observability/alerts");
  metrics: typeof import("@/lib/observability/metrics");
  shutdown: typeof import("@/lib/observability/shutdown");
  csp: typeof import("@/lib/observability/csp");
  health: typeof import("@/lib/observability/health");
  worker: typeof import("@/lib/integrations/worker");
  outbox: typeof import("@/lib/integrations/outbox");
  liveRoute: typeof import("@/app/api/health/live/route");
  readyRoute: typeof import("@/app/api/health/ready/route");
  adminHealthRoute: typeof import("@/app/api/admin/system/health/route");
  loginRoute: typeof import("@/app/api/admin/login/route");
};

let env: TestEnv;
let m: Mods;
const origEnv = { ...process.env };

before(async () => {
  env = createTestEnv();
  process.env.ADMIN_PASSWORD = "super-secure-test-password-2026";
  process.env.ADMIN_SESSION_SECRET = "0123456789abcdef0123456789abcdef01234567";
  process.env.BACKUP_DIR = path.join(env.dir, "backups");
  delete process.env.BITRIX24_WEBHOOK_URL;
  delete process.env.TELEGRAM_BOT_TOKEN;
  delete process.env.TELEGRAM_CHAT_ID;
  delete process.env.OPENAI_API_KEY;
  delete process.env.ALERT_WEBHOOK_URL;

  m = {
    db: await import("@/lib/db"),
    auth: await import("@/lib/admin-auth"),
    company: await import("@/lib/invoices/company"),
    repo: await import("@/lib/invoices/repository"),
    issue: await import("@/lib/invoices/issue"),
    input: await import("@/lib/invoices/input"),
    redact: await import("@/lib/observability/redact"),
    context: await import("@/lib/observability/context"),
    logger: await import("@/lib/observability/logger"),
    env: await import("@/lib/observability/env"),
    alerts: await import("@/lib/observability/alerts"),
    metrics: await import("@/lib/observability/metrics"),
    shutdown: await import("@/lib/observability/shutdown"),
    csp: await import("@/lib/observability/csp"),
    health: await import("@/lib/observability/health"),
    worker: await import("@/lib/integrations/worker"),
    outbox: await import("@/lib/integrations/outbox"),
    liveRoute: await import("@/app/api/health/live/route"),
    readyRoute: await import("@/app/api/health/ready/route"),
    adminHealthRoute: await import("@/app/api/admin/system/health/route"),
    loginRoute: await import("@/app/api/admin/login/route"),
  };

  m.db.getDb();
  runMigrationScript(env.dbPath, ["--apply", "--backup-dir", path.join(env.dir, "mig-bk")]);
  execFileSync(
    process.execPath,
    [
      "scripts/migrate-security.mjs",
      "--db",
      env.dbPath,
      "--apply",
      "--backup-dir",
      path.join(env.dir, "mig-bk"),
    ],
    { cwd: process.cwd(), encoding: "utf8", env: { ...process.env, NODE_ENV: "test" } }
  );
  m.company.updateCompanySettings(m.company.parseCompanySettingsInput(TEST_COMPANY));
});

after(() => {
  m.logger.setLogSink(null);
  m.alerts.resetAlertsStore();
  m.metrics.resetTelemetryStore();
  m.shutdown.resetShutdownStateForTests();
  Object.assign(process.env, origEnv);
  m.db.closeDb();
  env.cleanup();
});

describe("1. Structured JSON logger & sensitive data redaction", () => {
  it("emits valid JSON with all trace fields and strips secrets, tokens, cookies, PII, and buffers", () => {
    const captured: string[] = [];
    m.logger.setLogSink((_entry, serialized) => {
      captured.push(serialized);
    });

    try {
      m.context.runWithRequestContext(
        { requestId: "req_test_001", correlationId: "corr_test_999" },
        () => {
          m.logger.logger.error({
            module: "orders",
            operation: "create_order",
            duration: 42.7,
            status: 500,
            errorCode: "upstream_failed",
            entityId: "o_abc123",
            errorMessage:
              "Failed calling https://corp.bitrix24.kz/rest/1/secr3tToken99/crm.lead.add.json with Bearer sk-proj-supersecretkey1234567890 for client +7 701 555 44 33 user@example.kz BIN 990101300123 IBAN KZ86125KZT5004100100 cookie turan_admin_session=abc.def bot123456789:AABBCCDDEEFFGGHHIIJJKKLLMM",
            meta: {
              password: "my-secret-password",
              apiKey: "sk-12345678901234567890",
              customerPhone: "+7 707 123 45 67",
              pdfBuffer: Buffer.from("%PDF-1.7 confidential"),
              safeCount: 3,
            },
          });
        }
      );

      assert.equal(captured.length, 1);
      const raw = captured[0];
      const parsed = JSON.parse(raw) as Record<string, unknown>;

      assert.ok(typeof parsed.timestamp === "string");
      assert.equal(parsed.level, "error");
      assert.equal(parsed.requestId, "req_test_001");
      assert.equal(parsed.correlationId, "corr_test_999");
      assert.equal(parsed.module, "orders");
      assert.equal(parsed.operation, "create_order");
      assert.equal(parsed.duration, 43);
      assert.equal(parsed.status, 500);
      assert.equal(parsed.errorCode, "upstream_failed");
      assert.equal(parsed.entityId, "o_abc123");

      // Zero leakage of secrets, PII, cookies, or document contents
      for (const forbidden of [
        "secr3tToken99",
        "sk-proj-supersecretkey1234567890",
        "701 555 44 33",
        "user@example.kz",
        "990101300123",
        "KZ86125KZT5004100100",
        "abc.def",
        "AABBCCDDEEFFGGHHIIJJKKLLMM",
        "my-secret-password",
        "sk-12345678901234567890",
        "707 123 45 67",
        "confidential",
      ]) {
        assert.ok(!raw.includes(forbidden), `Sensitive data leaked in log: ${forbidden}`);
      }
      assert.equal((parsed.meta as Record<string, unknown>).safeCount, 3);
    } finally {
      m.logger.setLogSink(null);
    }
  });
});

describe("2 & 3. Request ID propagation & Health checks (/live, /ready, /admin/system/health)", () => {
  it("propagates X-Correlation-Id and returns X-Request-Id; /ready hides internals from public and never writes rows", async () => {
    const db = m.db.getDb();
    const countBefore = {
      orders: (db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c,
      leads: (db.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c,
      outbox: (db.prepare("SELECT COUNT(*) AS c FROM integration_outbox").get() as { c: number }).c,
    };

    // Public /live
    const liveRes = await m.liveRoute.GET(
      new NextRequest("http://turan.test/api/health/live", {
        headers: { "x-correlation-id": "ui_corr_123456" },
      })
    );
    assert.equal(liveRes.status, 200);
    assert.ok(liveRes.headers.get("x-request-id"));
    assert.equal(liveRes.headers.get("x-correlation-id"), "ui_corr_123456");
    const liveBody = (await liveRes.json()) as Record<string, unknown>;
    assert.equal(liveBody.status, "ok");
    assert.equal("environment" in liveBody, false);

    // Public /ready even with ?details=1 MUST NOT disclose diagnostics or config
    for (let i = 0; i < 3; i += 1) {
      const readyRes = await m.readyRoute.GET(
        new NextRequest("http://turan.test/api/health/ready?details=1", {
          headers: { "x-correlation-id": "probe_corr_777" },
        })
      );
      assert.equal(readyRes.status, 200);
      assert.equal(readyRes.headers.get("x-correlation-id"), "probe_corr_777");
      const readyBody = (await readyRes.json()) as Record<string, unknown>;
      assert.equal(readyBody.status, "ready");
      assert.ok(typeof readyBody.requestId === "string");
      assert.equal("diagnostics" in readyBody, false, "must never leak diagnostics publicly");
      assert.equal("sqlite" in readyBody, false);
    }

    // Verify ZERO rows were created in SQLite during health checks
    const countAfter = {
      orders: (db.prepare("SELECT COUNT(*) AS c FROM orders").get() as { c: number }).c,
      leads: (db.prepare("SELECT COUNT(*) AS c FROM leads").get() as { c: number }).c,
      outbox: (db.prepare("SELECT COUNT(*) AS c FROM integration_outbox").get() as { c: number }).c,
    };
    assert.deepEqual(countAfter, countBefore);

    // Admin /ready?details=1 gets full diagnostics
    const session = m.auth.createAdminSession();
    const adminReadyRes = await m.readyRoute.GET(
      new NextRequest("http://turan.test/api/health/ready?details=1", {
        headers: { cookie: `${m.auth.ADMIN_COOKIE}=${session.token}` },
      })
    );
    assert.equal(adminReadyRes.status, 200);
    const adminReadyBody = (await adminReadyRes.json()) as {
      status: string;
      diagnostics: import("@/lib/observability/health").SystemHealthSnapshot;
    };
    assert.equal(adminReadyBody.diagnostics.sqlite.status, "healthy");

    // Admin-only /api/admin/system/health denies anonymous with 401 + requestId
    const unauthHealth = await m.adminHealthRoute.GET(
      new NextRequest("http://turan.test/api/admin/system/health")
    );
    assert.equal(unauthHealth.status, 401);
    const unauthBody = (await unauthHealth.json()) as { requestId?: string };
    assert.ok(unauthBody.requestId);
  });

  it("/ready reports 503 not_ready while a required core migration is missing (no false-positive readiness)", async () => {
    const db = m.db.getDb();
    const row = db
      .prepare("SELECT id, applied_at, details_json FROM schema_migrations WHERE id = 'integrations_outbox_v1'")
      .get() as { id: string; applied_at: string; details_json: string } | undefined;
    assert.ok(row, "fixture must have integrations_outbox_v1 applied");

    try {
      db.prepare("DELETE FROM schema_migrations WHERE id = 'integrations_outbox_v1'").run();

      const res = await m.readyRoute.GET(
        new NextRequest("http://turan.test/api/health/ready")
      );
      assert.equal(res.status, 503);
      const body = (await res.json()) as { status: string };
      assert.equal(body.status, "not_ready");

      const snap = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
      assert.equal(snap.ready, false);
      assert.deepEqual(snap.sqlite.missingCoreMigrations, ["integrations_outbox_v1"]);
    } finally {
      db.prepare(
        "INSERT OR REPLACE INTO schema_migrations (id, applied_at, details_json) VALUES (?, ?, ?)"
      ).run(row.id, row.applied_at, row.details_json);
    }

    const restored = await m.readyRoute.GET(
      new NextRequest("http://turan.test/api/health/ready")
    );
    assert.equal(restored.status, 200);
  });
});

describe("4 & 5. Honest integration monitoring (no_data vs not_configured vs healthy; zero AI pings)", () => {
  it("reports not_configured when missing and no_data when configured with zero requests", async () => {
    m.metrics.resetTelemetryStore();
    const snapUnconfigured = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
    assert.equal(snapUnconfigured.integrations.bitrix24.status, "not_configured");
    assert.equal(snapUnconfigured.integrations.telegram.status, "not_configured");
    assert.equal(snapUnconfigured.integrations.openai.status, "not_configured");
    assert.equal(snapUnconfigured.backup.status, "no_data");
    assert.equal(snapUnconfigured.restoreVerification.status, "no_data");

    // Configure OpenAI + Bitrix24 without making any calls -> MUST be "no_data", NOT "healthy"
    process.env.OPENAI_API_KEY = "sk-test-fake-key-for-status-check-123456";
    process.env.BITRIX24_WEBHOOK_URL = "https://example.bitrix24.kz/rest/1/abc/crm.lead.add.json";
    try {
      const snapNoTraffic = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
      assert.equal(snapNoTraffic.integrations.openai.status, "no_data");
      assert.equal(snapNoTraffic.integrations.openai.totalCalls, 0);
      assert.equal(snapNoTraffic.integrations.bitrix24.status, "no_data");

      // Record a real passive OpenAI outcome -> transitions honestly to healthy
      m.metrics.recordOpenAiCallOutcome({ ok: true, model: "gpt-4o-mini", durationMs: 320 });
      const snapAfterCall = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
      assert.equal(snapAfterCall.integrations.openai.status, "healthy");
      assert.equal(snapAfterCall.integrations.openai.totalCalls, 1);
      assert.equal(snapAfterCall.integrations.openai.lastLatencyMs, 320);
    } finally {
      delete process.env.OPENAI_API_KEY;
      delete process.env.BITRIX24_WEBHOOK_URL;
    }
  });
});

describe("6. Alerting deduplication, rate-limiting, and Telegram-outage resilience", () => {
  it("deduplicates alerts within cooldown and bypasses Telegram for Telegram outages", () => {
    m.alerts.resetAlertsStore();
    let webhookCalls = 0;
    let telegramCalls = 0;
    process.env.ALERT_WEBHOOK_URL = "https://alerts.example.kz/hook";

    m.alerts.configureAlertTransport({
      sendWebhook: async () => {
        webhookCalls += 1;
        return true;
      },
      sendTelegram: async () => {
        telegramCalls += 1;
        return true;
      },
    });

    try {
      const t0 = 1_770_000_000_000;
      const first = m.alerts.emitSystemAlert({
        category: "api_error_spike",
        dedupKey: "spike-1",
        severity: "critical",
        title: "API 5xx burst",
        message: "10 errors in 5m",
        nowMs: t0,
        cooldownMs: 60_000,
      });
      assert.equal(first.dispatched, true);
      assert.equal(first.suppressed, false);
      assert.ok(first.channelsAttempted.includes("json_log"));
      assert.ok(first.channelsAttempted.includes("webhook"));
      assert.ok(first.channelsAttempted.includes("telegram"));
      assert.equal(webhookCalls, 1);
      assert.equal(telegramCalls, 1);

      // Duplicate inside cooldown -> suppressed!
      const dup = m.alerts.emitSystemAlert({
        category: "api_error_spike",
        dedupKey: "spike-1",
        severity: "critical",
        title: "API 5xx burst",
        message: "11 errors in 5m",
        nowMs: t0 + 10_000,
        cooldownMs: 60_000,
      });
      assert.equal(dup.dispatched, false);
      assert.equal(dup.suppressed, true);
      assert.equal(dup.alert.occurrences, 2);
      assert.equal(dup.alert.suppressedCount, 1);
      assert.equal(webhookCalls, 1);

      // After cooldown expires -> dispatches again
      const afterCooldown = m.alerts.emitSystemAlert({
        category: "api_error_spike",
        dedupKey: "spike-1",
        severity: "critical",
        title: "API 5xx burst",
        message: "still failing",
        nowMs: t0 + 65_000,
        cooldownMs: 60_000,
      });
      assert.equal(afterCooldown.dispatched, true);
      assert.equal(webhookCalls, 2);

      // Telegram-related outage MUST NOT rely on Telegram; uses json_log + admin_panel + independent webhook
      const tgOutage = m.alerts.emitSystemAlert({
        category: "outbox_backlog",
        dedupKey: "telegram-down",
        severity: "critical",
        title: "Telegram unavailable",
        message: "Telegram tasks failing",
        isTelegramRelated: true,
        nowMs: t0,
        cooldownMs: 60_000,
      });
      assert.equal(tgOutage.dispatched, true);
      assert.ok(tgOutage.channelsAttempted.includes("webhook"));
      assert.ok(!tgOutage.channelsAttempted.includes("telegram"));
      assert.equal(webhookCalls, 3);
      assert.equal(telegramCalls, 2); // unchanged!
    } finally {
      delete process.env.ALERT_WEBHOOK_URL;
      m.alerts.resetAlertsStore();
    }
  });

  it("triggers suspicious auth alert on repeated login failures", async () => {
    m.alerts.resetAlertsStore();
    m.metrics.resetTelemetryStore();

    for (let i = 0; i < 5; i += 1) {
      m.metrics.recordAuthSecurityEvent({
        ipBucket: "203.0.113.5",
        reason: "invalid_password",
        requestId: `req_auth_${i}`,
      });
    }

    const active = m.alerts.listSystemAlerts();
    assert.ok(
      active.some((a) => a.category === "auth_suspicious_activity"),
      "suspicious auth activity must raise alert"
    );
  });
});

describe("7. Startup environment validation", () => {
  it("flags missing/placeholder production secrets and misconfigured optional integrations", () => {
    const badProd = m.env.validateEnvironment({
      NODE_ENV: "production",
      ADMIN_PASSWORD: "change-me",
      ADMIN_SESSION_SECRET: "short",
      BITRIX24_WEBHOOK_URL: "http://insecure.example/rest/1/abc",
      TELEGRAM_BOT_TOKEN: "123456:TOKEN",
      // TELEGRAM_CHAT_ID missing -> partial config!
    });
    assert.equal(badProd.ok, false);
    assert.ok(badProd.requiredErrors.includes("ADMIN_PASSWORD"));
    assert.ok(badProd.requiredErrors.includes("ADMIN_SESSION_SECRET"));
    assert.equal(badProd.integrations.bitrix24, "misconfigured");
    assert.equal(badProd.integrations.telegram, "misconfigured");
    assert.equal(badProd.integrations.openai, "not_configured");
    assert.ok(!JSON.stringify(badProd).includes("123456:TOKEN"), "must never echo secrets");

    const goodProd = m.env.validateEnvironment({
      NODE_ENV: "production",
      ADMIN_PASSWORD: "RealStrongPassword!2026",
      ADMIN_SESSION_SECRET: "a".repeat(48),
      CSP_MODE: "report-only",
    });
    assert.equal(goodProd.ok, true);
    assert.equal(goodProd.requiredErrors.length, 0);
  });
});

describe("8. Graceful shutdown, Backup + PDF consistency, Restore verification, and safe-mode CSP", () => {
  it("executes backup with DB<->PDF consistency and isolated restore verification end-to-end", async () => {
    // Issue an invoice so there is a real stored PDF referenced by SQLite
    const draft = m.repo.createDraft(m.input.parseDraftInput(sampleDraft()));
    const issued = await m.issue.issueInvoice(draft.id);
    assert.equal(issued.pdfOk, true);

    const backupDir = path.join(env.dir, "backups");
    const backupOut = execFileSync(
      process.execPath,
      [
        "scripts/backup-sqlite.mjs",
        "--db",
        env.dbPath,
        "--backup-dir",
        backupDir,
        "--docs-dir",
        env.storageDir,
      ],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    const backupManifest = JSON.parse(backupOut) as import("@/lib/observability/health").BackupManifest;
    assert.equal(backupManifest.ok, true);
    assert.equal(backupManifest.consistency?.consistent, true);
    assert.ok((backupManifest.consistency?.verifiedFiles ?? 0) >= 1);
    assert.equal(backupManifest.consistency?.missingFiles, 0);
    assert.equal(backupManifest.consistency?.hashMismatches, 0);

    // Run isolated restore verification script (restores into /tmp, verifies integrity + FK + PDF SHA-256)
    const verifyOut = execFileSync(
      process.execPath,
      ["scripts/verify-backup-restore.mjs", "--backup-dir", backupDir],
      { cwd: process.cwd(), encoding: "utf8" }
    );
    const verifyManifest = JSON.parse(verifyOut) as import("@/lib/observability/health").RestoreVerifyManifest;
    assert.equal(verifyManifest.ok, true);
    assert.equal(verifyManifest.integrityCheck, "ok");
    assert.equal(verifyManifest.foreignKeyViolations, 0);
    assert.ok(verifyManifest.pdfVerified >= 1);
    assert.equal(verifyManifest.pdfMissing, 0);
    assert.equal(verifyManifest.pdfHashMismatches, 0);

    // System health snapshot now reflects real verified backup & restore results!
    const snap = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
    assert.equal(snap.backup.status, "healthy");
    assert.equal(snap.restoreVerification.status, "healthy");
    assert.equal(snap.backup.lastBackup?.consistency?.consistent, true);
    assert.equal(snap.restoreVerification.lastCheck?.ok, true);

    // Corrupt a mirrored PDF and verify restore check detects the SHA-256 mismatch
    const row = m.db
      .getDb()
      .prepare("SELECT pdf_path FROM invoices WHERE id = ?")
      .get(draft.id) as { pdf_path: string };
    const mirroredPdf = path.join(backupDir, "invoice-docs", row.pdf_path);
    const originalBytes = fs.readFileSync(mirroredPdf);
    fs.writeFileSync(mirroredPdf, Buffer.from("%PDF-tampered-in-backup"));
    try {
      assert.throws(() =>
        execFileSync(
          process.execPath,
          ["scripts/verify-backup-restore.mjs", "--backup-dir", backupDir],
          { cwd: process.cwd(), encoding: "utf8", stdio: "pipe" }
        )
      );
      const failedSnap = m.health.collectSystemHealthSnapshot({ evaluateAlerts: false });
      assert.equal(failedSnap.restoreVerification.status, "unhealthy");
      assert.equal(failedSnap.restoreVerification.lastCheck?.pdfHashMismatches, 1);
    } finally {
      fs.writeFileSync(mirroredPdf, originalBytes);
    }
  });

  it("graceful shutdown stops new task claims, drains active operations, and marks /live 503", async () => {
    m.shutdown.resetShutdownStateForTests();
    let completed = false;
    const activeOp = m.shutdown.trackActiveOperation(
      new Promise<void>((resolve) =>
        setTimeout(() => {
          completed = true;
          resolve();
        }, 40)
      )
    );

    await m.shutdown.executeGracefulShutdown({
      signal: "SIGTERM",
      timeoutMs: 2_000,
      closeDatabase: false,
    });
    await activeOp;

    assert.equal(completed, true, "active operation must complete before shutdown finishes");
    assert.equal(m.shutdown.isProcessShuttingDown(), true);

    const liveRes = await m.liveRoute.GET(new NextRequest("http://turan.test/api/health/live"));
    assert.equal(liveRes.status, 503);
    const liveBody = (await liveRes.json()) as { status: string };
    assert.equal(liveBody.status, "shutting_down");

    m.shutdown.resetShutdownStateForTests();
  });

  it("builds Next.js-compatible CSP in safe report-only mode by default and enforce mode on opt-in", () => {
    const safeHeaders = m.csp.buildCspHeaders({ mode: "report-only", isDev: false });
    const enforcedFrame = safeHeaders.find((h) => h.key === "Content-Security-Policy");
    const reportOnly = safeHeaders.find(
      (h) => h.key === "Content-Security-Policy-Report-Only"
    );
    assert.equal(enforcedFrame?.value, "frame-ancestors 'self'");
    assert.ok(reportOnly?.value.includes("default-src 'self'"));
    assert.ok(reportOnly?.value.includes("object-src 'none'"));
    assert.ok(!reportOnly?.value.includes("'unsafe-eval'"), "prod CSP must not include unsafe-eval");

    const enforcedHeaders = m.csp.buildCspHeaders({ mode: "enforce", isDev: false });
    assert.equal(enforcedHeaders.length, 1);
    assert.equal(enforcedHeaders[0].key, "Content-Security-Policy");
    assert.ok(enforcedHeaders[0].value.includes("default-src 'self'"));
  });
});
