import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "turan-next-build-"));

try {
  const nextBin = path.join(
    process.cwd(),
    "node_modules",
    ".bin",
    process.platform === "win32" ? "next.cmd" : "next"
  );

  const result = spawnSync(nextBin, ["build"], {
    cwd: process.cwd(),
    stdio: "inherit",
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      DATABASE_PATH: path.join(tempDir, "build.db"),
      INVOICE_STORAGE_DIR: path.join(tempDir, "invoice-docs"),
      BACKUP_DIR: path.join(tempDir, "backups"),
      ADMIN_PASSWORD:
        process.env.ADMIN_PASSWORD || "IsolatedBuildPassword!2026",
      ADMIN_SESSION_SECRET:
        process.env.ADMIN_SESSION_SECRET ||
        "isolated-build-session-secret-0123456789abcdef",
    },
  });

  if (result.error) {
    throw result.error;
  }
  process.exit(result.status ?? 1);
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
