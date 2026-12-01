"use client";

import { useCallback, useEffect, useState } from "react";
import { Field, fieldControlClass } from "@/components/ui/Field";
import { formatBp, formatMinor, formatQtyMilli } from "@/lib/invoices/money";
import type { Invoice } from "@/lib/invoices/types";
import { toWhatsAppPhone } from "@/lib/phone";
import {
  formatCalendarDate,
  InvoiceApiError,
  invoiceApi,
  PAYMENT_METHOD_LABELS,
  STATUS_BADGE_CLASS,
  STATUS_LABELS,
} from "./api";
import { Modal } from "./Modal";
import { PaymentDialog } from "./PaymentDialog";

type Props = {
  invoiceId: string;
  onClose: () => void;
  onChanged: () => void;
  onEditDraft: (id: string) => void;
  onUnauthorized: () => void;
};

function summaryText(invoice: Invoice): string {
  const lines = [
    `Счёт на оплату № ${invoice.number ?? "—"} от ${formatCalendarDate(invoice.issueDate)}`,
    `Покупатель: ${invoice.customer.name}`,
    `Сумма: ${formatMinor(invoice.totalMinor, invoice.currency)}`,
  ];
  if (invoice.paidMinor > 0) {
    lines.push(`Оплачено: ${formatMinor(invoice.paidMinor, invoice.currency)}`);
    lines.push(`Остаток: ${formatMinor(invoice.remainingMinor, invoice.currency)}`);
  }
  lines.push(`Оплатить до: ${formatCalendarDate(invoice.dueDate)}`);
  return lines.join("\n");
}

export function InvoiceDetails({
  invoiceId,
  onClose,
  onChanged,
  onEditDraft,
  onUnauthorized,
}: Props) {
  const [invoice, setInvoice] = useState<Invoice | null>(null);
  const [events, setEvents] = useState<Array<{ type: string; meta: string; createdAt: string }>>([]);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [blockedPdf, setBlockedPdf] = useState<{ url: string; filename: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [payOpen, setPayOpen] = useState(false);
  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [canShareFiles, setCanShareFiles] = useState(false);

  useEffect(() => {
    setCanShareFiles(typeof navigator !== "undefined" && typeof navigator.share === "function");
  }, []);

  useEffect(() => {
    return () => {
      setBlockedPdf((prev) => {
        if (prev) URL.revokeObjectURL(prev.url);
        return null;
      });
    };
  }, []);

  const clearBlockedPdf = useCallback(() => {
    setBlockedPdf((prev) => {
      if (prev) URL.revokeObjectURL(prev.url);
      return null;
    });
  }, []);

  const handleError = useCallback(
    (err: unknown) => {
      if (err instanceof InvoiceApiError) {
        if (err.status === 401) return onUnauthorized();
        setError(err.message);
        return;
      }
      setError("Не удалось выполнить операцию");
    },
    [onUnauthorized]
  );

  const load = useCallback(async () => {
    try {
      const data = await invoiceApi.get(invoiceId);
      setInvoice(data.invoice);
      setEvents(data.events);
    } catch (err) {
      handleError(err);
    }
  }, [invoiceId, handleError]);

  useEffect(() => {
    void load();
  }, [load]);

  async function withBusy(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await fn();
    } catch (err) {
      handleError(err);
    } finally {
      setBusy(false);
    }
  }

  function downloadBlob(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  const onDownload = () =>
    withBusy(async () => {
      const { blob, filename } = await invoiceApi.pdfBlob(invoiceId);
      downloadBlob(blob, filename);
    });

  const onOpenPdf = () =>
    withBusy(async () => {
      clearBlockedPdf();
      const { blob, filename } = await invoiceApi.pdfBlob(invoiceId);
      const url = URL.createObjectURL(blob);
      const popup = window.open(url, "_blank", "noopener,noreferrer");
      if (!popup) {
        setBlockedPdf({ url, filename });
        setNotice(
          "Браузер заблокировал всплывающее окно PDF. Откройте файл напрямую или скачайте его ниже."
        );
        return;
      }
      window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    });

  const onShare = () =>
    withBusy(async () => {
      if (!invoice) return;
      const { blob, filename } = await invoiceApi.pdfBlob(invoiceId);
      const file = new File([blob], filename, { type: "application/pdf" });
      const text = summaryText(invoice);
      if (navigator.canShare?.({ files: [file] })) {
        try {
          await navigator.share({ files: [file], title: `Счёт ${invoice.number ?? ""}`, text });
          return;
        } catch (err) {
          if (err instanceof DOMException && err.name === "AbortError") return;
        }
      }
      downloadBlob(blob, filename);
      setNotice("Ваш браузер не умеет передавать файл напрямую — PDF скачан, приложите его к сообщению вручную.");
    });

  const onCopy = () =>
    withBusy(async () => {
      if (!invoice) return;
      await navigator.clipboard.writeText(summaryText(invoice));
      setNotice("Краткая сводка скопирована (реквизиты — в PDF).");
    });

  const onRetryPdf = () =>
    withBusy(async () => {
      const result = await invoiceApi.issue(invoiceId);
      setInvoice(result.invoice);
      onChanged();
      setNotice(result.pdfOk ? "PDF сформирован." : "PDF по-прежнему не удаётся сформировать.");
    });

  const onDuplicate = () =>
    withBusy(async () => {
      const { invoice: copy } = await invoiceApi.duplicate(invoiceId);
      onChanged();
      onEditDraft(copy.id);
    });

  const onCancel = () =>
    withBusy(async () => {
      if (!cancelReason.trim()) {
        setError("Укажите причину аннулирования");
        return;
      }
      const { invoice: updated } = await invoiceApi.cancel(invoiceId, cancelReason.trim());
      setInvoice(updated);
      setCancelOpen(false);
      setCancelReason("");
      onChanged();
      void load();
    });

  if (!invoice) {
    return (
      <Modal title="Счёт" onClose={onClose} wide>
        {error ? (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            <span>{error}</span>
            <button
              type="button"
              onClick={() => {
                setError("");
                void load();
              }}
              className="border border-red-300 bg-white px-3 py-1 text-xs font-medium text-red-900 hover:bg-red-100"
            >
              Повторить
            </button>
          </div>
        ) : (
          <p className="text-sm text-muted">Загрузка…</p>
        )}
      </Modal>
    );
  }

  const money = (minor: number) => formatMinor(minor, invoice.currency);
  const canPay = invoice.status === "issued" || invoice.status === "partially_paid";
  const canCancel = canPay && invoice.paidMinor === 0;
  const phone = toWhatsAppPhone(invoice.customer.phone);
  const waUrl = phone
    ? `https://wa.me/${phone}?text=${encodeURIComponent(
        `Здравствуйте! Направляем счёт на оплату № ${invoice.number} на сумму ${money(invoice.totalMinor)}. Оплатить до ${formatCalendarDate(invoice.dueDate)}. PDF-файл счёта прилагаем.`
      )}`
    : null;

  return (
    <>
      <Modal
        title={`Счёт № ${invoice.number ?? "(черновик)"}`}
        onClose={onClose}
        wide
        footer={
          <>
            {canPay && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setPayOpen(true)}
                className="bg-navy px-4 py-2 text-sm text-white hover:bg-navy-soft disabled:opacity-50"
              >
                Записать оплату
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              onClick={() => void onDuplicate()}
              className="border border-navy/30 px-4 py-2 text-sm text-navy hover:border-gold disabled:opacity-50"
            >
              Дублировать
            </button>
            {canCancel && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setCancelOpen((v) => !v)}
                className="border border-red-200 px-4 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                Аннулировать
              </button>
            )}
          </>
        }
      >
        <div className="space-y-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span
              className={`inline-block border px-3 py-1 text-xs uppercase tracking-wide ${STATUS_BADGE_CLASS[invoice.displayStatus]}`}
            >
              {STATUS_LABELS[invoice.displayStatus]}
            </span>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void onDownload()} className="border border-navy/30 px-3 py-2 text-sm text-navy hover:border-gold disabled:opacity-50">
                Скачать PDF
              </button>
              <button type="button" disabled={busy} onClick={() => void onOpenPdf()} className="border border-navy/30 px-3 py-2 text-sm text-navy hover:border-gold disabled:opacity-50">
                Открыть
              </button>
              {canShareFiles && (
                <button type="button" disabled={busy} onClick={() => void onShare()} className="border border-navy/30 px-3 py-2 text-sm text-navy hover:border-gold disabled:opacity-50">
                  Поделиться
                </button>
              )}
              {waUrl && (
                <a href={waUrl} target="_blank" rel="noopener noreferrer" className="bg-[#25D366] px-3 py-2 text-sm text-white hover:opacity-90">
                  WhatsApp
                </a>
              )}
              <button type="button" disabled={busy} onClick={() => void onCopy()} className="border border-navy/30 px-3 py-2 text-sm text-navy hover:border-gold disabled:opacity-50">
                Копировать сводку
              </button>
            </div>
          </div>

          {invoice.pdfStatus !== "ready" && invoice.status !== "draft" && (
            <div className="flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <span>
                Счёт выставлен (номер закреплён), но PDF-файл ещё не сохранён. Повторите формирование.
              </span>
              <button type="button" disabled={busy} onClick={() => void onRetryPdf()} className="border border-amber-400 px-3 py-1.5 text-sm hover:bg-amber-100 disabled:opacity-50">
                Сформировать PDF
              </button>
            </div>
          )}

          {invoice.status === "draft" && (
            <div className="flex flex-wrap items-center justify-between gap-3 border border-line bg-ivory px-4 py-3 text-sm text-navy">
              <span>Это черновик: номер ещё не присвоен.</span>
              <button type="button" onClick={() => onEditDraft(invoice.id)} className="border border-navy/30 px-3 py-1.5 text-sm hover:border-gold">
                Редактировать
              </button>
            </div>
          )}

          <dl className="grid gap-4 text-sm sm:grid-cols-3">
            <Info label="Покупатель" value={invoice.customer.name || "—"} />
            <Info label="БИН/ИИН" value={invoice.customer.binIin || "—"} />
            <Info label="Телефон" value={invoice.customer.phone || "—"} />
            <Info label="Дата выставления" value={formatCalendarDate(invoice.issueDate)} />
            <Info label="Оплатить до" value={formatCalendarDate(invoice.dueDate)} />
            <Info label="Язык / валюта" value={`${invoice.locale === "kk" ? "Қазақша" : "Русский"} · ${invoice.currency}`} />
          </dl>

          <div className="overflow-x-auto border border-line">
            <table className="w-full min-w-[32rem] text-left text-sm">
              <thead className="bg-ivory text-xs uppercase tracking-wide text-muted">
                <tr>
                  <th className="px-3 py-2">№</th>
                  <th className="px-3 py-2">Наименование</th>
                  <th className="px-3 py-2">Ед.</th>
                  <th className="px-3 py-2 text-right">Кол-во</th>
                  <th className="px-3 py-2 text-right">Цена</th>
                  <th className="px-3 py-2 text-right">Сумма</th>
                </tr>
              </thead>
              <tbody>
                {invoice.items.map((item) => (
                  <tr key={item.position} className="border-t border-line align-top">
                    <td className="px-3 py-2 text-muted">{item.position}</td>
                    <td className="px-3 py-2 text-navy">
                      {item.name}
                      {item.description && <span className="block text-xs text-muted">{item.description}</span>}
                    </td>
                    <td className="px-3 py-2">{item.unit}</td>
                    <td className="px-3 py-2 text-right">{formatQtyMilli(item.qtyMilli)}</td>
                    <td className="px-3 py-2 text-right">{money(item.unitPriceMinor)}</td>
                    <td className="px-3 py-2 text-right text-navy">{money(item.lineTotalMinor)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="ml-auto max-w-sm space-y-1 text-sm">
            <Line label="Итого по позициям" value={money(invoice.subtotalMinor)} />
            {invoice.discountMinor > 0 && <Line label="Скидка" value={`−${money(invoice.discountMinor)}`} />}
            {invoice.vatMode !== "none" && (
              <Line
                label={`${invoice.vatMode === "included" ? "В том числе НДС" : "НДС"} (${formatBp(invoice.vatRateBp)} %)`}
                value={money(invoice.vatMinor)}
              />
            )}
            <div className="flex items-baseline justify-between border-t border-line pt-2">
              <span className="text-navy">Всего к оплате</span>
              <span className="font-display text-2xl text-navy">{money(invoice.totalMinor)}</span>
            </div>
            {invoice.status !== "draft" && (
              <>
                <Line label="Оплачено" value={money(invoice.paidMinor)} />
                <Line label="Остаток" value={money(invoice.remainingMinor)} />
              </>
            )}
          </div>

          {invoice.payments.length > 0 && (
            <div>
              <h3 className="mb-2 text-xs uppercase tracking-[0.15em] text-gold-dim">Оплаты</h3>
              <ul className="divide-y divide-line border border-line text-sm">
                {invoice.payments.map((p) => (
                  <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                    <span className="text-navy">
                      {formatCalendarDate(p.paidAt)} · {PAYMENT_METHOD_LABELS[p.method]}
                      {p.reference && <span className="text-muted"> · {p.reference}</span>}
                    </span>
                    <span className="text-navy">{money(p.amountMinor)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {invoice.status === "cancelled" && (
            <p className="border border-line bg-ivory px-4 py-3 text-sm text-muted">
              Аннулирован {invoice.cancelledAt ? new Date(invoice.cancelledAt).toLocaleString("ru-RU") : ""}. Причина:{" "}
              {invoice.cancelReason}. Номер {invoice.number} закреплён за этим счётом и не используется повторно.
            </p>
          )}

          {cancelOpen && (
            <div className="space-y-3 border border-red-200 bg-red-50 p-4">
              <Field label="Причина аннулирования (обязательно)">
                <input
                  data-autofocus
                  value={cancelReason}
                  maxLength={300}
                  onChange={(e) => setCancelReason(e.target.value)}
                  className={fieldControlClass}
                />
              </Field>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onCancel()}
                className="bg-red-700 px-4 py-2 text-sm text-white hover:bg-red-800 disabled:opacity-50"
              >
                Подтвердить аннулирование
              </button>
            </div>
          )}

          {events.length > 0 && (
            <details className="text-xs text-muted">
              <summary className="cursor-pointer">История ({events.length})</summary>
              <ul className="mt-2 space-y-1">
                {events.map((ev, i) => (
                  <li key={`${ev.createdAt}-${i}`}>
                    {new Date(ev.createdAt).toLocaleString("ru-RU")} · {ev.type}
                    {ev.meta ? ` · ${ev.meta}` : ""}
                  </li>
                ))}
              </ul>
            </details>
          )}

          {notice && (
            <div role="status" className="border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
              <p>{notice}</p>
              {blockedPdf && (
                <div className="mt-2 flex flex-wrap gap-2">
                  <a
                    href={blockedPdf.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="border border-emerald-400 bg-white px-3 py-1 text-xs font-medium text-navy hover:border-navy"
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
          {error && (
            <p role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </p>
          )}
        </div>
      </Modal>

      {payOpen && (
        <PaymentDialog
          invoice={invoice}
          onClose={() => setPayOpen(false)}
          onUnauthorized={onUnauthorized}
          onSaved={(updated) => {
            setInvoice(updated);
            setPayOpen(false);
            onChanged();
            void load();
          }}
        />
      )}
    </>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-xs uppercase tracking-[0.15em] text-muted">{label}</dt>
      <dd className="mt-1 text-navy">{value}</dd>
    </div>
  );
}

function Line({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-navy">{value}</span>
    </div>
  );
}
