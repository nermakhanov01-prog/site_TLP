import fs from "node:fs";
import path from "node:path";
import { defaultBitrixAdapter } from "@/lib/bitrix";
import {
  createTraceId,
  runWithRequestContext,
} from "@/lib/observability/context";
import { logger } from "@/lib/observability/logger";
import { recordWorkerHeartbeat } from "@/lib/observability/metrics";
import {
  installGracefulShutdownHandlers,
  isProcessShuttingDown,
  registerShutdownHook,
} from "@/lib/observability/shutdown";
import { defaultTelegramAdapter } from "@/lib/telegram";
import {
  claimDueOutboxTasks,
  claimOutboxTaskById,
  completeOutboxAttempt,
  isOutboxSchemaReady,
  markOutboxTaskDeliveredManually,
  OutboxActionConflictError,
  recoverStaleOutboxTasks,
  releaseUnstartedClaim,
  resolveEntityDeliveryData,
} from "./outbox";
import { sanitizeIntegrationError } from "./sanitize";
import type {
  AdapterDeliveryResult,
  OutboxAdapters,
  OutboxTask,
  OutboxTriggerSource,
} from "./types";

function parsePositiveIntEnv(name: string, fallback: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 1) return fallback;
  return Math.min(max, Math.floor(n));
}

export type OutboxWorkerOptions = {
  adapters?: Partial<OutboxAdapters>;
  maxConcurrency?: number;
  maxAttempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  leaseMs?: number;
  attemptTimeoutMs?: number;
  pollIntervalMs?: number;
  nowFn?: () => number;
  randomFn?: () => number;
};

export function computeRetryDelayMs(params: {
  attemptNumber: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryAfterMs?: number;
  randomFn?: () => number;
}): number {
  const random = params.randomFn ?? Math.random;
  const clampedRand = Math.min(1, Math.max(0, random()));
  const exp =
    params.baseDelayMs * Math.pow(2, Math.max(0, params.attemptNumber - 1));
  const boundedExp = Math.min(params.maxDelayMs, exp);
  // Multiplicative ±20% jitter: [0.8 * exp, 1.2 * exp]
  const jitterFactor = 0.8 + 0.4 * clampedRand;
  const jitteredExp = Math.max(50, Math.round(boundedExp * jitterFactor));

  if (
    params.retryAfterMs !== undefined &&
    Number.isFinite(params.retryAfterMs) &&
    params.retryAfterMs > 0
  ) {
    // Respect server Retry-After floor + 0..10% positive desynchronization jitter
    const withSmallJitter = Math.round(
      params.retryAfterMs * (1 + 0.1 * clampedRand)
    );
    return Math.max(jitteredExp, params.retryAfterMs, withSmallJitter);
  }

  return jitteredExp;
}

function resolveCurrentDbPath(): string {
  const custom = process.env.DATABASE_PATH?.trim();
  return custom
    ? path.resolve(custom)
    : path.join(process.cwd(), "data", "turan.db");
}

export type ManualTaskAction =
  | "retry"
  | "reconcile"
  | "force_retry"
  | "mark_delivered";

export class OutboxWorker {
  private readonly adapters: OutboxAdapters;
  private readonly maxConcurrency: number;
  private readonly maxAttempts: number;
  private readonly baseDelayMs: number;
  private readonly maxDelayMs: number;
  private readonly leaseMs: number;
  private readonly attemptTimeoutMs: number;
  private readonly pollIntervalMs: number;
  private readonly nowFn: () => number;
  private readonly randomFn: () => number;

  private timer: ReturnType<typeof setInterval> | null = null;
  private immediateScheduled = false;
  private claimMutex = false;
  private shuttingDown = false;
  private started = false;
  private shutdownController = new AbortController();
  private readonly inFlight = new Map<string, Promise<OutboxTask>>();

  constructor(options?: OutboxWorkerOptions) {
    this.adapters = {
      bitrix24: options?.adapters?.bitrix24 ?? defaultBitrixAdapter,
      telegram: options?.adapters?.telegram ?? defaultTelegramAdapter,
    };
    this.maxConcurrency =
      options?.maxConcurrency ??
      parsePositiveIntEnv("OUTBOX_CONCURRENCY", 3, 16);
    this.maxAttempts =
      options?.maxAttempts ??
      parsePositiveIntEnv("OUTBOX_MAX_ATTEMPTS", 5, 20);
    this.baseDelayMs = options?.baseDelayMs ?? 2_000;
    this.maxDelayMs = options?.maxDelayMs ?? 15 * 60 * 1000;
    this.attemptTimeoutMs = options?.attemptTimeoutMs ?? 10_000;
    this.leaseMs =
      options?.leaseMs ?? Math.max(30_000, this.attemptTimeoutMs * 3);
    this.pollIntervalMs =
      options?.pollIntervalMs ??
      parsePositiveIntEnv("OUTBOX_POLL_INTERVAL_MS", 2_500, 60_000);
    this.nowFn = options?.nowFn ?? Date.now;
    this.randomFn = options?.randomFn ?? Math.random;
  }

  get activeCount(): number {
    return this.inFlight.size;
  }

  get isRunning(): boolean {
    return this.started && !this.shuttingDown;
  }

  /**
   * Starts the periodic background polling loop (idempotent).
   */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.shuttingDown = false;
    this.shutdownController = new AbortController();

    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
    if (typeof this.timer.unref === "function") {
      this.timer.unref();
    }

    this.nudge();
  }

  /**
   * Schedules an asynchronous background drain without tying execution to an HTTP response.
   */
  nudge(): void {
    if (this.shuttingDown || this.immediateScheduled) return;
    this.immediateScheduled = true;
    setImmediate(() => {
      this.immediateScheduled = false;
      if (!this.shuttingDown) {
        void this.tick();
      }
    });
  }

  /**
   * Executes one background poll cycle: recovers expired locks and claims up to
   * `maxConcurrency - inFlight.size` due tasks.
   */
  async tick(): Promise<{ recovered: number; dispatched: number }> {
    if (this.shuttingDown || isProcessShuttingDown() || this.claimMutex) {
      return { recovered: 0, dispatched: 0 };
    }

    const dbPath = resolveCurrentDbPath();
    if (!fs.existsSync(dbPath)) {
      return { recovered: 0, dispatched: 0 };
    }

    this.claimMutex = true;
    let recovered = 0;
    let claimed: OutboxTask[] = [];

    try {
      if (!isOutboxSchemaReady()) {
        return { recovered: 0, dispatched: 0 };
      }

      const nowMs = this.nowFn();
      recovered = recoverStaleOutboxTasks(nowMs);
      recordWorkerHeartbeat({ recovered, nowMs });

      const availableSlots = Math.max(0, this.maxConcurrency - this.inFlight.size);
      if (availableSlots > 0 && !this.shuttingDown && !isProcessShuttingDown()) {
        claimed = claimDueOutboxTasks({
          limit: availableSlots,
          leaseMs: this.leaseMs,
          nowMs,
        });
      }

      for (const task of claimed) {
        if (this.shuttingDown || isProcessShuttingDown()) {
          releaseUnstartedClaim(task.id, this.nowFn());
          continue;
        }
        this.launchClaimedTask(task, {
          mode: "send",
          triggerSource: "worker",
          wasDeliveryUnknown: false,
        });
      }
    } catch (error) {
      logger.error({
        module: "outbox",
        operation: "worker.tick",
        status: "error",
        errorCode: "outbox_tick_error",
        errorMessage: sanitizeIntegrationError(error),
      });
    } finally {
      this.claimMutex = false;
    }

    return { recovered, dispatched: claimed.length };
  }

  /**
   * Drains due tasks until no due tasks remain or `maxRounds` is reached.
   * Useful for deterministic tests and manual admin queue processing.
   */
  async drainDue(maxRounds = 20): Promise<{
    recovered: number;
    processed: number;
  }> {
    let totalRecovered = 0;
    let totalProcessed = 0;

    for (let round = 0; round < maxRounds; round += 1) {
      if (this.shuttingDown) break;
      const { recovered, dispatched } = await this.tick();
      totalRecovered += recovered;
      totalProcessed += dispatched;

      if (this.inFlight.size > 0) {
        await Promise.allSettled(Array.from(this.inFlight.values()));
      }

      if (dispatched === 0 && this.inFlight.size === 0) {
        break;
      }
    }

    return { recovered: totalRecovered, processed: totalProcessed };
  }

  /**
   * Performs an explicit operator-triggered action on a single task.
   * Enforces deduplication safety for `delivered`, active `processing`, and `delivery_unknown`.
   */
  async executeManualAction(params: {
    id: string;
    action: ManualTaskAction;
    externalId?: string | null;
  }): Promise<OutboxTask> {
    if (this.shuttingDown) {
      throw new OutboxActionConflictError(
        "Сервер завершает работу; ручные операции временно недоступны.",
        "OUTBOX_SHUTTING_DOWN",
        503
      );
    }

    const nowMs = this.nowFn();

    if (params.action === "mark_delivered") {
      return markOutboxTaskDeliveredManually({
        id: params.id,
        externalId: params.externalId,
        nowMs,
      });
    }

    if (params.action === "reconcile") {
      const claimed = claimOutboxTaskById({
        id: params.id,
        leaseMs: this.leaseMs,
        allowFromDeliveryUnknown: true,
        nowMs,
      });
      return this.launchClaimedTask(claimed, {
        mode: "reconcile_only",
        triggerSource: "reconcile",
        wasDeliveryUnknown: true,
      });
    }

    if (params.action === "force_retry") {
      const claimed = claimOutboxTaskById({
        id: params.id,
        leaseMs: this.leaseMs,
        allowFromDeliveryUnknown: true,
        nowMs,
      });
      return this.launchClaimedTask(claimed, {
        mode: "force_send",
        triggerSource: "manual_retry",
        wasDeliveryUnknown: true,
      });
    }

    // Standard `retry`:
    // For Bitrix24 tasks in `delivery_unknown`, safe `retry` reconciles first and ONLY sends
    // if Bitrix24 authoritatively confirms `not_found` (never creates blind duplicates!).
    const claimed = claimOutboxTaskById({
      id: params.id,
      leaseMs: this.leaseMs,
      allowFromDeliveryUnknown: true,
      nowMs,
    });
    const wasAmbiguous =
      claimed.lastErrorCode === "bitrix_timeout" ||
      claimed.lastErrorCode === "bitrix_network_ambiguous" ||
      claimed.lastErrorCode === "bitrix_malformed_200" ||
      claimed.lastErrorCode?.startsWith("bitrix_gateway_") ||
      claimed.lastErrorCode?.startsWith("bitrix_reconcile_") ||
      claimed.lastErrorCode === "stale_lock_recovered";

    return this.launchClaimedTask(claimed, {
      mode: "send",
      triggerSource: "manual_retry",
      wasDeliveryUnknown: wasAmbiguous,
    });
  }

  private launchClaimedTask(
    task: OutboxTask,
    opts: {
      mode: "send" | "reconcile_only" | "force_send";
      triggerSource: OutboxTriggerSource;
      wasDeliveryUnknown: boolean;
    }
  ): Promise<OutboxTask> {
    const startedMs = this.nowFn();
    const trace = {
      requestId: createTraceId("job"),
      correlationId: task.id,
    };
    const promise = runWithRequestContext(trace, () =>
      this.runTaskInternal(task, opts)
    )
      .then((updated) => {
        const level =
          updated.status === "delivered"
            ? "info"
            : updated.status === "failed" || updated.status === "delivery_unknown"
              ? "error"
              : "warn";
        logger[level]({
          module: "outbox",
          operation: `deliver.${task.destination}`,
          status: updated.status,
          duration: Math.max(0, this.nowFn() - startedMs),
          entityId: task.entityId,
          requestId: trace.requestId,
          correlationId: trace.correlationId,
          ...(updated.lastErrorCode ? { errorCode: updated.lastErrorCode } : {}),
          ...(updated.lastErrorMessage
            ? { errorMessage: updated.lastErrorMessage }
            : {}),
          meta: {
            outboxId: task.id,
            destination: task.destination,
            attemptNumber: updated.attemptCount,
          },
        });
        return updated;
      })
      .finally(() => {
        this.inFlight.delete(task.id);
        if (!this.shuttingDown && !isProcessShuttingDown() && this.started) {
          this.nudge();
        }
      });
    this.inFlight.set(task.id, promise);
    return promise;
  }

  private async runTaskInternal(
    task: OutboxTask,
    opts: {
      mode: "send" | "reconcile_only" | "force_send";
      triggerSource: OutboxTriggerSource;
      wasDeliveryUnknown: boolean;
    }
  ): Promise<OutboxTask> {
    const startedMs = this.nowFn();
    const startedAtIso = new Date(startedMs).toISOString();

    const entityData = resolveEntityDeliveryData(task);
    if (!entityData.found) {
      const finishedMs = this.nowFn();
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso: new Date(finishedMs).toISOString(),
        durationMs: Math.max(0, finishedMs - startedMs),
        nextStatus: "failed",
        attemptOutcome: "failed",
        incrementAttemptCount: false,
        nextAttemptAtIso: null,
        errorCode: "entity_not_found",
        errorMessage: `Исходная запись (${task.entityId}) не найдена в локальной БД.`,
        triggerSource: opts.triggerSource,
      });
    }

    // 1. Bitrix24 reconciliation-only or pre-send deduplication check
    if (task.destination === "bitrix24") {
      const mustCheckBeforeSend =
        opts.mode === "reconcile_only" ||
        (opts.mode === "send" &&
          (task.attemptCount > 0 ||
            task.lastErrorCode === "stale_lock_recovered" ||
            opts.wasDeliveryUnknown));

      if (mustCheckBeforeSend) {
        const reconcileRes = await this.adapters.bitrix24.reconcileLead(
          task.entityId,
          {
            signal: this.shutdownController.signal,
            timeoutMs: this.attemptTimeoutMs,
          }
        );

        const afterReconcileMs = this.nowFn();
        const afterReconcileIso = new Date(afterReconcileMs).toISOString();

        if (reconcileRes.kind === "found") {
          return completeOutboxAttempt({
            outboxId: task.id,
            startedAtIso,
            finishedAtIso: afterReconcileIso,
            durationMs: Math.max(0, afterReconcileMs - startedMs),
            nextStatus: "delivered",
            attemptOutcome: "reconciled_delivered",
            incrementAttemptCount: false,
            nextAttemptAtIso: null,
            httpStatus: reconcileRes.httpStatus ?? null,
            externalId: reconcileRes.externalId,
            triggerSource:
              opts.mode === "reconcile_only" ? "reconcile" : opts.triggerSource,
          });
        }

        if (reconcileRes.kind === "configuration_required") {
          return completeOutboxAttempt({
            outboxId: task.id,
            startedAtIso,
            finishedAtIso: afterReconcileIso,
            durationMs: Math.max(0, afterReconcileMs - startedMs),
            nextStatus: "configuration_required",
            attemptOutcome: "configuration_required",
            incrementAttemptCount: false,
            nextAttemptAtIso: null,
            httpStatus: reconcileRes.httpStatus ?? null,
            errorCode: reconcileRes.errorCode,
            errorMessage: reconcileRes.errorMessage,
            triggerSource:
              opts.mode === "reconcile_only" ? "reconcile" : opts.triggerSource,
          });
        }

        if (opts.mode === "reconcile_only") {
          if (reconcileRes.kind === "not_found") {
            return completeOutboxAttempt({
              outboxId: task.id,
              startedAtIso,
              finishedAtIso: afterReconcileIso,
              durationMs: Math.max(0, afterReconcileMs - startedMs),
              nextStatus: "pending",
              attemptOutcome: "reconciled_absent",
              incrementAttemptCount: false,
              nextAttemptAtIso: afterReconcileIso,
              httpStatus: reconcileRes.httpStatus ?? null,
              errorCode: null,
              errorMessage: null,
              triggerSource: "reconcile",
            });
          }

          return completeOutboxAttempt({
            outboxId: task.id,
            startedAtIso,
            finishedAtIso: afterReconcileIso,
            durationMs: Math.max(0, afterReconcileMs - startedMs),
            nextStatus: "delivery_unknown",
            attemptOutcome: "delivery_unknown",
            incrementAttemptCount: false,
            nextAttemptAtIso: null,
            httpStatus: reconcileRes.httpStatus ?? null,
            errorCode: reconcileRes.errorCode,
            errorMessage: reconcileRes.errorMessage,
            triggerSource: "reconcile",
          });
        }

        // In `send` mode: if previous state was ambiguous and Bitrix24 cannot verify absence,
        // NEVER blindly invoke `crm.lead.add` — enter `delivery_unknown`.
        if (
          reconcileRes.kind === "unavailable" &&
          (opts.wasDeliveryUnknown ||
            task.lastErrorCode === "stale_lock_recovered")
        ) {
          return completeOutboxAttempt({
            outboxId: task.id,
            startedAtIso,
            finishedAtIso: afterReconcileIso,
            durationMs: Math.max(0, afterReconcileMs - startedMs),
            nextStatus: "delivery_unknown",
            attemptOutcome: "delivery_unknown",
            incrementAttemptCount: false,
            nextAttemptAtIso: null,
            httpStatus: reconcileRes.httpStatus ?? null,
            errorCode: reconcileRes.errorCode,
            errorMessage: reconcileRes.errorMessage,
            triggerSource: opts.triggerSource,
          });
        }
      }
    } else if (opts.mode === "reconcile_only") {
      const finishedMs = this.nowFn();
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso: new Date(finishedMs).toISOString(),
        durationMs: Math.max(0, finishedMs - startedMs),
        nextStatus: "delivery_unknown",
        attemptOutcome: "delivery_unknown",
        incrementAttemptCount: false,
        nextAttemptAtIso: null,
        errorCode: "telegram_reconcile_unsupported",
        errorMessage:
          "Telegram Bot API не предоставляет поиск отправленных сообщений по внешнему ключу.",
        triggerSource: "reconcile",
      });
    }

    // 2. Dispatch actual adapter call
    let result: AdapterDeliveryResult;
    try {
      if (entityData.destination === "bitrix24") {
        result = await this.adapters.bitrix24.sendLead(entityData.payload, {
          signal: this.shutdownController.signal,
          timeoutMs: this.attemptTimeoutMs,
        });
      } else {
        result = await this.adapters.telegram.sendNotification(
          entityData.payload,
          {
            signal: this.shutdownController.signal,
            timeoutMs: this.attemptTimeoutMs,
          }
        );
      }
    } catch (unexpectedError) {
      result = {
        kind: task.destination === "bitrix24" ? "delivery_unknown" : "retryable",
        errorCode: "adapter_unhandled_exception",
        errorMessage: sanitizeIntegrationError(unexpectedError),
      };
    }

    // 3. Immediate post-failure reconciliation if Bitrix24 `sendLead` ended ambiguously
    if (
      task.destination === "bitrix24" &&
      result.kind === "delivery_unknown" &&
      !this.shutdownController.signal.aborted
    ) {
      const postReconcile = await this.adapters.bitrix24.reconcileLead(
        task.entityId,
        {
          signal: this.shutdownController.signal,
          timeoutMs: this.attemptTimeoutMs,
        }
      );

      if (postReconcile.kind === "found") {
        const finishedMs = this.nowFn();
        return completeOutboxAttempt({
          outboxId: task.id,
          startedAtIso,
          finishedAtIso: new Date(finishedMs).toISOString(),
          durationMs: Math.max(0, finishedMs - startedMs),
          nextStatus: "delivered",
          attemptOutcome: "reconciled_delivered",
          incrementAttemptCount: true,
          nextAttemptAtIso: null,
          httpStatus: postReconcile.httpStatus ?? result.httpStatus ?? null,
          externalId: postReconcile.externalId,
          triggerSource: opts.triggerSource,
        });
      }

      if (postReconcile.kind === "not_found") {
        // Bitrix24 confirmed the ambiguous request did NOT create a lead -> safe to schedule retry!
        result = {
          kind: "retryable",
          errorCode: result.errorCode,
          errorMessage: `${result.errorMessage} (Сверка подтвердила отсутствие дубля в Bitrix24 — запланирован повтор.)`,
          httpStatus: result.httpStatus,
        };
      }
    }

    const finishedMs = this.nowFn();
    const finishedAtIso = new Date(finishedMs).toISOString();
    const durationMs = Math.max(0, finishedMs - startedMs);

    if (result.kind === "delivered") {
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso,
        durationMs,
        nextStatus: "delivered",
        attemptOutcome: "delivered",
        incrementAttemptCount: true,
        nextAttemptAtIso: null,
        httpStatus: result.httpStatus ?? null,
        externalId: result.externalId,
        triggerSource: opts.triggerSource,
      });
    }

    if (result.kind === "configuration_required") {
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso,
        durationMs,
        nextStatus: "configuration_required",
        attemptOutcome: "configuration_required",
        incrementAttemptCount: false,
        nextAttemptAtIso: null,
        httpStatus: result.httpStatus ?? null,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        triggerSource: opts.triggerSource,
      });
    }

    if (result.kind === "delivery_unknown") {
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso,
        durationMs,
        nextStatus: "delivery_unknown",
        attemptOutcome: "delivery_unknown",
        incrementAttemptCount: true,
        nextAttemptAtIso: null,
        httpStatus: result.httpStatus ?? null,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        triggerSource: opts.triggerSource,
      });
    }

    if (result.kind === "failed") {
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso,
        durationMs,
        nextStatus: "failed",
        attemptOutcome: "failed",
        incrementAttemptCount: true,
        nextAttemptAtIso: null,
        httpStatus: result.httpStatus ?? null,
        errorCode: result.errorCode,
        errorMessage: result.errorMessage,
        triggerSource: opts.triggerSource,
      });
    }

    // `retryable`
    const nextAttemptNumber = task.attemptCount + 1;
    if (nextAttemptNumber >= this.maxAttempts) {
      return completeOutboxAttempt({
        outboxId: task.id,
        startedAtIso,
        finishedAtIso,
        durationMs,
        nextStatus: "failed",
        attemptOutcome: "failed",
        incrementAttemptCount: true,
        nextAttemptAtIso: null,
        httpStatus: result.httpStatus ?? null,
        errorCode: result.errorCode,
        errorMessage: `Исчерпан лимит автоматических попыток (${this.maxAttempts}). Последняя ошибка: ${result.errorMessage}`,
        triggerSource: opts.triggerSource,
      });
    }

    const delayMs = computeRetryDelayMs({
      attemptNumber: nextAttemptNumber,
      baseDelayMs: this.baseDelayMs,
      maxDelayMs: this.maxDelayMs,
      retryAfterMs: result.retryAfterMs,
      randomFn: this.randomFn,
    });
    const nextAttemptAtIso = new Date(finishedMs + delayMs).toISOString();

    return completeOutboxAttempt({
      outboxId: task.id,
      startedAtIso,
      finishedAtIso,
      durationMs,
      nextStatus: "retry_scheduled",
      attemptOutcome: "retry_scheduled",
      incrementAttemptCount: true,
      nextAttemptAtIso,
      httpStatus: result.httpStatus ?? null,
      errorCode: result.errorCode,
      errorMessage: result.errorMessage,
      triggerSource: opts.triggerSource,
    });
  }

  /**
   * Stops claiming new tasks, waits up to `timeoutMs` for in-flight deliveries to persist
   * their final status, and aborts any remaining slow HTTP requests cleanly.
   */
  async shutdown(options?: { timeoutMs?: number }): Promise<void> {
    this.shuttingDown = true;
    this.started = false;

    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }

    if (this.inFlight.size === 0) return;

    const timeoutMs = options?.timeoutMs ?? 8_000;
    let graceTimer: ReturnType<typeof setTimeout> | null = null;

    const graceTimeoutPromise = new Promise<"timed_out">((resolve) => {
      graceTimer = setTimeout(() => resolve("timed_out"), timeoutMs);
      if (typeof graceTimer.unref === "function") graceTimer.unref();
    });

    const settledOrTimedOut = await Promise.race([
      Promise.allSettled(Array.from(this.inFlight.values())).then(
        () => "settled" as const
      ),
      graceTimeoutPromise,
    ]);

    if (graceTimer) clearTimeout(graceTimer);

    if (settledOrTimedOut === "timed_out" && this.inFlight.size > 0) {
      this.shutdownController.abort(
        new DOMException("OutboxWorker shutting down", "AbortError")
      );
      await Promise.allSettled(Array.from(this.inFlight.values()));
    }
  }
}

type GlobalOutboxState = {
  __turanOutboxWorker?: OutboxWorker;
  __turanOutboxSignalsInstalled?: boolean;
};

const globalOutbox = globalThis as unknown as GlobalOutboxState;

export function getDefaultOutboxWorker(): OutboxWorker {
  if (!globalOutbox.__turanOutboxWorker) {
    globalOutbox.__turanOutboxWorker = new OutboxWorker();
  }
  return globalOutbox.__turanOutboxWorker;
}

export function installOutboxProcessSignals(
  worker: OutboxWorker = getDefaultOutboxWorker()
): void {
  registerShutdownHook("outbox-worker", (timeoutMs) =>
    worker.shutdown({ timeoutMs })
  );
  if (globalOutbox.__turanOutboxSignalsInstalled) return;
  globalOutbox.__turanOutboxSignalsInstalled = true;
  installGracefulShutdownHandlers();
}

/**
 * Starts the singleton server worker when running in Next.js Node.js runtime
 * (skipped automatically during `next build` and unit test runs).
 */
export function ensureServerOutboxWorkerStarted(): OutboxWorker | null {
  if (process.env.NODE_ENV === "test") return null;
  if (process.env.NEXT_PHASE === "phase-production-build") return null;
  if (process.env.OUTBOX_WORKER_DISABLED === "1") return null;

  const worker = getDefaultOutboxWorker();
  installOutboxProcessSignals(worker);
  worker.start();
  return worker;
}

/**
 * Non-blocking wake-up hint after committing an outbox transaction.
 * Even if the process crashes before `setImmediate` fires, the task is already safely
 * committed in `integration_outbox` and will be picked up by the periodic worker on restart.
 */
export function nudgeOutboxWorker(): void {
  if (process.env.NODE_ENV === "test") return;
  if (process.env.NEXT_PHASE === "phase-production-build") return;
  if (process.env.OUTBOX_WORKER_DISABLED === "1") return;

  const worker = ensureServerOutboxWorkerStarted();
  worker?.nudge();
}
