import { closeDb } from "@/lib/db";
import { logger } from "./logger";

type ShutdownHook = {
  name: string;
  run: (timeoutMs: number) => Promise<void> | void;
};

type ShutdownManagerState = {
  shuttingDown: boolean;
  shutdownStartedAt: string | null;
  shutdownPromise: Promise<void> | null;
  signalsInstalled: boolean;
  hooks: Map<string, ShutdownHook>;
  inFlightOps: Set<Promise<unknown>>;
};

const globalShutdown = globalThis as unknown as {
  __turanShutdownState?: ShutdownManagerState;
};

function getState(): ShutdownManagerState {
  if (!globalShutdown.__turanShutdownState) {
    globalShutdown.__turanShutdownState = {
      shuttingDown: false,
      shutdownStartedAt: null,
      shutdownPromise: null,
      signalsInstalled: false,
      hooks: new Map(),
      inFlightOps: new Set(),
    };
  }
  return globalShutdown.__turanShutdownState;
}

export function isProcessShuttingDown(): boolean {
  return getState().shuttingDown;
}

export function registerShutdownHook(
  name: string,
  run: (timeoutMs: number) => Promise<void> | void
): void {
  getState().hooks.set(name, { name, run });
}

/**
 * Tracks an active long-running server operation (e.g. PDF generation) so graceful shutdown
 * waits for it to finish cleanly before closing SQLite connections.
 */
export function trackActiveOperation<T>(promise: Promise<T>): Promise<T> {
  const state = getState();
  state.inFlightOps.add(promise);
  return promise.finally(() => {
    state.inFlightOps.delete(promise);
  });
}

export function getActiveTrackedOperationsCount(): number {
  return getState().inFlightOps.size;
}

/**
 * Executes graceful shutdown idempotently:
 * 1. Flips `shuttingDown = true` (health checks immediately return 503).
 * 2. Invokes registered shutdown hooks (e.g. OutboxWorker.shutdown — stops claiming new tasks,
 *    drains in-flight deliveries safely).
 * 3. Awaits tracked active operations up to remaining timeout budget.
 * 4. Closes SQLite handles cleanly.
 */
export async function executeGracefulShutdown(options?: {
  signal?: string;
  timeoutMs?: number;
  closeDatabase?: boolean;
}): Promise<void> {
  const state = getState();
  if (state.shutdownPromise) {
    return state.shutdownPromise;
  }

  const startedMs = Date.now();
  const timeoutMs =
    options?.timeoutMs ??
    (Number(process.env.SHUTDOWN_TIMEOUT_MS) > 0
      ? Number(process.env.SHUTDOWN_TIMEOUT_MS)
      : 8_000);
  const signal = options?.signal ?? "MANUAL";

  state.shuttingDown = true;
  state.shutdownStartedAt = new Date(startedMs).toISOString();

  logger.info({
    module: "shutdown",
    operation: "graceful_shutdown.start",
    status: "shutting_down",
    meta: {
      signal,
      timeoutMs,
      hooksCount: state.hooks.size,
      activeOps: state.inFlightOps.size,
    },
  });

  state.shutdownPromise = (async () => {
    // 1. Run registered hooks (e.g. OutboxWorker)
    for (const hook of state.hooks.values()) {
      const remaining = Math.max(500, timeoutMs - (Date.now() - startedMs));
      try {
        await hook.run(remaining);
      } catch (error) {
        logger.error({
          module: "shutdown",
          operation: `graceful_shutdown.hook.${hook.name}`,
          status: "error",
          errorCode: "shutdown_hook_failed",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    // 2. Drain any tracked in-flight operations within remaining budget
    if (state.inFlightOps.size > 0) {
      const remaining = Math.max(200, timeoutMs - (Date.now() - startedMs));
      let timer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        Promise.allSettled(Array.from(state.inFlightOps)),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, remaining);
          if (typeof timer.unref === "function") timer.unref();
        }),
      ]);
      if (timer) clearTimeout(timer);
    }

    // 3. Close SQLite handles cleanly (WAL checkpoint & file descriptor release)
    if (options?.closeDatabase !== false) {
      try {
        closeDb();
      } catch (error) {
        logger.error({
          module: "shutdown",
          operation: "graceful_shutdown.close_db",
          status: "error",
          errorCode: "db_close_failed",
          errorMessage: error instanceof Error ? error.message : String(error),
        });
      }
    }

    logger.info({
      module: "shutdown",
      operation: "graceful_shutdown.complete",
      status: "ok",
      duration: Date.now() - startedMs,
      meta: { signal, remainingOps: state.inFlightOps.size },
    });
  })();

  return state.shutdownPromise;
}

export function installGracefulShutdownHandlers(): void {
  const state = getState();
  if (state.signalsInstalled) return;
  state.signalsInstalled = true;

  const onSignal = (sig: NodeJS.Signals) => {
    void executeGracefulShutdown({ signal: sig }).finally(() => {
      process.exit(sig === "SIGINT" ? 130 : 0);
    });
  };

  process.once("SIGTERM", () => onSignal("SIGTERM"));
  process.once("SIGINT", () => onSignal("SIGINT"));
}

/** Test-only reset to restore non-shutting-down state between test cases. */
export function resetShutdownStateForTests(): void {
  const state = getState();
  state.shuttingDown = false;
  state.shutdownStartedAt = null;
  state.shutdownPromise = null;
  state.inFlightOps.clear();
}
