"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { UiFetchStatus } from "@/lib/api/client";
import { formatMinor } from "@/lib/invoices/money";
import type { InvoiceListRow } from "@/lib/invoices/types";
import type { Product } from "@/lib/product-utils";
import {
  formatCalendarDate,
  InvoiceApiError,
  invoiceApi,
  STATUS_BADGE_CLASS,
  STATUS_LABELS,
} from "./api";
import { InvoiceDetails } from "./InvoiceDetails";
import { InvoiceEditor, type InvoicePrefill } from "./InvoiceEditor";
import { ModuleNotReady } from "./ModuleNotReady";

export type InvoicesIntent =
  | { kind: "new"; prefill?: InvoicePrefill }
  | { kind: "edit"; id: string }
  | { kind: "view"; id: string }
  | { kind: "order"; orderId: string };

type Props = {
  catalog: Product[];
  intent: InvoicesIntent | null;
  onIntentHandled: () => void;
  onUnauthorized: () => void;
};

type BlockedPdfFallback = {
  url: string;
  filename: string;
};

const PAGE_SIZE = 30;

const FILTERS: Array<[string, string]> = [
  ["", "Все"],
  ["draft", "Черновики"],
  ["issued", "Выставлены"],
  ["partially_paid", "Частично оплачены"],
  ["paid", "Оплачены"],
  ["overdue", "Просрочены"],
  ["cancelled", "Аннулированы"],
];

export function InvoicesTab({ catalog, intent, onIntentHandled, onUnauthorized }: Props) {
  const [rows, setRows] = useState<InvoiceListRow[]>([]);
  const [total, setTotal] = useState(0);
  const [viewStatus, setViewStatus] = useState<UiFetchStatus>("loading");
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [error, setError] = useState("");
  const [notMigrated, setNotMigrated] = useState(false);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  const [status, setStatus] = useState("");
  const [orderFilter, setOrderFilter] = useState<string | null>(null);
  const [editor, setEditor] = useState<{ id: string | null; prefill?: InvoicePrefill } | null>(null);
  const [detailsId, setDetailsId] = useState<string | null>(null);
  const [banner, setBanner] = useState("");
  const [blockedPdf, setBlockedPdf] = useState<BlockedPdfFallback | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const requestSeq = useRef(0);
  const hasLoadedRef = useRef(false);

  const revokeBlockedPdf = useCallback(() => {
    setBlockedPdf((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  useEffect(() => {
    return () => {
      setBlockedPdf((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
    };
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [query]);

  const load = useCallback(
    async (append = false, offset = 0) => {
      const seq = ++requestSeq.current;
      if (!hasLoadedRef.current) {
        setViewStatus("loading");
      }
      try {
        const result = await invoiceApi.list({
          q: debouncedQuery || undefined,
          status: status || undefined,
          orderId: orderFilter ?? undefined,
          offset,
          limit: PAGE_SIZE,
        });
        if (seq !== requestSeq.current) return;
        hasLoadedRef.current = true;
        setHasLoadedOnce(true);
        setNotMigrated(false);
        setError("");
        setTotal(result.total);
        setRows((prev) => {
          const next = append ? [...prev, ...result.rows] : result.rows;
          setViewStatus(next.length === 0 ? "empty" : "success");
          return next;
        });
      } catch (err) {
        if (seq !== requestSeq.current) return;
        if (err instanceof InvoiceApiError) {
          if (err.status === 401) {
            setViewStatus("unauthorized");
            onUnauthorized();
            return;
          }
          if (err.status === 503 && err.code === "module_not_migrated") {
            setNotMigrated(true);
            return;
          }
          setError(err.message);
          if (err.status === 403) {
            setViewStatus("forbidden");
          } else {
            setViewStatus(hasLoadedRef.current ? "stale" : "error");
          }
          return;
        }
        setError("Не удалось загрузить счета. Проверьте подключение и повторите.");
        setViewStatus(hasLoadedRef.current ? "stale" : "error");
      }
    },
    [debouncedQuery, status, orderFilter, onUnauthorized]
  );

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!intent) return;
    if (intent.kind === "new") setEditor({ id: null, prefill: intent.prefill });
    if (intent.kind === "edit") setEditor({ id: intent.id });
    if (intent.kind === "view") setDetailsId(intent.id);
    if (intent.kind === "order") {
      setOrderFilter(intent.orderId);
      setStatus("");
      setQuery("");
    }
    onIntentHandled();
  }, [intent, onIntentHandled]);

  async function removeDraft(row: InvoiceListRow) {
    if (!window.confirm("Удалить черновик? Это действие необратимо.")) return;
    setBusyId(row.id);
    try {
      await invoiceApi.remove(row.id);
      await load();
    } catch (err) {
      if (err instanceof InvoiceApiError && err.status === 401) return onUnauthorized();
      setBanner(err instanceof Error ? err.message : "Не удалось удалить черновик");
    } finally {
      setBusyId(null);
    }
  }

  async function duplicate(row: InvoiceListRow) {
    setBusyId(row.id);
    try {
      const { invoice } = await invoiceApi.duplicate(row.id);
      await load();
      setEditor({ id: invoice.id });
    } catch (err) {
      if (err instanceof InvoiceApiError && err.status === 401) return onUnauthorized();
      setBanner(err instanceof Error ? err.message : "Не удалось дублировать счёт");
    } finally {
      setBusyId(null);
    }
  }

  async function openPdf(row: InvoiceListRow) {
    setBusyId(row.id);
    revokeBlockedPdf();
    try {
      const { blob, filename } = await invoiceApi.pdfBlob(row.id);
      const url = URL.createObjectURL(blob);
      const popup = window.open(url, "_blank", "noopener,noreferrer");
      if (!popup) {
        setBlockedPdf({ url, filename });
        setBanner(
          "Браузер заблокировал всплывающее окно PDF. Откройте файл напрямую или скачайте его ниже."
        );
      } else {
        window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    } catch (err) {
      if (err instanceof InvoiceApiError && err.status === 401) return onUnauthorized();
      setBanner(err instanceof Error ? err.message : "Не удалось открыть PDF");
    } finally {
      setBusyId(null);
    }
  }

  if (notMigrated) return <ModuleNotReady />;

  const isLoading = viewStatus === "loading";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="font-display text-2xl text-navy">Счета на оплату</h2>
          <p className="mt-1 text-sm text-muted">
            Нумерация ПРЕФИКС-ГГГГ-0001. Номер присваивается при выставлении; выставленный счёт не
            редактируется.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => void load()}
            className="border border-line px-4 py-2 text-sm hover:border-gold"
          >
            Обновить
          </button>
          <button
            type="button"
            onClick={() => setEditor({ id: null })}
            className="bg-navy px-4 py-2 text-sm text-white hover:bg-navy-soft"
          >
            + Новый счёт
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Поиск: номер или покупатель"
          aria-label="Поиск счетов"
          className="w-full max-w-xs border border-line bg-paper px-3 py-2 text-sm text-navy outline-none focus:border-gold"
        />
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map(([value, label]) => (
            <button
              key={value || "all"}
              type="button"
              onClick={() => setStatus(value)}
              className={`px-3 py-1.5 text-xs transition ${
                status === value ? "bg-navy text-white" : "border border-line text-navy hover:border-gold"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        {orderFilter && (
          <button
            type="button"
            onClick={() => setOrderFilter(null)}
            className="border border-gold px-3 py-1.5 text-xs text-gold-dim"
          >
            Заказ {orderFilter.slice(0, 8)}… ✕
          </button>
        )}
      </div>

      {banner && (
        <div role="alert" className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>{banner}</span>
            <button
              type="button"
              className="text-xs underline"
              onClick={() => {
                setBanner("");
                revokeBlockedPdf();
              }}
            >
              закрыть
            </button>
          </div>
          {blockedPdf && (
            <div className="mt-2 flex flex-wrap gap-2">
              <a
                href={blockedPdf.url}
                target="_blank"
                rel="noopener noreferrer"
                className="border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-navy hover:border-navy"
              >
                Открыть PDF в новой вкладке
              </a>
              <a
                href={blockedPdf.url}
                download={blockedPdf.filename}
                className="bg-navy px-3 py-1 text-xs text-white"
              >
                Скачать PDF
              </a>
            </div>
          )}
        </div>
      )}

      {viewStatus === "stale" && error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
        >
          <span>Показаны ранее загруженные счета (данные могут быть неактуальны): {error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-navy hover:border-navy"
          >
            Повторить
          </button>
        </div>
      )}

      {(viewStatus === "error" || viewStatus === "forbidden") && error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-800"
        >
          <span>{error}</span>
          {viewStatus === "error" && (
            <button
              type="button"
              onClick={() => void load()}
              className="border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-900 hover:bg-red-100"
            >
              Повторить
            </button>
          )}
        </div>
      )}

      {isLoading && !hasLoadedOnce ? (
        <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
          Загрузка счетов…
        </p>
      ) : viewStatus === "empty" ? (
        <p className="border border-line bg-white px-5 py-10 text-center text-sm text-muted">
          {debouncedQuery || status || orderFilter
            ? "По выбранным условиям счетов нет"
            : "Счетов пока нет. Создайте первый кнопкой «Новый счёт» или из карточки заказа."}
        </p>
      ) : rows.length > 0 ? (
        <div className="overflow-x-auto border border-line bg-white">
          <table className="w-full min-w-[56rem] text-left text-sm">
            <thead className="bg-ivory text-xs uppercase tracking-wide text-muted">
              <tr>
                <th className="px-3 py-2.5">Номер</th>
                <th className="px-3 py-2.5">Покупатель</th>
                <th className="px-3 py-2.5">Выставлен</th>
                <th className="px-3 py-2.5">Оплатить до</th>
                <th className="px-3 py-2.5 text-right">Сумма</th>
                <th className="px-3 py-2.5 text-right">Остаток</th>
                <th className="px-3 py-2.5">Статус</th>
                <th className="px-3 py-2.5 text-right">Действия</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const isDraft = row.status === "draft";
                return (
                  <tr key={row.id} className="border-t border-line align-middle hover:bg-ivory/50">
                    <td className="whitespace-nowrap px-3 py-2.5 font-medium text-navy">
                      <button
                        type="button"
                        onClick={() => (isDraft ? setEditor({ id: row.id }) : setDetailsId(row.id))}
                        className="text-left hover:text-gold-dim"
                      >
                        {row.number ?? <span className="text-muted">Черновик</span>}
                      </button>
                    </td>
                    <td className="max-w-[14rem] truncate px-3 py-2.5 text-navy">{row.customerName || "—"}</td>
                    <td className="px-3 py-2.5 text-muted">{formatCalendarDate(row.issueDate)}</td>
                    <td className="px-3 py-2.5 text-muted">{formatCalendarDate(row.dueDate)}</td>
                    <td className="px-3 py-2.5 text-right text-navy">{formatMinor(row.totalMinor, row.currency)}</td>
                    <td className="px-3 py-2.5 text-right text-muted">
                      {isDraft ? "—" : formatMinor(row.remainingMinor, row.currency)}
                    </td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-block border px-2 py-0.5 text-[11px] uppercase tracking-wide ${STATUS_BADGE_CLASS[row.displayStatus]}`}
                      >
                        {STATUS_LABELS[row.displayStatus]}
                      </span>
                      {!isDraft && row.pdfStatus !== "ready" && (
                        <span className="ml-1 text-[11px] text-amber-800" title="PDF не сохранён — откройте счёт и повторите формирование">
                          ⚠ PDF
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        {isDraft ? (
                          <>
                            <ActionButton disabled={busyId === row.id} onClick={() => setEditor({ id: row.id })}>
                              Править
                            </ActionButton>
                            <ActionButton disabled={busyId === row.id} onClick={() => void removeDraft(row)} danger>
                              Удалить
                            </ActionButton>
                          </>
                        ) : (
                          <>
                            <ActionButton disabled={busyId === row.id} onClick={() => setDetailsId(row.id)}>
                              Открыть
                            </ActionButton>
                            <ActionButton disabled={busyId === row.id} onClick={() => void openPdf(row)}>
                              PDF
                            </ActionButton>
                            <ActionButton disabled={busyId === row.id} onClick={() => void duplicate(row)}>
                              Копия
                            </ActionButton>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      <div className="flex items-center justify-between text-xs text-muted">
        <span>
          {isLoading ? "Загрузка…" : `Показано ${rows.length} из ${total}`}
        </span>
        {rows.length < total && !isLoading && (
          <button
            type="button"
            onClick={() => void load(true, rows.length)}
            className="border border-line px-3 py-1.5 text-sm text-navy hover:border-gold"
          >
            Показать ещё
          </button>
        )}
      </div>

      {editor && (
        <InvoiceEditor
          invoiceId={editor.id}
          prefill={editor.prefill}
          catalog={catalog}
          onClose={() => setEditor(null)}
          onChanged={() => void load()}
          onUnauthorized={onUnauthorized}
          onIssued={(invoice, pdfOk) => {
            setEditor(null);
            setDetailsId(invoice.id);
            if (!pdfOk) {
              setBanner(
                `Счёт ${invoice.number} выставлен, но PDF не удалось сохранить. Откройте счёт и повторите формирование.`
              );
            }
            void load();
          }}
        />
      )}

      {detailsId && (
        <InvoiceDetails
          invoiceId={detailsId}
          onClose={() => setDetailsId(null)}
          onChanged={() => void load()}
          onEditDraft={(id) => {
            setDetailsId(null);
            setEditor({ id });
          }}
          onUnauthorized={onUnauthorized}
        />
      )}
    </div>
  );
}

function ActionButton({
  children,
  onClick,
  disabled,
  danger,
}: {
  children: React.ReactNode;
  onClick: () => void;
  disabled?: boolean;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`border px-2.5 py-1 text-xs transition disabled:opacity-50 ${
        danger
          ? "border-red-200 text-red-700 hover:bg-red-50"
          : "border-navy/25 text-navy hover:border-gold hover:text-gold-dim"
      }`}
    >
      {children}
    </button>
  );
}
