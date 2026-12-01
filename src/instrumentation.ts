export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const [{ validateEnvironment }, { logger }, { installGracefulShutdownHandlers }, { ensureServerOutboxWorkerStarted }] =
      await Promise.all([
        import("@/lib/observability/env"),
        import("@/lib/observability/logger"),
        import("@/lib/observability/shutdown"),
        import("@/lib/integrations/worker"),
      ]);

    const envReport = validateEnvironment();
    logger[envReport.ok ? "info" : "error"]({
      module: "config",
      operation: "startup.validate_env",
      status: envReport.ok ? "ok" : "error",
      ...(envReport.requiredErrors.length > 0
        ? {
            errorCode: "env_required_missing",
            errorMessage: `Missing/invalid required env: ${envReport.requiredErrors.join(", ")}`,
          }
        : {}),
      meta: {
        nodeEnv: envReport.nodeEnv,
        warningsCount: envReport.warnings.length,
        bitrix24: envReport.integrations.bitrix24,
        telegram: envReport.integrations.telegram,
        openai: envReport.integrations.openai,
        alertWebhook: envReport.integrations.alertWebhook,
      },
    });

    installGracefulShutdownHandlers();
    ensureServerOutboxWorkerStarted();
  }
}
