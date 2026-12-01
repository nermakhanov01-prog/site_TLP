"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  formatErrorWithRequestId,
  parseApiErrorResponse,
  parseNetworkError,
  type UiFetchStatus,
} from "@/lib/api/client";
import type {
  ChannelConfigStatus,
  OutboxAttempt,
  OutboxDestination,
  OutboxStatus,
  OutboxSummary,
  OutboxTask,
} from "@/lib/integrations/types";

type FilterValue =
  | "all"
  | "waiting"
  | "delivered"
  | "errors"
  | "stuck"
  | "delivery_unknown";

const STATUS_LABELS: Record<OutboxStatus, string> = {
  pending: "В очереди (ожидает отправки)",
  processing: "Выполняется",
  delivered: "Доставлено",
  retry_scheduled: "Запланирован повтор",
  failed: "Ошибка доставки",
  configuration_required: "Требуется настройка",
  delivery_unknown: "Статус не определён (нужна сверка)",
};

const STATUS_BADGE_CLASSES: Record<OutboxStatus, string> = {
  pending: "border-slate-300 bg-slate-50 text-slate-700",
  processing: "border-sky-300 bg-sky-50 text-sky-900",
  delivered: "border-emerald-300 bg-emerald-50 text-emerald-900",
  retry_scheduled: "border-amber-300 bg-amber-50 text-amber-900",
  failed: "border-red-300 bg-red-50 text-red-900",
  configuration_required: "border-orange-300 bg-orange-50 text-orange-900",
  delivery_unknown: "border-purple-300 bg-purple-50 text-purple-900",
};

const TRIGGER_LABELS: Record<string, string> = {
  worker: "Фоновый воркер",
  manual_retry: "Ручной повтор",
  reconcile: "Сверка с CRM",
  recovery: "Восстановление после сбоя",
  manual_confirm: "Ручное подтверждение",
};

const OUTCOME_LABELS: Record<string, string> = {
  delivered: "Доставлено",
  retry_scheduled: "Запланирован повтор",
  failed: "Ошибка",
  configuration_required: "Требуется настройка",
  delivery_unknown: "Неопределённый результат",
  reconciled_delivered: "Сверка: найдено во внешней CRM",
  reconciled_absent: "Сверка: дубль отсутствует",
  manual_delivered: "Подтверждено администратором",
};

function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString("ru-RU", {
      dateStyle: "short",
      timeStyle: "medium",
    });
  } catch {
    return iso;
  }
}

export function IntegrationsTab({
  onUnauthorized,
}: {
  onUnauthorized: () => void;
}) {
  const [summary, setSummary] = useState<OutboxSummary | null>(null);
  const [config, setConfig] = useState<ChannelConfigStatus | null>(null);
  const [tasks, setTasks] = useState<OutboxTask[]>([]);
  const [viewStatus, setViewStatus] = useState<UiFetchStatus>("loading");
  const [loadError, setLoadError] = useState("");
  const hasLoadedRef = useRef(false);
  const [filter, setFilter] = useState<FilterValue>("all");
  const [destinationFilter, setDestinationFilter] = useState<
    "all" | OutboxDestination
  >("all");
  const [loading, setLoading] = useState(false);
  const [busyTaskId, setBusyTaskId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{
    tone: "info" | "error";
    text: string;
  } | null>(null);

  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [attemptsByTask, setAttemptsByTask] = useState<
    Record<string, OutboxAttempt[]>
  >({});
  const [attemptsErrorByTask, setAttemptsErrorByTask] = useState<
    Record<string, string>
  >({});
  const [loadingAttemptsId, setLoadingAttemptsId] = useState<string | null>(
    null
  );
  const [manualConfirmId, setManualConfirmId] = useState<string | null>(null);
  const [manualExternalId, setManualExternalId] = useState("");
  const [forceRetryConfirmId, setForceRetryConfirmId] = useState<string | null>(
    null
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    if (!hasLoadedRef.current) {
      setViewStatus("loading");
    }
    try {
      const qs = new URLSearchParams();
      if (filter !== "all") qs.set("filter", filter);
      if (destinationFilter !== "all") qs.set("destination", destinationFilter);

      const res = await fetch(`/api/admin/integrations?${qs.toString()}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        setViewStatus("unauthorized");
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setLoadError(
          formatErrorWithRequestId({
            message: parsed.message,
            requestId: parsed.requestId,
          })
        );
        if (res.status === 403) {
          setViewStatus("forbidden");
        } else {
          setViewStatus(hasLoadedRef.current ? "stale" : "error");
        }
        return;
      }

      const data = await res.json();
      const nextTasks = Array.isArray(data.tasks) ? data.tasks : [];
      hasLoadedRef.current = true;
      setLoadError("");
      setSummary(data.summary);
      setConfig(data.config);
      setTasks(nextTasks);
      setViewStatus(nextTasks.length === 0 ? "empty" : "success");
    } catch (err) {
      const parsed = parseNetworkError(err, "ru");
      setLoadError(parsed.message);
      setViewStatus(hasLoadedRef.current ? "stale" : "error");
    } finally {
      setLoading(false);
    }
  }, [filter, destinationFilter, onUnauthorized]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") {
        void loadData();
      }
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [loadData]);

  async function toggleHistory(taskId: string) {
    if (expandedTaskId === taskId) {
      setExpandedTaskId(null);
      return;
    }
    setExpandedTaskId(taskId);
    setLoadingAttemptsId(taskId);
    setAttemptsErrorByTask((prev) => ({ ...prev, [taskId]: "" }));
    try {
      const res = await fetch(`/api/admin/integrations/${taskId}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setAttemptsErrorByTask((prev) => ({
          ...prev,
          [taskId]: formatErrorWithRequestId({
            message: parsed.message,
            requestId: parsed.requestId,
          }),
        }));
        return;
      }
      const data = await res.json();
      setAttemptsByTask((prev) => ({
        ...prev,
        [taskId]: Array.isArray(data.attempts) ? data.attempts : [],
      }));
    } catch (err) {
      setAttemptsErrorByTask((prev) => ({
        ...prev,
        [taskId]: parseNetworkError(err, "ru").message,
      }));
    } finally {
      setLoadingAttemptsId(null);
    }
  }

  async function runTaskAction(
    taskId: string,
    action: "retry" | "reconcile" | "force_retry" | "mark_delivered",
    externalId?: string
  ) {
    setBusyTaskId(taskId);
    setBanner(null);
    try {
      const res = await fetch(`/api/admin/integrations/${taskId}/retry`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          ...(externalId ? { externalId } : {}),
        }),
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setBanner({
          tone: "error",
          text: formatErrorWithRequestId({
            message: parsed.message,
            requestId: parsed.requestId,
          }),
        });
        await loadData();
        return;
      }
      const data = await res.json().catch(() => ({}));

      if (Array.isArray(data.attempts)) {
        setAttemptsByTask((prev) => ({ ...prev, [taskId]: data.attempts }));
      }
      setManualConfirmId(null);
      setManualExternalId("");
      setForceRetryConfirmId(null);

      const updatedStatus = data.task?.status as OutboxStatus | undefined;
      setBanner({
        tone: "info",
        text: updatedStatus
          ? `Задача обновлена: ${STATUS_LABELS[updatedStatus]}`
          : "Операция выполнена.",
      });
      await loadData();
    } catch (err) {
      setBanner({
        tone: "error",
        text: parseNetworkError(err, "ru").message,
      });
    } finally {
      setBusyTaskId(null);
    }
  }

  async function triggerProcessQueue() {
    setLoading(true);
    setBanner(null);
    try {
      const res = await fetch("/api/admin/integrations/process", {
        method: "POST",
      });
      if (res.status === 401) {
        onUnauthorized();
        return;
      }
      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, "ru");
        setBanner({
          tone: "error",
          text: formatErrorWithRequestId({
            message: parsed.message,
            requestId: parsed.requestId,
          }),
        });
        return;
      }
      const data = await res.json().catch(() => ({}));
      setBanner({
        tone: "info",
        text: `Очередь проверена: обработано задач — ${data.processed ?? 0}, восстановлено зависших — ${data.recovered ?? 0}.`,
      });
      await loadData();
    } catch (err) {
      setBanner({
        tone: "error",
        text: parseNetworkError(err, "ru").message,
      });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl text-navy">
            Интеграции и очередь доставки
          </h2>
          <p className="mt-1 text-sm text-muted">
            Транзакционный Outbox (Bitrix24 CRM и уведомления Telegram)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void triggerProcessQueue()}
            disabled={loading}
            className="bg-navy px-4 py-2 text-sm text-white transition hover:opacity-90 disabled:opacity-50"
          >
            Проверить и отправить готовые
          </button>
          <button
            type="button"
            onClick={() => void loadData()}
            disabled={loading}
            className="border border-line px-4 py-2 text-sm text-navy transition hover:border-navy disabled:opacity-50"
          >
            Обновить
          </button>
        </div>
      </div>

      {/* Конфигурация каналов (отсутствие webhook явно видно администратору) */}
      {config && (
        <div className="grid gap-3 md:grid-cols-2">
          <div
            className={`border p-4 text-sm ${
              config.bitrix24.configured
                ? "border-emerald-200 bg-emerald-50/50"
                : "border-orange-300 bg-orange-50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-navy">Bitrix24 CRM</span>
              <span
                className={`border px-2 py-0.5 text-[11px] uppercase tracking-wider ${
                  config.bitrix24.configured
                    ? "border-emerald-300 bg-white text-emerald-800"
                    : "border-orange-400 bg-white text-orange-900"
                }`}
              >
                {config.bitrix24.configured ? "Настроен" : "Не настроен"}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {config.bitrix24.statusMessage}
            </p>
          </div>

          <div
            className={`border p-4 text-sm ${
              config.telegram.configured
                ? "border-emerald-200 bg-emerald-50/50"
                : "border-orange-300 bg-orange-50"
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-medium text-navy">Telegram Bot API</span>
              <span
                className={`border px-2 py-0.5 text-[11px] uppercase tracking-wider ${
                  config.telegram.configured
                    ? "border-emerald-300 bg-white text-emerald-800"
                    : "border-orange-400 bg-white text-orange-900"
                }`}
              >
                {config.telegram.configured ? "Настроен" : "Не настроен"}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-muted">
              {config.telegram.statusMessage}
            </p>
          </div>
        </div>
      )}

      {viewStatus === "stale" && loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <span>
            Показаны ранее загруженные данные очереди (обновление не удалось):{" "}
            {loadError}
          </span>
          <button
            type="button"
            onClick={() => void loadData()}
            className="border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-navy hover:border-navy"
          >
            Повторить
          </button>
        </div>
      )}

      {(viewStatus === "error" || viewStatus === "forbidden") && loadError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-red-300 bg-red-50 px-4 py-4 text-sm text-red-900"
        >
          <span>{loadError}</span>
          {viewStatus === "error" && (
            <button
              type="button"
              onClick={() => void loadData()}
              className="border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-900 hover:bg-red-100"
            >
              Повторить
            </button>
          )}
        </div>
      )}

      {banner && (
        <div
          className={`border px-4 py-3 text-sm ${
            banner.tone === "error"
              ? "border-red-300 bg-red-50 text-red-900"
              : "border-gold/50 bg-paper text-navy"
          }`}
        >
          {banner.text}
        </div>
      )}

      {/* Метрики очереди */}
      {summary && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          <button
            type="button"
            onClick={() => setFilter("waiting")}
            className={`border p-4 text-left transition ${
              filter === "waiting"
                ? "border-navy bg-navy/5"
                : "border-line bg-white hover:border-gold"
            }`}
          >
            <p className="text-xs uppercase tracking-wider text-muted">
              Ожидают доставки
            </p>
            <p className="mt-2 font-display text-3xl text-navy">
              {summary.waiting}
            </p>
            <p className="mt-1 text-[11px] text-muted">
              в очереди: {summary.pending} · повтор: {summary.retryScheduled}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setFilter("delivered")}
            className={`border p-4 text-left transition ${
              filter === "delivered"
                ? "border-navy bg-navy/5"
                : "border-line bg-white hover:border-gold"
            }`}
          >
            <p className="text-xs uppercase tracking-wider text-muted">
              Успешные доставки
            </p>
            <p className="mt-2 font-display text-3xl text-emerald-800">
              {summary.delivered}
            </p>
            <p className="mt-1 text-[11px] text-muted">подтверждено внешним API</p>
          </button>

          <button
            type="button"
            onClick={() => setFilter("errors")}
            className={`border p-4 text-left transition ${
              filter === "errors"
                ? "border-navy bg-navy/5"
                : "border-line bg-white hover:border-gold"
            }`}
          >
            <p className="text-xs uppercase tracking-wider text-muted">
              Ошибки
            </p>
            <p className="mt-2 font-display text-3xl text-red-800">
              {summary.errors}
            </p>
            <p className="mt-1 text-[11px] text-muted">
              сбой: {summary.failed} · конфиг: {summary.configurationRequired}
            </p>
          </button>

          <button
            type="button"
            onClick={() => setFilter("stuck")}
            className={`border p-4 text-left transition ${
              filter === "stuck"
                ? "border-navy bg-navy/5"
                : "border-line bg-white hover:border-gold"
            }`}
          >
            <p className="text-xs uppercase tracking-wider text-muted">
              Зависшие задачи
            </p>
            <p className="mt-2 font-display text-3xl text-amber-800">
              {summary.stuck}
            </p>
            <p className="mt-1 text-[11px] text-muted">истёк лок обработки</p>
          </button>

          <button
            type="button"
            onClick={() => setFilter("delivery_unknown")}
            className={`border p-4 text-left transition ${
              filter === "delivery_unknown"
                ? "border-navy bg-navy/5"
                : "border-line bg-white hover:border-gold"
            }`}
          >
            <p className="text-xs uppercase tracking-wider text-muted">
              Неопределённые
            </p>
            <p className="mt-2 font-display text-3xl text-purple-900">
              {summary.deliveryUnknown}
            </p>
            <p className="mt-1 text-[11px] text-muted">требуется сверка</p>
          </button>
        </div>
      )}

      {/* Фильтры */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y border-line py-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["all", "Все задачи"],
              ["waiting", "Ожидающие"],
              ["errors", "Ошибки"],
              ["delivery_unknown", "Неопределённые"],
              ["stuck", "Зависшие"],
              ["delivered", "Доставленные"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={`px-3 py-1.5 text-xs transition ${
                filter === id
                  ? "bg-navy text-white"
                  : "border border-line bg-white text-navy hover:border-gold"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1.5">
          {(
            [
              ["all", "Все каналы"],
              ["bitrix24", "Bitrix24"],
              ["telegram", "Telegram"],
            ] as const
          ).map(([dest, label]) => (
            <button
              key={dest}
              type="button"
              onClick={() => setDestinationFilter(dest)}
              className={`px-3 py-1.5 text-xs transition ${
                destinationFilter === dest
                  ? "bg-gold text-navy font-medium"
                  : "border border-line bg-white text-muted hover:text-navy"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Список задач */}
      <div className="space-y-3">
        {tasks.map((task) => {
          const isBusy = busyTaskId === task.id;
          const isExpanded = expandedTaskId === task.id;
          const attempts = attemptsByTask[task.id] || [];
          const canStandardRetry =
            task.status === "failed" ||
            task.status === "configuration_required" ||
            task.status === "retry_scheduled" ||
            task.status === "pending" ||
            task.isStuck;

          return (
            <div
              key={task.id}
              className="border border-line bg-white p-5 transition"
            >
              <div className="flex flex-col gap-3 lg:flex-row lg:items-start lg:justify-between">
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="bg-navy/10 px-2 py-0.5 text-xs font-medium uppercase tracking-wider text-navy">
                      {task.destination === "bitrix24" ? "Bitrix24" : "Telegram"}
                    </span>
                    <span
                      className={`border px-2.5 py-0.5 text-xs font-medium ${STATUS_BADGE_CLASSES[task.status]}`}
                    >
                      {task.isStuck
                        ? "Зависла (лок истёк)"
                        : STATUS_LABELS[task.status]}
                    </span>
                    <span className="text-xs text-muted">
                      {task.entitySummary?.label ||
                        `${task.eventType} · ${task.entityId}`}
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted">
                    <span>
                      Создана:{" "}
                      <strong className="font-normal text-navy">
                        {formatDateTime(task.createdAt)}
                      </strong>
                    </span>
                    <span>
                      Попыток:{" "}
                      <strong className="font-normal text-navy">
                        {task.attemptCount}
                      </strong>
                    </span>
                    <span>
                      Следующая попытка:{" "}
                      <strong className="font-normal text-navy">
                        {formatDateTime(task.nextAttemptAt)}
                      </strong>
                    </span>
                    {task.deliveredAt && (
                      <span>
                        Доставлено:{" "}
                        <strong className="font-normal text-emerald-800">
                          {formatDateTime(task.deliveredAt)}
                        </strong>
                      </span>
                    )}
                    {task.externalId && (
                      <span>
                        Внешний ID:{" "}
                        <code className="bg-paper px-1.5 py-0.5 text-navy">
                          {task.externalId}
                        </code>
                      </span>
                    )}
                  </div>

                  {task.lastErrorMessage && (
                    <div className="mt-2 border-l-2 border-red-400 bg-red-50/60 px-3 py-2 text-xs text-red-900">
                      {task.lastErrorCode && (
                        <span className="mr-2 font-mono text-[11px] text-red-700">
                          [{task.lastErrorCode}]
                        </span>
                      )}
                      {task.lastErrorMessage}
                    </div>
                  )}
                </div>

                {/* Кнопки управления задачей */}
                <div className="flex flex-wrap items-center gap-2">
                  {canStandardRetry && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => void runTaskAction(task.id, "retry")}
                      className="bg-navy px-3 py-1.5 text-xs text-white transition hover:opacity-90 disabled:opacity-50"
                    >
                      {isBusy ? "Выполняется…" : "Повторить отправку"}
                    </button>
                  )}

                  {task.status === "delivery_unknown" && (
                    <>
                      {task.destination === "bitrix24" && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() =>
                            void runTaskAction(task.id, "reconcile")
                          }
                          className="bg-purple-900 px-3 py-1.5 text-xs text-white transition hover:opacity-90 disabled:opacity-50"
                        >
                          {isBusy ? "Сверка…" : "Сверить с Bitrix24"}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setManualConfirmId(
                            manualConfirmId === task.id ? null : task.id
                          );
                          setForceRetryConfirmId(null);
                        }}
                        className="border border-emerald-400 px-3 py-1.5 text-xs text-emerald-900 hover:bg-emerald-50 disabled:opacity-50"
                      >
                        Подтвердить доставку
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => {
                          setForceRetryConfirmId(
                            forceRetryConfirmId === task.id ? null : task.id
                          );
                          setManualConfirmId(null);
                        }}
                        className="border border-amber-400 px-3 py-1.5 text-xs text-amber-900 hover:bg-amber-50 disabled:opacity-50"
                      >
                        Отправить заново…
                      </button>
                    </>
                  )}

                  <button
                    type="button"
                    onClick={() => void toggleHistory(task.id)}
                    className="border border-line px-3 py-1.5 text-xs text-navy hover:border-navy"
                  >
                    {isExpanded ? "Скрыть историю" : "История попыток"}
                  </button>
                </div>
              </div>

              {/* Диалог ручного подтверждения после проверки оператором в Bitrix24 */}
              {manualConfirmId === task.id && (
                <div className="mt-3 flex flex-wrap items-center gap-2 border border-emerald-200 bg-emerald-50/50 p-3 text-xs">
                  <span className="text-navy">
                    Если вы проверили, что запись уже создана во внешней системе,
                    укажите внешний ID (необязательно):
                  </span>
                  <input
                    type="text"
                    value={manualExternalId}
                    onChange={(e) => setManualExternalId(e.target.value)}
                    placeholder="Например: 4821"
                    className="border border-line bg-white px-2.5 py-1 text-xs text-navy"
                  />
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runTaskAction(
                        task.id,
                        "mark_delivered",
                        manualExternalId
                      )
                    }
                    className="bg-emerald-800 px-3 py-1 text-xs text-white"
                  >
                    Отметить доставленной
                  </button>
                </div>
              )}

              {/* Защищённое подтверждение принудительного повтора для delivery_unknown */}
              {forceRetryConfirmId === task.id && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
                  <span>
                    Внимание: предыдущий запрос завершился неопределённо. Нажимайте
                    «Принудительно создать», только если вы убедились, что лида с{" "}
                    <code>ORIGIN_ID={task.entityId}</code> нет в CRM.
                  </span>
                  <button
                    type="button"
                    disabled={isBusy}
                    onClick={() =>
                      void runTaskAction(task.id, "force_retry")
                    }
                    className="bg-amber-800 px-3 py-1.5 text-xs text-white"
                  >
                    Принудительно создать
                  </button>
                </div>
              )}

              {/* История попыток */}
              {isExpanded && (
                <div className="mt-4 border-t border-line pt-4">
                  <h4 className="text-xs font-medium uppercase tracking-wider text-muted">
                    История попыток доставки
                  </h4>
                  {loadingAttemptsId === task.id ? (
                    <p className="mt-2 text-xs text-muted">Загрузка истории…</p>
                  ) : attemptsErrorByTask[task.id] ? (
                    <p role="alert" className="mt-2 text-xs text-red-800">
                      {attemptsErrorByTask[task.id]}
                    </p>
                  ) : attempts.length === 0 ? (
                    <p className="mt-2 text-xs text-muted">
                      Попытки доставки ещё не выполнялись.
                    </p>
                  ) : (
                    <div className="mt-2 overflow-x-auto">
                      <table className="w-full border-collapse text-left text-xs">
                        <thead>
                          <tr className="border-b border-line text-muted">
                            <th className="py-2 pr-3">#</th>
                            <th className="py-2 pr-3">Время</th>
                            <th className="py-2 pr-3">Источник</th>
                            <th className="py-2 pr-3">Результат</th>
                            <th className="py-2 pr-3">HTTP / Длит.</th>
                            <th className="py-2 pr-3">Внешний ID / Ошибка</th>
                          </tr>
                        </thead>
                        <tbody>
                          {attempts.map((att) => (
                            <tr
                              key={att.id}
                              className="border-b border-line/60 align-top"
                            >
                              <td className="py-2 pr-3 font-mono text-navy">
                                {att.attemptNumber}
                              </td>
                              <td className="py-2 pr-3 whitespace-nowrap text-muted">
                                {formatDateTime(att.finishedAt)}
                              </td>
                              <td className="py-2 pr-3 text-navy">
                                {TRIGGER_LABELS[att.triggerSource] ||
                                  att.triggerSource}
                              </td>
                              <td className="py-2 pr-3 text-navy">
                                {OUTCOME_LABELS[att.outcome] || att.outcome}
                              </td>
                              <td className="py-2 pr-3 whitespace-nowrap text-muted">
                                {att.httpStatus ? `HTTP ${att.httpStatus}` : "—"} ·{" "}
                                {att.durationMs} мс
                              </td>
                              <td className="py-2 pr-3">
                                {att.externalId && (
                                  <span className="mr-2 font-mono text-emerald-800">
                                    ID: {att.externalId}
                                  </span>
                                )}
                                {att.errorMessage && (
                                  <span className="text-red-800">
                                    {att.errorCode ? `[${att.errorCode}] ` : ""}
                                    {att.errorMessage}
                                  </span>
                                )}
                                {!att.externalId && !att.errorMessage && "—"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}

        {viewStatus === "loading" && (
          <p className="border border-line bg-white p-6 text-center text-sm text-muted">
            Загрузка очереди интеграций…
          </p>
        )}

        {viewStatus === "empty" && (
          <p className="border border-line bg-white p-6 text-center text-sm text-muted">
            Задач по выбранному фильтру нет.
          </p>
        )}
      </div>
    </div>
  );
}
