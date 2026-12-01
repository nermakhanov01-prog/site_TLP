"use client";

import { useCallback, useEffect, useState } from "react";
import {
  createClientCorrelationId,
  formatErrorWithRequestId,
  parseApiErrorResponse,
  parseNetworkError,
  type UiFetchStatus,
} from "@/lib/api/client";
import type { SystemHealthSnapshot } from "@/lib/observability/health";
import type { ServiceHealthState } from "@/lib/observability/metrics";

const STATE_LABELS: Record<ServiceHealthState, string> = {
  healthy: "Работает",
  degraded: "Деградация",
  unhealthy: "Сбой",
  not_configured: "Не настроен",
  no_data: "Нет данных",
};

const STATE_BADGE_CLASSES: Record<ServiceHealthState, string> = {
  healthy: "border-emerald-300 bg-emerald-50 text-emerald-900",
  degraded: "border-amber-300 bg-amber-50 text-amber-900",
  unhealthy: "border-red-300 bg-red-50 text-red-900",
  not_configured: "border-slate-300 bg-slate-100 text-slate-700",
  no_data: "border-slate-300 bg-slate-50 text-slate-600",
};

const CONFIG_LABELS: Record<
  "configured" | "not_configured" | "misconfigured",
  string
> = {
  configured: "Настроен",
  not_configured: "Не настроен",
  misconfigured: "Ошибка конфигурации",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "Нет данных";
  try {
    return new Date(iso).toLocaleString("ru-RU", {
      dateStyle: "short",
      timeStyle: "medium",
    });
  } catch {
    return iso;
  }
}

function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes)) {
    return "Нет данных";
  }
  if (bytes < 1024) return `${bytes} Б`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} КБ`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} МБ`;
}

function formatLatency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "Нет данных";
  return `${ms} мс`;
}

function StatusBadge({ state }: { state: ServiceHealthState }) {
  return (
    <span
      className={`inline-flex items-center border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${STATE_BADGE_CLASSES[state]}`}
    >
      {STATE_LABELS[state]}
    </span>
  );
}

export function SystemHealthTab({
  onUnauthorized,
}: {
  onUnauthorized: () => void;
}) {
  const [data, setData] = useState<SystemHealthSnapshot | null>(null);
  const [fetchStatus, setFetchStatus] = useState<UiFetchStatus>("loading");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    setErrorMessage(null);
    setFetchStatus((prev) => (prev === "success" ? "loading" : prev));
    try {
      const res = await fetch("/api/admin/system/health", {
        cache: "no-store",
        headers: {
          "X-Correlation-Id": createClientCorrelationId("health"),
        },
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setErrorMessage(formatErrorWithRequestId(parsed));
        setFetchStatus(data ? "stale" : "error");
        return;
      }
      const snapshot = (await res.json()) as SystemHealthSnapshot;
      setData(snapshot);
      setFetchStatus("success");
    } catch (error) {
      const parsed = parseNetworkError(error, "ru");
      setErrorMessage(parsed.message);
      setFetchStatus(data ? "stale" : "error");
    }
  }, [data, onUnauthorized]);

  useEffect(() => {
    void loadHealth();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const overallState: ServiceHealthState = !data
    ? "no_data"
    : data.overallStatus === "healthy"
      ? "healthy"
      : data.overallStatus === "degraded"
        ? "degraded"
        : "unhealthy";

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border border-slate-200 bg-white p-5">
        <div>
          <div className="flex items-center gap-3">
            <h2 className="font-serif text-xl text-navy-950">Состояние системы</h2>
            {data && <StatusBadge state={overallState} />}
          </div>
          <p className="mt-1 text-xs text-slate-500">
            Фактическая диагностика без синтетических AI-запросов и записи в БД.
            {data ? ` Обновлено: ${formatDateTime(data.timestamp)}` : ""}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void loadHealth()}
          disabled={fetchStatus === "loading"}
          className="border border-navy-900 bg-navy-900 px-4 py-2 text-xs font-semibold uppercase tracking-wider text-white transition hover:bg-navy-800 disabled:opacity-50"
        >
          {fetchStatus === "loading" ? "Обновление…" : "Обновить показатели"}
        </button>
      </div>

      {errorMessage && (
        <div
          role="alert"
          className="border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-900"
        >
          {errorMessage}
        </div>
      )}

      {!data && fetchStatus === "loading" && (
        <div className="border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
          Загрузка показателей системы…
        </div>
      )}

      {data && (
        <>
          {/* Alerts */}
          {data.alerts.length > 0 && (
            <div className="border border-red-200 bg-red-50/60 p-5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-red-900">
                Активные оповещения ({data.alerts.length})
              </h3>
              <div className="mt-3 space-y-2">
                {data.alerts.map((alert) => (
                  <div
                    key={alert.id}
                    className="flex flex-wrap items-start justify-between gap-2 border border-red-200 bg-white px-4 py-3 text-xs"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                            alert.severity === "critical"
                              ? "border-red-400 bg-red-100 text-red-900"
                              : "border-amber-400 bg-amber-100 text-amber-900"
                          }`}
                        >
                          {alert.severity === "critical" ? "Критично" : "Внимание"}
                        </span>
                        <span className="font-semibold text-navy-950">
                          {alert.title}
                        </span>
                      </div>
                      <p className="mt-1 text-slate-700">{alert.message}</p>
                      <p className="mt-1 text-[11px] text-slate-500">
                        Повторений: {alert.occurrences} (подавлено дедупликацией:{" "}
                        {alert.suppressedCount}) · Каналы: {alert.channels.join(", ")}
                      </p>
                    </div>
                    <div className="text-right text-[11px] text-slate-500">
                      <div>Последнее: {formatDateTime(alert.lastSeenAt)}</div>
                      <div>Первое: {formatDateTime(alert.firstSeenAt)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Core components grid */}
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {/* 1. SQLite */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">SQLite</h3>
                <StatusBadge state={data.sqlite.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Доступность</dt>
                  <dd className="font-medium text-navy-950">
                    {data.sqlite.readable ? "Чтение OK" : "Недоступна"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Размер файла БД</dt>
                  <dd className="font-medium text-navy-950">
                    {formatBytes(data.sqlite.fileSizeBytes)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Хранилище PDF</dt>
                  <dd className="font-medium text-navy-950">
                    {STATE_LABELS[data.storage.status]}
                  </dd>
                </div>
                <div className="pt-1">
                  <dt className="mb-1 text-[11px] text-slate-500">Миграции</dt>
                  <dd className="flex flex-wrap gap-1">
                    {Object.entries(data.sqlite.migrations).map(([id, applied]) => (
                      <span
                        key={id}
                        className={`border px-1.5 py-0.5 text-[10px] ${
                          applied
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                            : "border-amber-300 bg-amber-50 text-amber-800"
                        }`}
                      >
                        {id}: {applied ? "OK" : "нет"}
                      </span>
                    ))}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 2. Bitrix24 */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">Bitrix24</h3>
                <StatusBadge state={data.integrations.bitrix24.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Конфигурация</dt>
                  <dd className="font-medium text-navy-950">
                    {CONFIG_LABELS[data.integrations.bitrix24.configured]}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последний успех</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.integrations.bitrix24.lastSuccessAt)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последняя ошибка</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.bitrix24.lastErrorCode ?? "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Неудачных попыток</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.bitrix24.failedAttempts}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Время ответа (посл. / ср.)</dt>
                  <dd className="font-medium text-navy-950">
                    {formatLatency(data.integrations.bitrix24.lastLatencyMs)} /{" "}
                    {formatLatency(data.integrations.bitrix24.avgLatencyMs)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ожид. / завис. / неопред.</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.bitrix24.waitingTasks} /{" "}
                    {data.integrations.bitrix24.stuckTasks} /{" "}
                    {data.integrations.bitrix24.deliveryUnknownTasks}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 3. Telegram */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">Telegram</h3>
                <StatusBadge state={data.integrations.telegram.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Конфигурация</dt>
                  <dd className="font-medium text-navy-950">
                    {CONFIG_LABELS[data.integrations.telegram.configured]}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последний успех</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.integrations.telegram.lastSuccessAt)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последняя ошибка</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.telegram.lastErrorCode ?? "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Неудачных попыток</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.telegram.failedAttempts}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Время ответа (посл. / ср.)</dt>
                  <dd className="font-medium text-navy-950">
                    {formatLatency(data.integrations.telegram.lastLatencyMs)} /{" "}
                    {formatLatency(data.integrations.telegram.avgLatencyMs)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ожид. / завис. / неопред.</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.telegram.waitingTasks} /{" "}
                    {data.integrations.telegram.stuckTasks} /{" "}
                    {data.integrations.telegram.deliveryUnknownTasks}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 4. OpenAI */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">OpenAI</h3>
                <StatusBadge state={data.integrations.openai.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Конфигурация</dt>
                  <dd className="font-medium text-navy-950">
                    {CONFIG_LABELS[data.integrations.openai.configured]}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Модель</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.openai.model ?? "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Запросы / ошибки (пассивно)</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.openai.totalCalls} /{" "}
                    {data.integrations.openai.failedCalls}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последний успех</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.integrations.openai.lastSuccessAt)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последняя ошибка</dt>
                  <dd className="font-medium text-navy-950">
                    {data.integrations.openai.lastErrorCode ?? "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Время ответа (посл. / ср.)</dt>
                  <dd className="font-medium text-navy-950">
                    {formatLatency(data.integrations.openai.lastLatencyMs)} /{" "}
                    {formatLatency(data.integrations.openai.avgLatencyMs)}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 5. PDF Engine */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">PDF Engine</h3>
                <StatusBadge state={data.pdfEngine.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Генераций / ошибок</dt>
                  <dd className="font-medium text-navy-950">
                    {data.pdfEngine.totalRenders} / {data.pdfEngine.failedRenders}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ошибок целостности SHA-256</dt>
                  <dd className="font-medium text-navy-950">
                    {data.pdfEngine.integrityFailures}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Счетов со статусом PDF failed</dt>
                  <dd className="font-medium text-navy-950">
                    {data.pdfEngine.invoicesWithFailedPdf === null
                      ? "Нет данных"
                      : data.pdfEngine.invoicesWithFailedPdf}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последняя генерация</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.pdfEngine.lastSuccessAt)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Время генерации (ср.)</dt>
                  <dd className="font-medium text-navy-950">
                    {formatLatency(data.pdfEngine.avgLatencyMs)}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 6. Outbox Worker & Queue */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">
                  Outbox Worker и очередь
                </h3>
                <StatusBadge state={data.outboxWorker.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Воркер</dt>
                  <dd className="font-medium text-navy-950">
                    {data.outboxWorker.shuttingDown
                      ? "Завершает работу"
                      : data.outboxWorker.running
                        ? `Запущен (активных: ${data.outboxWorker.activeCount})`
                        : "Остановлен"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Последний тик</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.outboxWorker.lastTickAt)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ожидают / выполняются</dt>
                  <dd className="font-medium text-navy-950">
                    {data.queue.available
                      ? `${data.queue.waiting} / ${data.queue.processing}`
                      : "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ошибки / зависшие / неопред.</dt>
                  <dd className="font-medium text-navy-950">
                    {data.queue.available
                      ? `${data.queue.failed} / ${data.queue.stuck} / ${data.queue.deliveryUnknown}`
                      : "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Доставлено всего</dt>
                  <dd className="font-medium text-navy-950">
                    {data.queue.available ? data.queue.delivered : "Нет данных"}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 7. API Errors */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">Ошибки API</h3>
                <StatusBadge
                  state={
                    data.api.totalRequests === 0
                      ? "no_data"
                      : data.api.errors5xx >= 5
                        ? "unhealthy"
                        : data.api.errors5xx > 0
                          ? "degraded"
                          : "healthy"
                  }
                />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Запросов за {data.api.windowMinutes} мин.</dt>
                  <dd className="font-medium text-navy-950">
                    {data.api.totalRequests}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Ошибки 4xx / 5xx</dt>
                  <dd className="font-medium text-navy-950">
                    {data.api.errors4xx} / {data.api.errors5xx} (
                    {data.api.errorRate5xxPercent}%)
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Среднее время ответа</dt>
                  <dd className="font-medium text-navy-950">
                    {formatLatency(data.api.avgLatencyMs)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Неудач авторизации (10 мин.)</dt>
                  <dd className="font-medium text-navy-950">
                    {data.authFailuresLast10m}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 8. Last Backup */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">
                  Последняя резервная копия
                </h3>
                <StatusBadge state={data.backup.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Дата копии</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.backup.lastBackup?.timestamp)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Размер БД / всего копий</dt>
                  <dd className="font-medium text-navy-950">
                    {formatBytes(data.backup.lastBackup?.dbSizeBytes)} /{" "}
                    {data.backup.backupFilesCount}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>PDF-документов в копии</dt>
                  <dd className="font-medium text-navy-950">
                    {data.backup.lastBackup
                      ? `${data.backup.lastBackup.invoiceDocsTotal} (+${data.backup.lastBackup.invoiceDocsCopied})`
                      : "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Согласованность БД ↔ PDF</dt>
                  <dd className="font-medium text-navy-950">
                    {data.backup.lastBackup?.consistency
                      ? data.backup.lastBackup.consistency.consistent
                        ? `OK (${data.backup.lastBackup.consistency.verifiedFiles} файлов)`
                        : `Расхождения: нет=${data.backup.lastBackup.consistency.missingFiles}, хеш=${data.backup.lastBackup.consistency.hashMismatches}`
                      : "Нет данных"}
                  </dd>
                </div>
              </dl>
            </div>

            {/* 9. Restore verification */}
            <div className="border border-slate-200 bg-white p-5">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-navy-950">
                  Проверка восстановления
                </h3>
                <StatusBadge state={data.restoreVerification.status} />
              </div>
              <dl className="mt-3 space-y-1.5 text-xs text-slate-600">
                <div className="flex justify-between">
                  <dt>Последняя проверка</dt>
                  <dd className="font-medium text-navy-950">
                    {formatDateTime(data.restoreVerification.lastCheck?.timestamp)}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Integrity / FK</dt>
                  <dd className="font-medium text-navy-950">
                    {data.restoreVerification.lastCheck
                      ? `${data.restoreVerification.lastCheck.integrityCheck} / нарушений FK: ${data.restoreVerification.lastCheck.foreignKeyViolations}`
                      : "Нет данных"}
                  </dd>
                </div>
                <div className="flex justify-between">
                  <dt>Проверено PDF (SHA-256)</dt>
                  <dd className="font-medium text-navy-950">
                    {data.restoreVerification.lastCheck
                      ? `${data.restoreVerification.lastCheck.pdfVerified} OK (отсутств.: ${data.restoreVerification.lastCheck.pdfMissing}, хеш: ${data.restoreVerification.lastCheck.pdfHashMismatches})`
                      : "Нет данных"}
                  </dd>
                </div>
              </dl>
            </div>
          </div>

          {/* Recent API errors */}
          {data.api.recentErrors.length > 0 && (
            <div className="border border-slate-200 bg-white p-5">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
                Последние ошибки API (диагностика по requestId)
              </h3>
              <div className="mt-3 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 text-slate-500">
                      <th className="py-2 pr-3">Время</th>
                      <th className="py-2 pr-3">Маршрут</th>
                      <th className="py-2 pr-3">HTTP</th>
                      <th className="py-2 pr-3">Код</th>
                      <th className="py-2">Request ID</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.api.recentErrors.map((err, idx) => (
                      <tr key={`${err.requestId}-${idx}`} className="border-b border-slate-100">
                        <td className="py-2 pr-3 text-slate-600">
                          {formatDateTime(err.at)}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px] text-navy-950">
                          {err.route}
                        </td>
                        <td className="py-2 pr-3 font-semibold text-red-700">
                          {err.status}
                        </td>
                        <td className="py-2 pr-3 font-mono text-[11px]">
                          {err.errorCode}
                        </td>
                        <td className="py-2 font-mono text-[11px] text-slate-700">
                          {err.requestId}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Environment config check */}
          <div className="border border-slate-200 bg-white p-5">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-600">
              Конфигурация окружения ({data.environment.nodeEnv})
            </h3>
            <div className="mt-3 grid gap-2 sm:grid-cols-2">
              {data.environment.items.map((item) => (
                <div
                  key={item.name}
                  className="flex items-start justify-between gap-2 border border-slate-100 bg-slate-50/60 px-3 py-2 text-xs"
                >
                  <div>
                    <div className="font-mono text-[11px] font-semibold text-navy-950">
                      {item.name}
                    </div>
                    <div className="mt-0.5 text-[11px] text-slate-600">
                      {item.detail}
                    </div>
                  </div>
                  <span
                    className={`shrink-0 border px-1.5 py-0.5 text-[10px] font-semibold uppercase ${
                      item.status === "ok"
                        ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                        : item.status === "missing_optional"
                          ? "border-slate-300 bg-white text-slate-600"
                          : "border-red-300 bg-red-50 text-red-800"
                    }`}
                  >
                    {item.status === "ok"
                      ? "OK"
                      : item.status === "missing_optional"
                        ? "Опционально"
                        : "Проблема"}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
