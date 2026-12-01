import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { resolveDbPath } from "@/lib/db";
import { getDefaultOutboxWorker } from "@/lib/integrations/worker";
import { invoiceStorageRoot } from "@/lib/invoices/storage";
import {
  emitSystemAlert,
  listSystemAlerts,
  setAlertTelegramDegraded,
  type SystemAlertRecord,
} from "./alerts";
import { validateEnvironment, type EnvValidationReport } from "./env";
import {
  getTelemetrySnapshot,
  type ApiMetricsSnapshot,
  type ServiceHealthState,
} from "./metrics";
import { isProcessShuttingDown } from "./shutdown";

export type BackupManifest = {
  ok: boolean;
  timestamp: string;
  backupFile: string | null;
  dbSizeBytes: number | null;
  ordersCount: number | null;
  invoiceDocsCopied: number;
  invoiceDocsTotal: number;
  consistency: {
    checked: boolean;
    consistent: boolean;
    readyInvoicesCount: number;
    verifiedFiles: number;
    missingFiles: number;
    hashMismatches: number;
    orphanFiles: number;
  } | null;
  error?: string;
};

export type RestoreVerifyManifest = {
  ok: boolean;
  timestamp: string;
  backupFile: string;
  integrityCheck: string;
  foreignKeyViolations: number;
  tableCounts: Record<string, number>;
  pdfVerified: number;
  pdfMissing: number;
  pdfHashMismatches: number;
  error?: string;
};

export type IntegrationMonitorSnapshot = {
  status: ServiceHealthState;
  configured: "configured" | "not_configured" | "misconfigured";
  lastSuccessAt: string | null;
  lastErrorAt: string | null;
  lastErrorCode: string | null;
  failedAttempts: number;
  lastLatencyMs: number | null;
  avgLatencyMs: number | null;
  waitingTasks: number;
  stuckTasks: number;
  deliveryUnknownTasks: number;
  deliveredTotal: number;
};

export type SystemHealthSnapshot = {
  timestamp: string;
  overallStatus: "healthy" | "degraded" | "unhealthy";
  ready: boolean;
  shuttingDown: boolean;
  startedAt: string;
  sqlite: {
    status: ServiceHealthState;
    readable: boolean;
    fileSizeBytes: number | null;
    integrity: "ok" | "error" | "no_data";
    migrations: Record<string, boolean>;
    missingCoreMigrations: string[];
  };
  storage: {
    status: ServiceHealthState;
    invoiceDocsExists: boolean;
    invoiceDocsReadable: boolean;
    invoiceDocsWritable: boolean;
    backupDirExists: boolean;
  };
  outboxWorker: {
    status: ServiceHealthState;
    running: boolean;
    shuttingDown: boolean;
    activeCount: number;
    lastTickAt: string | null;
    lastRecovered: number;
  };
  queue: {
    available: boolean;
    waiting: number;
    pending: number;
    processing: number;
    retryScheduled: number;
    delivered: number;
    failed: number;
    configurationRequired: number;
    stuck: number;
    deliveryUnknown: number;
    total: number;
  };
  integrations: {
    bitrix24: IntegrationMonitorSnapshot;
    telegram: IntegrationMonitorSnapshot;
    openai: {
      status: ServiceHealthState;
      configured: "configured" | "not_configured" | "misconfigured";
      model: string | null;
      totalCalls: number;
      failedCalls: number;
      lastSuccessAt: string | null;
      lastErrorAt: string | null;
      lastErrorCode: string | null;
      lastLatencyMs: number | null;
      avgLatencyMs: number | null;
    };
  };
  pdfEngine: {
    status: ServiceHealthState;
    totalRenders: number;
    failedRenders: number;
    integrityFailures: number;
    lastSuccessAt: string | null;
    lastErrorAt: string | null;
    lastErrorCode: string | null;
    lastLatencyMs: number | null;
    avgLatencyMs: number | null;
    invoicesWithFailedPdf: number | null;
  };
  api: ApiMetricsSnapshot;
  authFailuresLast10m: number;
  backup: {
    status: ServiceHealthState;
    lastBackup: BackupManifest | null;
    backupFilesCount: number;
  };
  restoreVerification: {
    status: ServiceHealthState;
    lastCheck: RestoreVerifyManifest | null;
  };
  environment: EnvValidationReport;
  alerts: SystemAlertRecord[];
};

const REQUIRED_MIGRATIONS = [
  "auth_sessions_v1",
  "integrations_outbox_v1",
  "invoices_v1",
  "invoices_v2",
];

const ALL_TRACKED_MIGRATIONS = [...REQUIRED_MIGRATIONS, "invoices_v3"];

function resolveBackupDir(dbPath: string): string {
  const custom = process.env.BACKUP_DIR?.trim();
  return custom ? path.resolve(custom) : path.join(path.dirname(dbPath), "backups");
}

function readJsonManifest<T>(filePath: string): T | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, "utf8");
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function checkDirAccess(dirPath: string): {
  exists: boolean;
  readable: boolean;
  writable: boolean;
} {
  if (!fs.existsSync(dirPath)) {
    // Check if parent directory is writable so first write can create it safely
    const parent = path.dirname(dirPath);
    let parentWritable = false;
    try {
      fs.accessSync(parent, fs.constants.W_OK);
      parentWritable = true;
    } catch {
      parentWritable = false;
    }
    return { exists: false, readable: false, writable: parentWritable };
  }
  let readable = false;
  let writable = false;
  try {
    fs.accessSync(dirPath, fs.constants.R_OK);
    readable = true;
  } catch {
    readable = false;
  }
  try {
    fs.accessSync(dirPath, fs.constants.W_OK);
    writable = true;
  } catch {
    writable = false;
  }
  return { exists: true, readable, writable };
}

function emptyIntegrationMonitor(
  configured: "configured" | "not_configured" | "misconfigured"
): IntegrationMonitorSnapshot {
  return {
    status:
      configured === "not_configured"
        ? "not_configured"
        : configured === "misconfigured"
          ? "unhealthy"
          : "no_data",
    configured,
    lastSuccessAt: null,
    lastErrorAt: null,
    lastErrorCode: null,
    failedAttempts: 0,
    lastLatencyMs: null,
    avgLatencyMs: null,
    waitingTasks: 0,
    stuckTasks: 0,
    deliveryUnknownTasks: 0,
    deliveredTotal: 0,
  };
}

function queryIntegrationMonitorReadOnly(
  db: Database.Database,
  destination: "bitrix24" | "telegram",
  configured: "configured" | "not_configured" | "misconfigured",
  nowIso: string
): IntegrationMonitorSnapshot {
  const base = emptyIntegrationMonitor(configured);

  const taskCounts = db
    .prepare(
      `SELECT status, COUNT(*) AS cnt
       FROM integration_outbox
       WHERE destination = ?
       GROUP BY status`
    )
    .all(destination) as Array<{ status: string; cnt: number }>;

  const countMap = new Map(taskCounts.map((r) => [r.status, r.cnt]));
  const stuckRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM integration_outbox
       WHERE destination = ?
         AND status = 'processing'
         AND locked_until IS NOT NULL
         AND locked_until <= ?`
    )
    .get(destination, nowIso) as { cnt: number };

  const pending = countMap.get("pending") ?? 0;
  const processing = countMap.get("processing") ?? 0;
  const retryScheduled = countMap.get("retry_scheduled") ?? 0;
  const delivered = countMap.get("delivered") ?? 0;
  const failed = countMap.get("failed") ?? 0;
  const deliveryUnknown = countMap.get("delivery_unknown") ?? 0;
  const stuck = stuckRow.cnt;

  base.waitingTasks = pending + Math.max(0, processing - stuck) + retryScheduled;
  base.stuckTasks = stuck;
  base.deliveryUnknownTasks = deliveryUnknown;
  base.deliveredTotal = delivered;

  const lastSuccess = db
    .prepare(
      `SELECT a.finished_at
       FROM integration_outbox_attempts a
       JOIN integration_outbox o ON o.id = a.outbox_id
       WHERE o.destination = ?
         AND a.outcome IN ('delivered', 'reconciled_delivered', 'manual_delivered')
       ORDER BY a.id DESC
       LIMIT 1`
    )
    .get(destination) as { finished_at: string } | undefined;

  const lastError = db
    .prepare(
      `SELECT a.finished_at, a.error_code
       FROM integration_outbox_attempts a
       JOIN integration_outbox o ON o.id = a.outbox_id
       WHERE o.destination = ?
         AND a.outcome IN ('failed', 'retry_scheduled', 'delivery_unknown', 'configuration_required')
       ORDER BY a.id DESC
       LIMIT 1`
    )
    .get(destination) as { finished_at: string; error_code: string | null } | undefined;

  const failedAttemptsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM integration_outbox_attempts a
       JOIN integration_outbox o ON o.id = a.outbox_id
       WHERE o.destination = ?
         AND a.outcome IN ('failed', 'retry_scheduled', 'delivery_unknown')`
    )
    .get(destination) as { cnt: number };

  const latencyStats = db
    .prepare(
      `SELECT AVG(a.duration_ms) AS avg_ms,
              (SELECT a2.duration_ms
               FROM integration_outbox_attempts a2
               JOIN integration_outbox o2 ON o2.id = a2.outbox_id
               WHERE o2.destination = ?
               ORDER BY a2.id DESC
               LIMIT 1) AS last_ms
       FROM integration_outbox_attempts a
       JOIN integration_outbox o ON o.id = a.outbox_id
       WHERE o.destination = ?`
    )
    .get(destination, destination) as { avg_ms: number | null; last_ms: number | null };

  const totalAttemptsRow = db
    .prepare(
      `SELECT COUNT(*) AS cnt
       FROM integration_outbox_attempts a
       JOIN integration_outbox o ON o.id = a.outbox_id
       WHERE o.destination = ?`
    )
    .get(destination) as { cnt: number };

  base.lastSuccessAt = lastSuccess?.finished_at ?? null;
  base.lastErrorAt = lastError?.finished_at ?? null;
  base.lastErrorCode = lastError?.error_code ?? null;
  base.failedAttempts = failedAttemptsRow.cnt;
  base.lastLatencyMs =
    latencyStats.last_ms !== null ? Math.round(latencyStats.last_ms) : null;
  base.avgLatencyMs =
    latencyStats.avg_ms !== null ? Math.round(latencyStats.avg_ms) : null;

  // Honest status derivation: never report healthy without confirmed activity!
  if (configured === "not_configured") {
    base.status = "not_configured";
  } else if (configured === "misconfigured") {
    base.status = "unhealthy";
  } else if (totalAttemptsRow.cnt === 0) {
    base.status = "no_data";
  } else if (
    stuck > 0 ||
    failed > 0 ||
    (base.lastErrorAt &&
      (!base.lastSuccessAt || base.lastErrorAt > base.lastSuccessAt))
  ) {
    base.status = failed >= 3 || stuck > 0 ? "unhealthy" : "degraded";
  } else if (deliveryUnknown > 0 || retryScheduled > 0) {
    base.status = "degraded";
  } else if (base.lastSuccessAt) {
    base.status = "healthy";
  } else {
    base.status = "no_data";
  }

  return base;
}

/**
 * Strictly READ-ONLY system health collector.
 * Never creates or writes any business rows into SQLite and never invokes paid OpenAI APIs.
 */
export function collectSystemHealthSnapshot(options?: {
  nowMs?: number;
  evaluateAlerts?: boolean;
}): SystemHealthSnapshot {
  const nowMs = options?.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const shuttingDown = isProcessShuttingDown();
  const envReport = validateEnvironment();
  const telemetry = getTelemetrySnapshot(nowMs);
  const dbPath = resolveDbPath();
  const backupDir = resolveBackupDir(dbPath);
  const docsDir = invoiceStorageRoot();

  // 1. SQLite read-only probe (NEVER creates tables or business rows)
  let dbReadable = false;
  let dbFileSizeBytes: number | null = null;
  let dbIntegrity: "ok" | "error" | "no_data" = "no_data";
  const migrations: Record<string, boolean> = Object.fromEntries(
    ALL_TRACKED_MIGRATIONS.map((id) => [id, false])
  );
  let invoicesWithFailedPdf: number | null = null;

  const queue = {
    available: false,
    waiting: 0,
    pending: 0,
    processing: 0,
    retryScheduled: 0,
    delivered: 0,
    failed: 0,
    configurationRequired: 0,
    stuck: 0,
    deliveryUnknown: 0,
    total: 0,
  };

  let bitrixMonitor = emptyIntegrationMonitor(envReport.integrations.bitrix24);
  let telegramMonitor = emptyIntegrationMonitor(envReport.integrations.telegram);

  if (fs.existsSync(dbPath)) {
    try {
      dbFileSizeBytes = fs.statSync(dbPath).size;
      const roDb = new Database(dbPath, { readonly: true, fileMustExist: true });
      try {
        roDb.pragma("busy_timeout = 3000");
        const ping = roDb.prepare("SELECT 1 AS ok").get() as { ok: number };
        dbReadable = ping?.ok === 1;
        dbIntegrity = dbReadable ? "ok" : "error";

        const hasMigrationsTable = Boolean(
          roDb
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'"
            )
            .get()
        );
        if (hasMigrationsTable) {
          const rows = roDb
            .prepare("SELECT id FROM schema_migrations")
            .all() as Array<{ id: string }>;
          const present = new Set(rows.map((r) => r.id));
          for (const id of ALL_TRACKED_MIGRATIONS) {
            migrations[id] = present.has(id);
          }
        }

        const hasInvoicesTable = Boolean(
          roDb
            .prepare(
              "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'invoices'"
            )
            .get()
        );
        if (hasInvoicesTable) {
          invoicesWithFailedPdf = (
            roDb
              .prepare(
                "SELECT COUNT(*) AS c FROM invoices WHERE status != 'draft' AND pdf_status = 'failed'"
              )
              .get() as { c: number }
          ).c;
        }

        const outboxTables = (
          roDb
            .prepare(
              "SELECT COUNT(*) AS c FROM sqlite_master WHERE type = 'table' AND name IN ('integration_outbox', 'integration_outbox_attempts')"
            )
            .get() as { c: number }
        ).c;

        if (outboxTables === 2) {
          queue.available = true;
          const grouped = roDb
            .prepare("SELECT status, COUNT(*) AS cnt FROM integration_outbox GROUP BY status")
            .all() as Array<{ status: string; cnt: number }>;
          const cmap = new Map(grouped.map((r) => [r.status, r.cnt]));
          const stuck = (
            roDb
              .prepare(
                "SELECT COUNT(*) AS cnt FROM integration_outbox WHERE status = 'processing' AND locked_until IS NOT NULL AND locked_until <= ?"
              )
              .get(nowIso) as { cnt: number }
          ).cnt;

          queue.pending = cmap.get("pending") ?? 0;
          queue.processing = cmap.get("processing") ?? 0;
          queue.retryScheduled = cmap.get("retry_scheduled") ?? 0;
          queue.delivered = cmap.get("delivered") ?? 0;
          queue.failed = cmap.get("failed") ?? 0;
          queue.configurationRequired = cmap.get("configuration_required") ?? 0;
          queue.deliveryUnknown = cmap.get("delivery_unknown") ?? 0;
          queue.stuck = stuck;
          queue.waiting =
            queue.pending + Math.max(0, queue.processing - stuck) + queue.retryScheduled;
          queue.total = grouped.reduce((s, r) => s + r.cnt, 0);

          bitrixMonitor = queryIntegrationMonitorReadOnly(
            roDb,
            "bitrix24",
            envReport.integrations.bitrix24,
            nowIso
          );
          telegramMonitor = queryIntegrationMonitorReadOnly(
            roDb,
            "telegram",
            envReport.integrations.telegram,
            nowIso
          );
        }
      } finally {
        roDb.close();
      }
    } catch (error) {
      dbReadable = false;
      dbIntegrity = "error";
      if (options?.evaluateAlerts !== false) {
        emitSystemAlert({
          category: "db_unavailable",
          dedupKey: "sqlite-read-error",
          severity: "critical",
          title: "База данных SQLite недоступна",
          message: `Ошибка подключения/чтения SQLite: ${error instanceof Error ? error.name : "unknown"}.`,
          nowMs,
        });
      }
    }
  } else {
    dbReadable = false;
    dbIntegrity = "error";
    if (options?.evaluateAlerts !== false) {
      emitSystemAlert({
        category: "db_unavailable",
        dedupKey: "sqlite-missing",
        severity: "critical",
        title: "Файл базы данных SQLite отсутствует",
        message: "Рабочий файл SQLite не обнаружен по сконфигурированному пути.",
        nowMs,
      });
    }
  }

  // Keep alert manager informed if Telegram itself is degraded so alerts never depend only on Telegram
  setAlertTelegramDegraded(
    telegramMonitor.status === "unhealthy" || telegramMonitor.status === "degraded"
  );

  const missingCoreMigrations = REQUIRED_MIGRATIONS.filter((id) => !migrations[id]);
  const sqliteStatus: ServiceHealthState = !dbReadable
    ? "unhealthy"
    : missingCoreMigrations.length > 0
      ? "degraded"
      : "healthy";

  // 2. File storage accessibility (read-only access check, never creates dummy files)
  const docsAccess = checkDirAccess(docsDir);
  const backupAccess = checkDirAccess(backupDir);
  const storageStatus: ServiceHealthState =
    docsAccess.exists && docsAccess.readable && docsAccess.writable
      ? "healthy"
      : !docsAccess.exists && docsAccess.writable
        ? "degraded"
        : "unhealthy";

  // 3. Outbox worker health
  const worker = getDefaultOutboxWorker();
  const workerRunning = worker.isRunning;
  const workerActive = worker.activeCount;
  const workerDisabled =
    process.env.OUTBOX_WORKER_DISABLED === "1" || process.env.NODE_ENV === "test";
  const workerStatus: ServiceHealthState = shuttingDown
    ? "degraded"
    : workerRunning
      ? "healthy"
      : workerDisabled
        ? "no_data"
        : "unhealthy";

  // 4. OpenAI passive monitoring (NEVER sends paid requests here!)
  const openaiConfig = envReport.integrations.openai;
  const openaiStatus: ServiceHealthState =
    openaiConfig === "not_configured"
      ? "not_configured"
      : openaiConfig === "misconfigured"
        ? "unhealthy"
        : telemetry.openai.totalCalls === 0
          ? "no_data"
          : telemetry.openai.consecutiveFailures >= 3
            ? "unhealthy"
            : telemetry.openai.consecutiveFailures > 0
              ? "degraded"
              : "healthy";

  // 5. PDF Engine monitoring
  const pdfStatus: ServiceHealthState =
    (invoicesWithFailedPdf ?? 0) > 0 || telemetry.pdf.integrityFailures > 0
      ? "unhealthy"
      : telemetry.pdf.totalCalls === 0
        ? "no_data"
        : telemetry.pdf.consecutiveFailures >= 2
          ? "unhealthy"
          : telemetry.pdf.consecutiveFailures > 0
            ? "degraded"
            : "healthy";

  // 6. Backup & Restore verification manifests (honest "no_data" when missing!)
  const lastBackup = readJsonManifest<BackupManifest>(
    path.join(backupDir, "backup-status.json")
  );
  const lastRestore = readJsonManifest<RestoreVerifyManifest>(
    path.join(backupDir, "restore-verify-status.json")
  );
  let backupFilesCount = 0;
  if (backupAccess.exists && backupAccess.readable) {
    try {
      backupFilesCount = fs
        .readdirSync(backupDir)
        .filter((f) => /^turan-.*\.db$/.test(f)).length;
    } catch {
      backupFilesCount = 0;
    }
  }

  let backupStatus: ServiceHealthState = "no_data";
  if (lastBackup) {
    const ageMs = nowMs - new Date(lastBackup.timestamp).getTime();
    const staleThresholdMs = 36 * 60 * 60 * 1000;
    if (!lastBackup.ok || (lastBackup.consistency && !lastBackup.consistency.consistent)) {
      backupStatus = "unhealthy";
    } else if (Number.isFinite(ageMs) && ageMs > staleThresholdMs) {
      backupStatus = "degraded";
    } else {
      backupStatus = "healthy";
    }
  }

  let restoreStatus: ServiceHealthState = "no_data";
  if (lastRestore) {
    restoreStatus =
      lastRestore.ok &&
      lastRestore.integrityCheck === "ok" &&
      lastRestore.foreignKeyViolations === 0 &&
      lastRestore.pdfMissing === 0 &&
      lastRestore.pdfHashMismatches === 0
        ? "healthy"
        : "unhealthy";
  }

  // 7. Evaluate proactive alerts when requested
  if (options?.evaluateAlerts !== false) {
    const undeliveredCount =
      queue.failed + queue.stuck + queue.deliveryUnknown;
    if (undeliveredCount > 0 || queue.waiting >= 20) {
      const telegramOnly =
        telegramMonitor.stuckTasks +
          telegramMonitor.deliveryUnknownTasks +
          (telegramMonitor.status === "unhealthy" ? 1 : 0) >
          0 && bitrixMonitor.status !== "unhealthy";
      emitSystemAlert({
        category: "outbox_backlog",
        dedupKey: "queue-undelivered",
        severity: queue.stuck > 0 || queue.failed >= 5 ? "critical" : "warning",
        title: "Накопление недоставленных заявок в очереди",
        message: `Ожидают: ${queue.waiting}, ошибки: ${queue.failed}, зависшие: ${queue.stuck}, статус не определён: ${queue.deliveryUnknown}.`,
        isTelegramRelated: telegramOnly,
        nowMs,
        meta: {
          waiting: queue.waiting,
          failed: queue.failed,
          stuck: queue.stuck,
          deliveryUnknown: queue.deliveryUnknown,
        },
      });
    }

    if (workerStatus === "unhealthy" && !shuttingDown) {
      emitSystemAlert({
        category: "worker_stopped",
        dedupKey: "outbox-worker-down",
        severity: "critical",
        title: "Фоновый Outbox Worker остановлен",
        message: "Фоновый обработчик очереди интеграций не запущен.",
        nowMs,
      });
    }

    if (lastBackup && !lastBackup.ok) {
      emitSystemAlert({
        category: "backup_failure",
        dedupKey: "last-backup-failed",
        severity: "critical",
        title: "Сбой резервного копирования",
        message: lastBackup.error || "Последняя операция резервного копирования завершилась с ошибкой.",
        nowMs,
      });
    }
  }

  const ready =
    !shuttingDown &&
    dbReadable &&
    missingCoreMigrations.length === 0 &&
    storageStatus !== "unhealthy" &&
    envReport.ok;

  const hasUnhealthy =
    !ready ||
    pdfStatus === "unhealthy" ||
    workerStatus === "unhealthy" ||
    backupStatus === "unhealthy";

  const hasDegraded =
    sqliteStatus === "degraded" ||
    storageStatus === "degraded" ||
    bitrixMonitor.status === "degraded" ||
    bitrixMonitor.status === "unhealthy" ||
    telegramMonitor.status === "degraded" ||
    telegramMonitor.status === "unhealthy" ||
    openaiStatus === "degraded" ||
    openaiStatus === "unhealthy" ||
    telemetry.api.errors5xx > 0;

  const overallStatus: SystemHealthSnapshot["overallStatus"] = hasUnhealthy
    ? "unhealthy"
    : hasDegraded
      ? "degraded"
      : "healthy";

  return {
    timestamp: nowIso,
    overallStatus,
    ready,
    shuttingDown,
    startedAt: telemetry.startedAt,
    sqlite: {
      status: sqliteStatus,
      readable: dbReadable,
      fileSizeBytes: dbFileSizeBytes,
      integrity: dbIntegrity,
      migrations,
      missingCoreMigrations,
    },
    storage: {
      status: storageStatus,
      invoiceDocsExists: docsAccess.exists,
      invoiceDocsReadable: docsAccess.readable,
      invoiceDocsWritable: docsAccess.writable,
      backupDirExists: backupAccess.exists,
    },
    outboxWorker: {
      status: workerStatus,
      running: workerRunning,
      shuttingDown,
      activeCount: workerActive,
      lastTickAt: telemetry.workerLastTickAt,
      lastRecovered: telemetry.workerLastRecovered,
    },
    queue,
    integrations: {
      bitrix24: bitrixMonitor,
      telegram: telegramMonitor,
      openai: {
        status: openaiStatus,
        configured: openaiConfig,
        model: telemetry.openai.lastModel ?? (openaiConfig === "configured" ? process.env.OPENAI_MODEL?.trim() || "gpt-4o-mini" : null),
        totalCalls: telemetry.openai.totalCalls,
        failedCalls: telemetry.openai.failureCount,
        lastSuccessAt: telemetry.openai.lastSuccessAt,
        lastErrorAt: telemetry.openai.lastErrorAt,
        lastErrorCode: telemetry.openai.lastErrorCode,
        lastLatencyMs: telemetry.openai.lastLatencyMs,
        avgLatencyMs: telemetry.openai.avgLatencyMs,
      },
    },
    pdfEngine: {
      status: pdfStatus,
      totalRenders: telemetry.pdf.totalCalls,
      failedRenders: telemetry.pdf.failureCount,
      integrityFailures: telemetry.pdf.integrityFailures,
      lastSuccessAt: telemetry.pdf.lastSuccessAt,
      lastErrorAt: telemetry.pdf.lastErrorAt,
      lastErrorCode: telemetry.pdf.lastErrorCode,
      lastLatencyMs: telemetry.pdf.lastLatencyMs,
      avgLatencyMs: telemetry.pdf.avgLatencyMs,
      invoicesWithFailedPdf,
    },
    api: telemetry.api,
    authFailuresLast10m: telemetry.authFailuresLast10m,
    backup: {
      status: backupStatus,
      lastBackup,
      backupFilesCount,
    },
    restoreVerification: {
      status: restoreStatus,
      lastCheck: lastRestore,
    },
    environment: envReport,
    alerts: listSystemAlerts(),
  };
}
