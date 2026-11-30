"use client";

import { FormEvent, useRef, useState } from "react";
import { Field, fieldControlClass } from "@/components/ui/Field";
import { generateSecureId } from "@/lib/id";
import {
  formatDecimalInputFromMinor,
  formatMinor,
  MoneyError,
  parseDecimalToMinor,
} from "@/lib/invoices/money";
import type { Invoice, PaymentMethod } from "@/lib/invoices/types";
import { todayInAlmaty } from "@/lib/invoices/validators";
import { InvoiceApiError, invoiceApi, PAYMENT_METHOD_LABELS } from "./api";
import { Modal } from "./Modal";

type Props = {
  invoice: Invoice;
  onClose: () => void;
  onSaved: (invoice: Invoice) => void;
  onUnauthorized: () => void;
};

export function PaymentDialog({ invoice, onClose, onSaved, onUnauthorized }: Props) {
  const [amount, setAmount] = useState(formatDecimalInputFromMinor(invoice.remainingMinor));
  const [paidAt, setPaidAt] = useState(todayInAlmaty());
  const [method, setMethod] = useState<PaymentMethod>("bank_transfer");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  // Single idempotency key per logical payment attempt; preserved across retries after network/5xx errors
  const idempotencyKeyRef = useRef<string>(generateSecureId("pay-"));
  const needsFreshKeyOnEditRef = useRef(false);
  const submittingRef = useRef(false);

  function rotateKeyIfRejected() {
    if (needsFreshKeyOnEditRef.current) {
      idempotencyKeyRef.current = generateSecureId("pay-");
      needsFreshKeyOnEditRef.current = false;
    }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;

    setError("");
    let amountMinor: number;
    try {
      amountMinor = parseDecimalToMinor(amount);
    } catch (err) {
      setError(err instanceof MoneyError ? err.message : "Некорректная сумма");
      return;
    }
    if (amountMinor <= 0) {
      setError("Сумма оплаты должна быть больше нуля");
      return;
    }
    if (amountMinor > invoice.remainingMinor) {
      setError(`Сумма превышает остаток по счёту (${formatMinor(invoice.remainingMinor, invoice.currency)})`);
      return;
    }

    submittingRef.current = true;
    setSaving(true);
    try {
      const { invoice: updated } = await invoiceApi.addPayment(
        invoice.id,
        {
          amountMinor,
          paidAt,
          method,
          reference,
          note,
        },
        idempotencyKeyRef.current
      );
      onSaved(updated);
    } catch (err) {
      if (err instanceof InvoiceApiError && err.status === 401) {
        onUnauthorized();
        return;
      }
      if (
        err instanceof InvoiceApiError &&
        err.status >= 400 &&
        err.status < 500
      ) {
        // Server explicitly rejected request before persisting (400/409/422) -> rotate key if user edits fields
        needsFreshKeyOnEditRef.current = true;
      }
      setError(err instanceof Error ? err.message : "Не удалось сохранить оплату");
    } finally {
      submittingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <Modal
      title={`Оплата по счёту ${invoice.number ?? ""}`}
      onClose={onClose}
      nested
      footer={
        <>
          <button
            type="button"
            onClick={onClose}
            className="border border-line px-4 py-2 text-sm text-muted hover:border-navy hover:text-navy"
          >
            Отмена
          </button>
          <button
            type="submit"
            form="payment-form"
            disabled={saving}
            className="bg-navy px-4 py-2 text-sm text-white hover:bg-navy-soft disabled:opacity-50"
          >
            {saving ? "Сохранение…" : "Записать оплату"}
          </button>
        </>
      }
    >
      <form id="payment-form" onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">
          Сумма счёта {formatMinor(invoice.totalMinor, invoice.currency)} · оплачено{" "}
          {formatMinor(invoice.paidMinor, invoice.currency)} · остаток{" "}
          <strong className="text-navy">{formatMinor(invoice.remainingMinor, invoice.currency)}</strong>
        </p>
        <p className="border border-line bg-ivory px-3 py-2 text-xs text-muted">
          Оплата вносится вручную. Автоматической сверки с банком нет. Записанный платёж нельзя
          удалить или изменить.
        </p>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Сумма">
            <input
              data-autofocus
              inputMode="decimal"
              value={amount}
              onChange={(e) => {
                rotateKeyIfRejected();
                setAmount(e.target.value);
              }}
              className={fieldControlClass}
            />
          </Field>
          <Field label="Дата оплаты">
            <input
              type="date"
              value={paidAt}
              max={todayInAlmaty()}
              onChange={(e) => {
                rotateKeyIfRejected();
                setPaidAt(e.target.value);
              }}
              className={fieldControlClass}
            />
          </Field>
        </div>
        <Field label="Способ оплаты">
          <select
            value={method}
            onChange={(e) => {
              rotateKeyIfRejected();
              setMethod(e.target.value as PaymentMethod);
            }}
            className={fieldControlClass}
          >
            {(Object.keys(PAYMENT_METHOD_LABELS) as PaymentMethod[]).map((key) => (
              <option key={key} value={key}>
                {PAYMENT_METHOD_LABELS[key]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Номер платёжного документа (необязательно)">
          <input
            value={reference}
            maxLength={120}
            onChange={(e) => {
              rotateKeyIfRejected();
              setReference(e.target.value);
            }}
            className={fieldControlClass}
          />
        </Field>
        <Field label="Примечание (необязательно)">
          <input
            value={note}
            maxLength={300}
            onChange={(e) => {
              rotateKeyIfRejected();
              setNote(e.target.value);
            }}
            className={fieldControlClass}
          />
        </Field>
        {error && (
          <p role="alert" className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}
