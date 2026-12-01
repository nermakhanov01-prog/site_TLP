import fs from "node:fs";
import path from "node:path";
import { closeDb } from "@/lib/db";
import { createProduct } from "@/lib/products";
import {
  buildValidDocxBuffer,
  buildValidPdfBuffer,
  createFullPlatformEnv,
} from "../../helpers/fixtures";

async function main() {
  const env = await createFullPlatformEnv("turan-e2e-");

  const first = await createProduct({
    title: "Комплексный анализ кредитных договоров",
    description: "Юридическая оценка задолженности, штрафов и графика платежей.",
    price: 45_000,
    currency: "KZT",
    type: "service",
    image: "",
    cover: "navy",
    format: "Онлайн / офис Астана",
    duration: "3 рабочих дня",
    includes: ["Анализ договоров", "Расчёт переплаты", "План действий"],
    active: true,
  });

  await createProduct({
    title: "Досудебная претензия в банк или МФО",
    description: "Подготовка и направление мотивированной претензии кредитору.",
    price: 30_000,
    currency: "KZT",
    type: "service",
    image: "",
    cover: "gold",
    format: "Онлайн",
    duration: "2 рабочих дня",
    includes: ["Составление претензии", "Направление кредитору"],
    active: true,
  });

  closeDb();

  const fixturesDir = path.join(env.dir, "fixtures");
  fs.mkdirSync(fixturesDir, { recursive: true });
  const pdfPath = path.join(fixturesDir, "loan-e2e.pdf");
  const docxPath = path.join(fixturesDir, "statement-e2e.docx");

  const pdfBuf = await buildValidPdfBuffer([
    "ДОГОВОР БАНКОВСКОГО ЗАЙМА E2E-777: Основной долг 500000 KZT, просрочка 45 дней, кредитор АО Kaspi Bank.",
  ]);
  const docxBuf = buildValidDocxBuffer(["Задолженность Kaspi Bank DOCX-888 320000 KZT"]);
  fs.writeFileSync(pdfPath, pdfBuf);
  fs.writeFileSync(docxPath, docxBuf);

  process.stdout.write(
    JSON.stringify({
      dir: env.dir,
      dbPath: env.dbPath,
      storageDir: env.storageDir,
      backupDir: env.backupDir,
      adminPassword: env.adminPassword,
      adminSecret: env.adminSecret,
      seededProductId: first.id,
      pdfPath,
      docxPath,
    })
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
