import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import nextConfig from "../../next.config";
import {
  buildNextRequest,
  createFullPlatformEnv,
  type FullTestPlatformEnv,
} from "../helpers/fixtures";
import { sampleDraft, TEST_COMPANY } from "../invoices/helpers";

let env: FullTestPlatformEnv;
const origEnv = { ...process.env };

let dbMod: typeof import("@/lib/db");
let authMod: typeof import("@/lib/admin-auth");
let companyMod: typeof import("@/lib/invoices/company");
let storageMod: typeof import("@/lib/invoices/storage");
let sanitizeMod: typeof import("@/lib/integrations/sanitize");
let pdfValMod: typeof import("@/core/pdf/validation");
let attachmentsMod: typeof import("@/core/ai/attachments");
let docRegMod: typeof import("@/core/ai/documents/registry");
let chatRoute: typeof import("@/app/api/chat/route");
let leadRoute: typeof import("@/app/api/lead/route");
let invoicesRoute: typeof import("@/app/api/invoices/route");
let healthReadyRoute: typeof import("@/app/api/health/ready/route");

before(async () => {
  env = await createFullPlatformEnv("turan-security-");
  dbMod = await import("@/lib/db");
  authMod = await import("@/lib/admin-auth");
  companyMod = await import("@/lib/invoices/company");
  storageMod = await import("@/lib/invoices/storage");
  sanitizeMod = await import("@/lib/integrations/sanitize");
  pdfValMod = await import("@/core/pdf/validation");
  attachmentsMod = await import("@/core/ai/attachments");
  docRegMod = await import("@/core/ai/documents/registry");
  chatRoute = await import("@/app/api/chat/route");
  leadRoute = await import("@/app/api/lead/route");
  invoicesRoute = await import("@/app/api/invoices/route");
  healthReadyRoute = await import("@/app/api/health/ready/route");
});

after(async () => {
  Object.assign(process.env, origEnv);
  if (env) await env.cleanup();
});

beforeEach(() => {
  process.env.ADMIN_PASSWORD = env.adminPassword;
  process.env.ADMIN_SESSION_SECRET = env.adminSecret;
  const db = dbMod.getDb();
  db.exec(`
    DELETE FROM invoices WHERE status = 'draft';
    DELETE FROM rate_limits;
    DELETE FROM admin_sessions;
  `);
  companyMod.updateCompanySettings(
    companyMod.parseCompanySettingsInput(TEST_COMPANY)
  );
});

describe("Security: Input Hardening, XSS/URL/Control-Char Injection & Payload Budgets", () => {
  it("blocks script/HTML/URL/control-char injection in PDF and Invoice inputs", () => {
    assert.throws(
      () => pdfValMod.assertSafeUserText("<script>alert(1)</script>", "comment", 200),
      /HTML|скрипт|недопустим/i
    );
    assert.throws(
      () => pdfValMod.assertSafeUserText("Click https://phish.example", "comment", 200),
      /URL/
    );
    assert.throws(
      () => pdfValMod.assertSafeUserText("bad\u0000nullbyte", "comment", 200),
      /управляющ/i
    );
    assert.throws(
      () => pdfValMod.assertSafeUserText('<img src=x onerror="alert(1)">', "title", 200),
      /HTML/i
    );
  });

  it("blocks invalid UTF-8 and oversized 413 payloads cleanly", async () => {
    const cookie = `${authMod.ADMIN_COOKIE}=${
      authMod.createAdminSession({ ipAddress: "127.0.0.1", userAgent: "sec" }).token
    }`;

    const hugeInv = await invoicesRoute.POST(
      buildNextRequest("http://turan.test/api/invoices", {
        method: "POST",
        headers: {
          origin: "http://turan.test",
          "sec-fetch-site": "same-origin",
          cookie,
        },
        body: { ...sampleDraft(), note: "X".repeat(140_000) },
      })
    );
    assert.equal(hugeInv.status, 413);

    const badUtf8Req = buildNextRequest("http://turan.test/api/lead", {
      method: "POST",
      rawBody: Buffer.from([0x7b, 0xff, 0xfe, 0x7d]),
    });
    const utf8Res = await leadRoute.POST(badUtf8Req);
    assert.equal(utf8Res.status, 400);
  });
});

describe("Security: Attachment MIME Spoofing, SVG Blocking & Path Traversal", () => {
  it("rejects disguised executables, SVG scripts, and fake PDF MIME uploads in AI chat", async () => {
    const fakePdfWithExeBytes = Buffer.from("MZ\x90\x00\x03\x00\x00\x00not-a-pdf");
    const svgPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    );

    // Direct attachment sanitizer blocks SVG image & fake MIME
    assert.equal(
      attachmentsMod.isSafeRasterDataUrl(
        `data:image/svg+xml;base64,${svgPayload.toString("base64")}`
      ),
      false
    );
    const validateDoc = docRegMod.createDocumentDataUrlValidator(["application/pdf"]);
    assert.equal(
      validateDoc(`data:application/x-msdownload;base64,TVqQ`, 10_000),
      false
    );

    const res = await chatRoute.POST(
      buildNextRequest("http://turan.test/api/chat", {
        method: "POST",
        body: {
          sessionId: "sec-upload-01",
          message: "Анализ вложений",
          attachments: [
            {
              name: "malware.pdf",
              mime: "application/pdf",
              kind: "document",
              data: `data:application/pdf;base64,${fakePdfWithExeBytes.toString("base64")}`,
            },
            {
              name: "xss.svg",
              mime: "image/svg+xml",
              kind: "image",
              data: `data:image/svg+xml;base64,${svgPayload.toString("base64")}`,
            },
          ],
        },
      })
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      documents: Array<{ name: string; text: string; error?: string }>;
    };
    assert.equal(body.documents.length, 2);
    assert.ok(body.documents.every((a) => Boolean(a.error) && a.text === ""));
  });

  it("blocks path traversal and malformed checksums in invoice PDF storage", () => {
    const validHash = "a".repeat(64);
    assert.deepEqual(
      storageMod.verifyStoredPdf("../../etc/passwd", validHash),
      { ok: false, reason: "invalid_path" }
    );
    assert.deepEqual(
      storageMod.verifyStoredPdf(
        "2026/../2025/00000000-0000-4000-8000-000000000000." + validHash + ".pdf",
        validHash
      ),
      { ok: false, reason: "invalid_path" }
    );
    assert.throws(
      () => storageMod.readInvoicePdf("../secret.pdf", validHash),
      /Некорректный путь/
    );
    const publicDir = path.resolve(process.cwd(), "public");
    assert.ok(!storageMod.invoiceStorageRoot().startsWith(publicDir + path.sep));
    assert.ok(fs.existsSync(env.dir));
  });
});

describe("Security: HTTP Security Headers, CSP, Secret Redaction & Non-Disclosure", () => {
  it("enforces strict security headers & CSP in next.config and hides sensitive info on errors/health", async () => {
    const headerSets = await nextConfig.headers!();
    const rootHeaders = headerSets.find((h) => h.source === "/:path*")!.headers;
    const map = new Map(rootHeaders.map((h) => [h.key.toLowerCase(), h.value]));

    assert.equal(map.get("x-frame-options"), "SAMEORIGIN");
    assert.equal(map.get("x-content-type-options"), "nosniff");
    assert.equal(map.get("referrer-policy"), "strict-origin-when-cross-origin");
    const csp = map.get("content-security-policy");
    const cspRo = map.get("content-security-policy-report-only");
    assert.ok(csp, "CSP header must be present");
    assert.match(csp, /frame-ancestors 'self'/);
    assert.ok(cspRo, "CSP Report-Only header must be present");
    assert.match(cspRo, /object-src 'none'/);

    const readyAnon = await healthReadyRoute.GET(
      buildNextRequest("http://turan.test/api/health/ready?details=1")
    );
    const anonJson = (await readyAnon.json()) as Record<string, unknown>;
    assert.equal("diagnostics" in anonJson, false);

    const leaked = sanitizeMod.sanitizeIntegrationError(
      "https://b24.kz/rest/1/my_secret_token_999/crm.lead.add.json bot123456789:ABC_XYZ_SECRET_999 sk-proj-secret123456 +7 777 123 45 67"
    );
    assert.ok(!leaked.includes("my_secret_token_999"));
    assert.ok(!leaked.includes("ABC_XYZ_SECRET_999"));
    assert.ok(!leaked.includes("sk-proj-secret123456"));
    assert.ok(!leaked.includes("123 45 67"));
  });
});
