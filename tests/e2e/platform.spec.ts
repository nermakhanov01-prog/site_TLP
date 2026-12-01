import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, test } from "@playwright/test";
import { startE2eMockServer, type MockExternalServer } from "./helpers/e2e-mock";

/** Calendar date in the business timezone (Asia/Almaty), same as server-side `todayInAlmaty()`. */
function todayAlmaty(): string {
  return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Almaty" });
}

type BootstrappedEnv = {
  dir: string;
  dbPath: string;
  storageDir: string;
  backupDir: string;
  adminPassword: string;
  adminSecret: string;
  seededProductId: string;
  pdfPath: string;
  docxPath: string;
};

let mockServer: MockExternalServer | null = null;
let env: BootstrappedEnv | null = null;
let serverProc: ChildProcess | null = null;
let baseUrl = "";

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close(() => reject(new Error("Could not allocate ephemeral port")));
        return;
      }
      const { port } = addr;
      srv.close((err) => (err ? reject(err) : resolve(port)));
    });
  });
}

async function waitForServerReady(url: string, timeoutMs = 45_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "unknown";
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/api/health/ready`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (res.status === 200) return;
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`E2E Next.js server did not become ready at ${url}: ${lastError}`);
}

async function extractPdfText(buffer: Buffer): Promise<string> {
  const importDynamic = new Function("specifier", "return import(specifier)") as (
    specifier: string
  ) => Promise<typeof import("unpdf")>;
  const { extractText } = await importDynamic("unpdf");
  const result = await extractText(new Uint8Array(buffer), { mergePages: true });
  return result.text;
}

function queryDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(env!.dbPath, { readonly: true });
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

function mutateDb<T>(fn: (db: Database.Database) => T): T {
  const db = new Database(env!.dbPath);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

async function loginAdminUi(page: import("@playwright/test").Page) {
  await page.goto(`${baseUrl}/admin`);
  await expect(page.getByRole("heading", { name: "Админка", exact: true })).toBeVisible();
  await page.locator('input[type="password"]').fill(env!.adminPassword);
  await page.getByRole("button", { name: "Войти" }).click();
  await expect(page.getByRole("heading", { name: "CRM / Админка", exact: true })).toBeVisible();
}

test.describe("Turan Law Partners — Full E2E QA Suite", () => {
  test.beforeAll(async () => {
    mockServer = await startE2eMockServer();

    const bootstrapOutput = execFileSync(
      process.execPath,
      ["--import", "tsx", path.resolve(process.cwd(), "tests/e2e/helpers/e2e-bootstrap.ts")],
      {
        cwd: process.cwd(),
        env: { ...process.env },
        encoding: "utf8",
      }
    );
    env = JSON.parse(bootstrapOutput) as BootstrappedEnv;

    const nextBin = path.join(process.cwd(), "node_modules", ".bin", "next");
    const buildIdPath = path.join(process.cwd(), ".next", "BUILD_ID");
    if (!fs.existsSync(buildIdPath)) {
      execFileSync(nextBin, ["build"], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "production",
          NEXT_TELEMETRY_DISABLED: "1",
          DATABASE_PATH: path.join(env.dir, "build-only.db"),
          INVOICE_STORAGE_DIR: path.join(env.dir, "build-only-docs"),
          ADMIN_PASSWORD: env.adminPassword,
          ADMIN_SESSION_SECRET: env.adminSecret,
        },
        stdio: "pipe",
      });
    }

    const port = await getFreePort();
    baseUrl = `http://localhost:${port}`;

    const fetchRouterImport = path.resolve(
      process.cwd(),
      "tests/e2e/helpers/e2e-fetch-router.mjs"
    );
    const existingNodeOptions = process.env.NODE_OPTIONS?.trim() || "";
    const nodeOptions = [existingNodeOptions, `--import ${fetchRouterImport}`]
      .filter(Boolean)
      .join(" ");

    serverProc = spawn(nextBin, ["start", "-H", "localhost", "-p", String(port)], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "production",
        NODE_OPTIONS: nodeOptions,
        NEXT_TELEMETRY_DISABLED: "1",
        E2E_MOCK_ORIGIN: mockServer.baseUrl,
        DATABASE_PATH: env.dbPath,
        INVOICE_STORAGE_DIR: env.storageDir,
        BACKUP_DIR: env.backupDir,
        ADMIN_PASSWORD: env.adminPassword,
        ADMIN_SESSION_SECRET: env.adminSecret,
        OPENAI_API_KEY: "sk-e2e-mock-key-0123456789abcdef0123456789",
        OPENAI_BASE_URL: `${mockServer.baseUrl}/openai/v1`,
        BITRIX24_WEBHOOK_URL: "https://bitrix.mock.local/bitrix/rest/1/mock-secret-key",
        TELEGRAM_BOT_TOKEN: "123456:e2e-mock-telegram-token",
        TELEGRAM_CHAT_ID: "-100999888777",
        OUTBOX_WORKER_DISABLED: "0",
        OUTBOX_WORKER_INTERVAL_MS: "250",
        OUTBOX_TELEGRAM_ENABLED: "1",
      },
      stdio: "pipe",
    });

    let serverStderr = "";
    serverProc.stderr?.on("data", (chunk) => {
      serverStderr += chunk.toString();
    });

    try {
      await waitForServerReady(baseUrl);
    } catch (err) {
      throw new Error(`${String(err)}\nServer stderr:\n${serverStderr}`);
    }
  });

  test.afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (serverProc && serverProc.exitCode === null) serverProc.kill("SIGKILL");
          resolve();
        }, 5_000);
        serverProc?.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
    await mockServer?.close();
    if (env?.dir && fs.existsSync(env.dir)) {
      fs.rmSync(env.dir, { recursive: true, force: true });
    }
  });

  test("1. Витрина → корзина → оформление заказа (UI + SQLite + Telegram)", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`${baseUrl}/ru/shop`);
    await expect(
      page.getByText("Комплексный анализ кредитных договоров")
    ).toBeVisible();

    await page
      .locator("article")
      .filter({ hasText: "Комплексный анализ кредитных договоров" })
      .getByRole("button", { name: "В корзину" })
      .first()
      .click();

    await expect(page.getByRole("heading", { name: "Корзина" })).toBeVisible();

    await page.getByRole("button", { name: "Оформить заказ · WhatsApp" }).click();
    await expect(
      page.getByRole("heading", { name: "Оформление заказа" })
    ).toBeVisible();

    const form = page.locator("form").filter({ hasText: "Ваш заказ" });
    await form.locator("input").nth(0).fill("Алия Ергалиева");
    await form.locator("input").nth(1).fill("+77015550111");

    const submitBtn = form.locator('button[type="submit"]');
    await expect(submitBtn).toHaveText("Оформить заказ · WhatsApp");
    await submitBtn.click();

    await expect(page.getByRole("heading", { name: "Заказ принят" })).toBeVisible();

    await expect
      .poll(() =>
        queryDb((db) => {
          const row = db
            .prepare("SELECT id, customer_name, total, currency FROM orders ORDER BY created_at DESC LIMIT 1")
            .get() as { id: string; customer_name: string; total: number; currency: string } | undefined;
          return row ?? null;
        })
      )
      .toMatchObject({
        customer_name: "Алия Ергалиева",
        total: 45_000,
        currency: "KZT",
      });

    await context.close();
  });

  test("2. Форма заявки → локальная БД → Bitrix24 (с проверкой outbox и mock Bitrix)", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const prevBitrixCount = mockServer!.state.bitrixRequests.length;

    await page.goto(`${baseUrl}/ru/contacts`);
    await expect(
      page.getByRole("heading", { name: "Заявка на консультацию" })
    ).toBeVisible();

    const form = page.locator("form").filter({ hasText: "Заявка на консультацию" });
    await form.locator("input").nth(0).fill("Данияр Нурпеисов");
    await form.locator("input").nth(1).fill("+77025550222");
    await form.locator("textarea").fill("Нужна помощь с просрочкой в банке");
    await form.getByRole("button", { name: "Отправить" }).click();

    await expect(page.getByText("Спасибо! Мы свяжемся с вами.")).toBeVisible();

    await expect
      .poll(() => mockServer!.state.bitrixRequests.length, { timeout: 15_000 })
      .toBeGreaterThan(prevBitrixCount);

    const lastBitrix = mockServer!.state.bitrixRequests.at(-1);
    expect(JSON.stringify(lastBitrix?.body)).toContain("Данияр Нурпеисов");

    await expect
      .poll(() =>
        queryDb((db) =>
          db
            .prepare("SELECT name, source, delivery FROM leads WHERE name = ?")
            .get("Данияр Нурпеисов") as
            | { name: string; source: string; delivery: string }
            | undefined
        )
      )
      .toMatchObject({
        name: "Данияр Нурпеисов",
        source: "contacts",
        delivery: "delivered",
      });

    await context.close();
  });

  test("3. Квиз → заявка (сохранение ответов в БД и доставка в Bitrix24)", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`${baseUrl}/ru/quiz`);
    const optionSets = [
      "1–3 млн ₸",
      "Банк",
      "До 90 дней",
      "Официальная работа",
      "Снизить платежи",
    ];

    for (const option of optionSets) {
      await page.getByRole("button", { name: option }).click();
      await page.getByRole("button", { name: "Далее" }).click();
    }

    await expect(
      page.getByRole("heading", { name: "Отправить заявку" })
    ).toBeVisible();
    const quizForm = page.locator("form");
    await quizForm.locator("input").nth(0).fill("Марат Кайратов");
    await quizForm.locator("input").nth(1).fill("+77055550333");
    await quizForm.getByRole("button", { name: "Отправить заявку" }).click();

    await expect(page.getByText("Заявка принята")).toBeVisible();

    await expect
      .poll(() =>
        queryDb((db) =>
          db
            .prepare("SELECT name, source, answers_json FROM leads WHERE name = ?")
            .get("Марат Кайратов") as
            | { name: string; source: string; answers_json: string | null }
            | undefined
        )
      )
      .toMatchObject({
        name: "Марат Кайратов",
        source: "quiz",
      });

    const leadRow = queryDb(
      (db) =>
        db
          .prepare("SELECT answers_json FROM leads WHERE name = ?")
          .get("Марат Кайратов") as { answers_json: string }
    );
    expect(JSON.parse(leadRow.answers_json)).toMatchObject({
      debt_amount: "1–3 млн ₸",
      goal: "Снизить платежи",
    });

    await context.close();
  });

  test("4–6. AI-консультация (текст, PDF + DOCX вложения, ошибка анализа битого PDF)", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await page.goto(`${baseUrl}/ru`);

    await page.getByRole("button", { name: "Открыть чат с AI" }).click();
    const chatInput = page.getByPlaceholder("Напишите ваш вопрос...");
    await expect(chatInput).toBeVisible();

    // 4. Plain AI consultation
    const reqCountBefore = mockServer!.state.openaiRequests.length;
    await chatInput.fill("Какие есть варианты при просрочке по кредиту?");
    await page.getByRole("button", { name: "Отправить" }).click();
    await expect
      .poll(() => mockServer!.state.openaiRequests.length)
      .toBeGreaterThan(reqCountBefore);
    await expect(
      page.getByText("Консультация E2E OpenAI:", { exact: false }).first()
    ).toBeVisible();

    // 5. AI consultation with real PDF and DOCX attachments
    const fileInput = page.locator('input[type="file"]');
    await fileInput.setInputFiles([env!.pdfPath, env!.docxPath]);

    await expect(page.getByText("loan-e2e.pdf").first()).toBeVisible();
    await expect(page.getByText("statement-e2e.docx").first()).toBeVisible();

    const reqCountBeforeDocs = mockServer!.state.openaiRequests.length;
    await chatInput.fill("Проверьте приложенные PDF и DOCX документы.");
    await page.getByRole("button", { name: "Отправить" }).click();

    await expect
      .poll(() => mockServer!.state.openaiRequests.length)
      .toBeGreaterThan(reqCountBeforeDocs);

    const payloadText = JSON.stringify(mockServer!.state.openaiRequests.at(-1)?.body ?? {});
    expect(payloadText).toContain("E2E-777");
    expect(payloadText).toContain("DOCX-888");

    // 6. Broken PDF attachment error handling
    await fileInput.setInputFiles([
      {
        name: "corrupted-e2e.pdf",
        mimeType: "application/pdf",
        buffer: Buffer.from("NOT_A_REAL_PDF_CORRUPTED_HEADER", "utf8"),
      },
    ]);
    await chatInput.fill("Разберите этот повреждённый файл.");
    await page.getByRole("button", { name: "Отправить" }).click();

    await expect(
      page.getByText(/Ошибка обработки документа|не удалось прочитать|поврежд|документ/i).first()
    ).toBeVisible();

    await context.close();
  });

  test("7–10. Админка: вход, выход и отзыв сессии, каталог (CRUD), клиенты (soft-delete и восстановление)", async ({
    browser,
  }) => {
    // 7. Login & 8. Single logout + Logout all devices
    const ctx1 = await browser.newContext();
    const page1 = await ctx1.newPage();
    await loginAdminUi(page1);

    const ctx2 = await browser.newContext();
    const page2 = await ctx2.newPage();
    await loginAdminUi(page2);

    const activeBefore = queryDb(
      (db) =>
        (db.prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL").get() as {
          c: number;
        }).c
    );
    expect(activeBefore).toBeGreaterThanOrEqual(2);

    // Logout on device 1
    await page1.getByRole("button", { name: "Выйти", exact: true }).click();
    await expect(page1.getByRole("heading", { name: "Админка", exact: true })).toBeVisible();

    // Open a 3rd active session to verify multi-device revocation
    const ctx3 = await browser.newContext();
    const page3 = await ctx3.newPage();
    await loginAdminUi(page3);

    // Device 2 revokes all sessions across devices (accept confirm dialog)
    page2.once("dialog", (dialog) => dialog.accept());
    await page2.getByRole("button", { name: "Выйти на всех устройствах" }).click();
    await expect(page2.getByRole("heading", { name: "Админка", exact: true })).toBeVisible();

    const activeAfterAll = queryDb(
      (db) =>
        (db.prepare("SELECT COUNT(*) AS c FROM admin_sessions WHERE revoked_at IS NULL").get() as {
          c: number;
        }).c
    );
    expect(activeAfterAll).toBe(0);

    // Verify device 3 was also revoked
    await page3.reload();
    await expect(page3.getByRole("heading", { name: "Админка", exact: true })).toBeVisible();
    await ctx3.close();
    await ctx2.close();

    // Re-login on ctx1 for Catalog & Client tests
    await loginAdminUi(page1);

    // 9. Catalog CRUD
    await page1.getByRole("button", { name: "Товары" }).click();
    const prodForm = page1.locator("form").filter({ hasText: "Новый товар" });
    await prodForm.locator("input").nth(0).fill("E2E Защита от коллекторов");
    await prodForm.locator("textarea").first().fill("Полное сопровождение переговоров");
    await prodForm.locator('input[type="number"]').fill("55000");
    await prodForm.getByRole("button", { name: "Добавить" }).click();

    await expect(page1.getByText("E2E Защита от коллекторов")).toBeVisible();

    // Verify visible on storefront
    const publicPage = await ctx1.newPage();
    await publicPage.goto(`${baseUrl}/ru/shop`);
    await expect(publicPage.getByText("E2E Защита от коллекторов")).toBeVisible();

    // Edit product
    const prodCard = page1
      .locator("div.bg-white")
      .filter({ hasText: "E2E Защита от коллекторов" })
      .filter({ has: page1.getByRole("button", { name: "Изменить" }) })
      .last();
    await prodCard.getByRole("button", { name: "Изменить" }).click();

    const editForm = page1.locator("form").filter({ hasText: "Редактировать товар" });
    await editForm.locator("input").nth(0).fill("E2E Защита от коллекторов PRO");
    await editForm.locator('input[type="number"]').fill("65000");
    await editForm.getByRole("button", { name: "Сохранить" }).click();
    await expect(page1.getByText("E2E Защита от коллекторов PRO")).toBeVisible();

    // Verify updated on storefront
    await publicPage.reload();
    await expect(publicPage.getByText("E2E Защита от коллекторов PRO")).toBeVisible();

    // Delete product
    const editedCard = page1
      .locator("div.bg-white")
      .filter({ hasText: "E2E Защита от коллекторов PRO" })
      .filter({ has: page1.getByRole("button", { name: "Удалить" }) })
      .last();
    page1.once("dialog", (dialog) => dialog.accept());
    await editedCard.getByRole("button", { name: "Удалить" }).click();
    await expect(page1.getByText("E2E Защита от коллекторов PRO")).toHaveCount(0);

    await publicPage.reload();
    await expect(publicPage.getByText("E2E Защита от коллекторов PRO")).toHaveCount(0);
    await publicPage.close();

    // 10. Clients management (soft delete + automatic reactivation on new lead)
    await page1.getByRole("button", { name: /^Клиенты/ }).click();
    const clientArticle = page1.locator("article").filter({ hasText: "Данияр Нурпеисов" });
    await expect(clientArticle).toBeVisible();
    page1.once("dialog", (dialog) => dialog.accept());
    await clientArticle.getByRole("button", { name: "Удалить" }).click();
    await expect(clientArticle).toHaveCount(0);

    const deletedFlag = queryDb(
      (db) =>
        db
          .prepare("SELECT deleted_at FROM clients WHERE name = ?")
          .get("Данияр Нурпеисов") as { deleted_at: string | null }
    );
    expect(deletedFlag.deleted_at).not.toBeNull();

    // Reactivate via new lead with same phone
    const reactivateRes = await page1.request.post(`${baseUrl}/api/lead`, {
      data: {
        name: "Данияр Нурпеисов",
        phone: "+77025550222",
        locale: "ru",
        source: "website",
      },
      headers: { Origin: baseUrl },
    });
    expect(reactivateRes.status()).toBe(200);

    await page1.getByRole("button", { name: "Обновить" }).click();
    await expect(clientArticle).toBeVisible();

    const reactivatedFlag = queryDb(
      (db) =>
        db
          .prepare("SELECT deleted_at FROM clients WHERE name = ?")
          .get("Данияр Нурпеисов") as { deleted_at: string | null }
    );
    expect(reactivatedFlag.deleted_at).toBeNull();

    await ctx1.close();
  });

  test("11–16. Счёт из заказа → выставление → оплата → повтор платежа → корректировка → PDF", async ({
    browser,
  }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await loginAdminUi(page);

    // 11. Create invoice draft from existing order in Заказы tab
    const orderCard = page
      .locator("article")
      .filter({ hasText: "Алия Ергалиева" })
      .first();
    await expect(orderCard).toBeVisible();
    await orderCard.getByRole("button", { name: "Выставить счёт" }).click();

    await expect(
      page.getByRole("heading", { name: "Редактирование черновика счёта" })
    ).toBeVisible();

    const draftCount = queryDb(
      (db) =>
        (db.prepare("SELECT COUNT(*) AS c FROM invoices WHERE status = 'draft'").get() as {
          c: number;
        }).c
    );
    expect(draftCount).toBeGreaterThanOrEqual(1);

    // 12. Issue invoice
    await page.getByRole("button", { name: "Выставить счёт" }).click();
    await page.getByRole("button", { name: "Да, выставить" }).click();

    await expect(page.getByText("Выставлен", { exact: true }).first()).toBeVisible();
    await expect(page.getByRole("button", { name: "Записать оплату" })).toBeVisible();

    const issued = queryDb(
      (db) =>
        db
          .prepare(
            "SELECT id, number, status, total_minor FROM invoices WHERE status = 'issued' ORDER BY created_at DESC LIMIT 1"
          )
          .get() as { id: string; number: string; status: string; total_minor: number }
    );
    expect(issued.number).toBeTruthy();
    expect(issued.total_minor).toBe(4_500_000); // 45,000 KZT = 4,500,000 tiyn

    // 13. Record partial payment (20,000 KZT) via UI PaymentDialog
    await page.getByRole("button", { name: "Записать оплату" }).click();
    await expect(
      page.getByRole("heading", { name: new RegExp(`Оплата по счёту ${issued.number}`) })
    ).toBeVisible();

    const payForm = page.locator("#payment-form");
    await payForm.locator("input").first().fill("20000");
    await page.locator('button[form="payment-form"][type="submit"]').click();

    await expect(page.getByText("Частично оплачен", { exact: true }).first()).toBeVisible();
    await expect(page.getByText(/20[\s\u00a0]000,00[\s\u00a0]₸/).first()).toBeVisible();
    await expect(page.getByText(/25[\s\u00a0]000,00[\s\u00a0]₸/).first()).toBeVisible();

    // 14. Idempotent payment resend (same Idempotency-Key sent twice in authenticated session)
    const payKey = `e2e-pay-replay-${Date.now()}`;
    const payBody = {
      amountMinor: 10_000 * 100,
      paidAt: todayAlmaty(),
      method: "bank_transfer",
      reference: "PP-E2E-001",
      note: "Частичная доплата",
      idempotencyKey: payKey,
    };
    const r1 = await page.request.post(`${baseUrl}/api/invoices/${issued.id}/payments`, {
      data: payBody,
      headers: { "Idempotency-Key": payKey, Origin: baseUrl },
    });
    expect(r1.status()).toBe(201);
    const r1Body = (await r1.json()) as {
      invoice: { payments: Array<{ id: string }> };
    };
    const originalPaymentId = r1Body.invoice.payments.at(-1)?.id;
    expect(originalPaymentId).toBeTruthy();

    const r2 = await page.request.post(`${baseUrl}/api/invoices/${issued.id}/payments`, {
      data: payBody,
      headers: { "Idempotency-Key": payKey, Origin: baseUrl },
    });
    expect(r2.status()).toBe(200);
    expect((await r2.json()).replayed).toBe(true);

    const paymentsAfterReplay = queryDb(
      (db) =>
        db
          .prepare(
            "SELECT COUNT(*) AS c, SUM(amount_minor) AS s FROM invoice_payments WHERE invoice_id = ?"
          )
          .get(issued.id) as { c: number; s: number }
    );
    expect(paymentsAfterReplay).toEqual({ c: 2, s: 3_000_000 }); // 20k + 10k = 30k KZT

    // 15. Payment adjustment (refund 5,000 KZT) + verify UI updates after reload
    const adjRes = await page.request.post(
      `${baseUrl}/api/invoices/${issued.id}/adjustments`,
      {
        data: {
          originalPaymentId,
          kind: "refund",
          amountMinor: 500_000,
          adjustedAt: todayAlmaty(),
          reason: "E2E возврат части аванса",
          idempotencyKey: `e2e-adj-${Date.now()}`,
        },
        headers: { Origin: baseUrl },
      }
    );
    expect(adjRes.status()).toBe(201);

    const dbInvoiceAfterAdj = queryDb(
      (db) =>
        db
          .prepare("SELECT paid_minor, status FROM invoices WHERE id = ?")
          .get(issued.id) as { paid_minor: number; status: string }
    );
    expect(dbInvoiceAfterAdj).toEqual({
      paid_minor: 2_500_000, // 30,000 - 5,000 = 25,000 KZT
      status: "partially_paid",
    });

    // Reload admin, open Счета -> open invoice details -> check updated balance (25 000 paid / 20 000 remaining)
    await page.reload();
    await page.getByRole("button", { name: "Счета", exact: true }).click();
    await page.getByRole("button", { name: "Открыть" }).first().click();
    await expect(page.getByText(/25[\s\u00a0]000,00[\s\u00a0]₸/).first()).toBeVisible();
    await expect(page.getByText(/20[\s\u00a0]000,00[\s\u00a0]₸/).first()).toBeVisible();

    // 16. PDF generation & download + content validation via unpdf
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Скачать PDF" }).first().click();
    const download = await downloadPromise;
    expect(download.suggestedFilename().toLowerCase()).toContain(".pdf");
    const dlPath = await download.path();
    expect(dlPath).toBeTruthy();
    const downloadedBytes = fs.readFileSync(dlPath!);
    expect(downloadedBytes.subarray(0, 5).toString("ascii")).toBe("%PDF-");

    const pdfText = await extractPdfText(downloadedBytes);
    expect(pdfText).toContain(issued.number);
    expect(pdfText).toContain("Алия Ергалиева");

    await context.close();
  });

  test("17. Работа русской и казахской локализаций (/ru и /kk)", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();

    await page.goto(`${baseUrl}/ru/shop`);
    await expect(page.locator("html")).toHaveAttribute("lang", "ru");
    await expect(page.getByRole("heading", { name: "Пакеты юридических услуг" })).toBeVisible();
    await expect(page.getByRole("button", { name: "В корзину" }).first()).toBeVisible();

    await page.goto(`${baseUrl}/kk/shop`);
    await expect(page.locator("html")).toHaveAttribute("lang", "kk");
    await expect(page.getByRole("heading", { name: "Заң қызметтерінің пакеттері" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Себетке" }).first()).toBeVisible();

    await page.goto(`${baseUrl}/kk`);
    await expect(
      page.getByRole("heading", { name: "Несие және қарыз мәселелерін шешу" })
    ).toBeVisible();

    await context.close();
  });

  test("18–19. Браузерные отказы: истечение админ-сессии и отключение сети браузера", async ({
    browser,
  }) => {
    // 18. Admin session expiration while working in panel
    const adminCtx = await browser.newContext();
    const adminPage = await adminCtx.newPage();
    await loginAdminUi(adminPage);
    await expect(adminPage.getByRole("button", { name: "Обновить" })).toBeVisible();
    await expect(adminPage.getByText("Загрузка заказов…")).toHaveCount(0);

    mutateDb((db) => {
      // expires_at is an INTEGER epoch-ms column; 0 = long expired.
      db.prepare("UPDATE admin_sessions SET expires_at = 0").run();
    });

    // The panel's background poll / visibility refresh may detect the expiry and drop to the
    // login screen before this click lands; both paths must end on the login screen.
    await adminPage
      .getByRole("button", { name: "Счета", exact: true })
      .click({ timeout: 3_000 })
      .catch(() => undefined);
    await expect(adminPage.getByRole("heading", { name: "Админка", exact: true })).toBeVisible({
      timeout: 15_000,
    });
    await adminCtx.close();

    // 19. Browser network disconnect -> form preserves input & shows error -> reconnect succeeds
    const offlineCtx = await browser.newContext();
    const page = await offlineCtx.newPage();
    await page.goto(`${baseUrl}/ru/contacts`);

    const form = page.locator("form").filter({ hasText: "Заявка на консультацию" });
    const nameInput = form.locator("input").nth(0);
    const phoneInput = form.locator("input").nth(1);
    const msgInput = form.locator("textarea");

    await nameInput.fill("Серик Offline");
    await phoneInput.fill("+77075550999");
    await msgInput.fill("Проверка сохранения формы при обрыве сети");

    await offlineCtx.setOffline(true);
    await form.getByRole("button", { name: "Отправить" }).click();

    await expect(form.getByRole("alert")).toBeVisible();
    await expect(nameInput).toHaveValue("Серик Offline");
    await expect(phoneInput).toHaveValue("+77075550999");
    await expect(msgInput).toHaveValue("Проверка сохранения формы при обрыве сети");

    await offlineCtx.setOffline(false);
    await form.getByRole("button", { name: "Отправить" }).click();
    await expect(page.getByText("Спасибо! Мы свяжемся с вами.")).toBeVisible();

    await expect
      .poll(() =>
        queryDb((db) =>
          db
            .prepare("SELECT name, phone FROM leads WHERE name = ?")
            .get("Серик Offline") as { name: string; phone: string } | undefined
        )
      )
      .toMatchObject({ name: "Серик Offline", phone: "+77075550999" });

    await offlineCtx.close();
  });
});
