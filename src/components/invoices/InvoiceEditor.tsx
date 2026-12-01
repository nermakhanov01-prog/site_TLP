"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PdfDialog } from "@/components/documents/PdfDialog";
import { Field, fieldControlClass } from "@/components/ui/Field";
import {
  calcInvoiceTotals,
  formatBp,
  formatDecimalInputFromMinor,
  formatDecimalInputFromQty,
  formatMinor,
  legacyCurrencyToInvoiceCurrency,
  majorToMinor,
  MoneyError,
  parseDecimalToMinor,
  parsePercentToBp,
  parseQtyToMilli,
  type DiscountType,
  type InvoiceCurrency,
  type InvoiceTotals,
  type VatMode,
} from "@/lib/invoices/money";
import {
  MAX_INVOICE_ITEMS,
  type CompanySettings,
  type Invoice,
  type InvoiceLocale,
} from "@/lib/invoices/types";
import {
  addDaysIso,
  todayInAlmaty,
  validatePhoneLoose,
} from "@/lib/invoices/validators";
import {
  getBusinessPhoneErrorMessage,
  KZ_PHONE_PLACEHOLDER,
} from "@/lib/phone";
import type { Product } from "@/lib/product-utils";
import { InvoiceApiError, invoiceApi } from "./api";
import { Modal } from "./Modal";

export type InvoicePrefill = {
  currency?: InvoiceCurrency;
  orderId?: string | null;
  customerName?: string;
  customerPhone?: string;
  items: Array<{
    productId: string | null;
    name: string;
    unit: string;
    qty: number;
    priceMinor: number;
  }>;
};

type ItemRow = {
  key: string;
  productId: string | null;
  name: string;
  description: string;
  unit: string;
  qty: string;
  price: string;
};

type Props = {
  invoiceId: string | null;
  prefill?: InvoicePrefill;
  catalog: Product[];
  onClose: () => void;
  onChanged: () => void;
  onIssued: (invoice: Invoice, pdfOk: boolean) => void;
  onUnauthorized: () => void;
};

const UNIT_SUGGESTIONS = ["услуга", "шт.", "час", "день", "месяц", "комплект", "документ"];

let rowCounter = 0;
function newKey() {
  rowCounter += 1;
  return `row-${rowCounter}`;
}

function emptyRow(unit = "услуга"): ItemRow {
  return { key: newKey(), productId: null, name: "", description: "", unit, qty: "1", price: "" };
}

export function InvoiceEditor({
  invoiceId: initialId,
  prefill,
  catalog,
  onClose,
  onChanged,
  onIssued,
  onUnauthorized,
}: Props) {
  const [invoiceId, setInvoiceId] = useState<string | null>(initialId);
  const [updatedAt, setUpdatedAt] = useState<string | undefined>(undefined);
  const [company, setCompany] = useState<CompanySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [locale, setLocale] = useState<InvoiceLocale>("ru");
  const [currency, setCurrency] = useState<InvoiceCurrency>("KZT");
  const [orderId, setOrderId] = useState<string | null>(null);
  const [customerName, setCustomerName] = useState("");
  const [customerBin, setCustomerBin] = useState("");
  const [customerAddress, setCustomerAddress] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");
  const [customerContact, setCustomerContact] = useState("");
  const [dueDate, setDueDate] = useState("");
  const [discountType, setDiscountType] = useState<DiscountType>("none");
  const [discountInput, setDiscountInput] = useState("");
  const [vatMode, setVatMode] = useState<VatMode>("none");
  const [purpose, setPurpose] = useState("");
  const [terms, setTerms] = useState("");
  const [note, setNote] = useState("");
  const [rows, setRows] = useState<ItemRow[]>([emptyRow()]);

  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"issue" | "delete" | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [dirty, setDirty] = useState(false);
  const initRef = useRef(false);

  const markDirty = useCallback(() => setDirty(true), []);

  // Initial load: company settings + existing draft (or defaults / prefill).
  useEffect(() => {
    if (initRef.current) return;
    initRef.current = true;
    (async () => {
      try {
        const { settings } = await invoiceApi.getCompany();
        setCompany(settings);
        if (initialId) {
          const { invoice } = await invoiceApi.get(initialId);
          if (invoice.status !== "draft") {
            setLoadError("Выставленный счёт нельзя редактировать. Используйте «Дублировать».");
            return;
          }
          setLocale(invoice.locale);
          setCurrency(invoice.currency);
          setOrderId(invoice.orderId);
          setCustomerName(invoice.customer.name);
          setCustomerBin(invoice.customer.binIin);
          setCustomerAddress(invoice.customer.address);
          setCustomerPhone(invoice.customer.phone);
          setCustomerEmail(invoice.customer.email);
          setCustomerContact(invoice.customer.contact);
          setDueDate(invoice.dueDate ?? "");
          setDiscountType(invoice.discountType);
          setDiscountInput(
            invoice.discountType === "percent"
              ? formatBp(invoice.discountValue)
              : invoice.discountType === "fixed"
                ? formatDecimalInputFromMinor(invoice.discountValue)
                : ""
          );
          setVatMode(invoice.vatMode);
          setPurpose(invoice.purpose);
          setTerms(invoice.terms);
          setNote(invoice.note);
          setUpdatedAt(invoice.updatedAt);
          setRows(
            invoice.items.map((item) => ({
              key: newKey(),
              productId: item.productId,
              name: item.name,
              description: item.description,
              unit: item.unit,
              qty: formatDecimalInputFromQty(item.qtyMilli),
              price: formatDecimalInputFromMinor(item.unitPriceMinor),
            }))
          );
        } else {
          setCurrency(prefill?.currency ?? settings.defaultCurrency);
          setOrderId(prefill?.orderId ?? null);
          setCustomerName(prefill?.customerName ?? "");
          setCustomerPhone(prefill?.customerPhone ?? "");
          setPurpose(settings.defaultPurpose);
          setTerms(settings.defaultTerms);
          if (prefill && prefill.items.length > 0) {
            setRows(
              prefill.items.map((item) => ({
                key: newKey(),
                productId: item.productId,
                name: item.name,
                description: "",
                unit: item.unit,
                qty: String(item.qty),
                price: formatDecimalInputFromMinor(item.priceMinor),
              }))
            );
          }
        }
      } catch (err) {
        if (err instanceof InvoiceApiError && err.status === 401) return onUnauthorized();
        setLoadError(err instanceof Error ? err.message : "Не удалось загрузить данные");
      } finally {
        setLoading(false);
      }
    })();
  }, [initialId, prefill, onUnauthorized]);

  const vatAllowed = Boolean(company?.vatPayer && company.vatRateBp > 0);

  // Preview calculation (the server recalculates and is the single source of truth).
  const calc = useMemo((): { totals: InvoiceTotals | null; message: string } => {
    try {
      const items = rows.map((row) => ({
        qtyMilli: parseQtyToMilli(row.qty || "0"),
        unitPriceMinor: parseDecimalToMinor(row.price || "0"),
      }));
      if (items.length === 0) return { totals: null, message: "" };
      let discountValue = 0;
      if (discountType === "percent") discountValue = parsePercentToBp(discountInput || "0");
      if (discountType === "fixed") discountValue = parseDecimalToMinor(discountInput || "0");
      const totals = calcInvoiceTotals({
        items,
        discountType,
        discountValue,
        vatMode,
        vatRateBp: company?.vatRateBp ?? 0,
      });
      return { totals, message: "" };
    } catch (err) {
      return { totals: null, message: err instanceof MoneyError ? err.message : "Проверьте суммы" };
    }
  }, [rows, discountType, discountInput, vatMode, company]);

  function updateRow(key: string, patch: Partial<ItemRow>) {
    markDirty();
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  }

  function moveRow(index: number, delta: -1 | 1) {
    markDirty();
    setRows((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  }

  function addFromCatalog(productId: string) {
    const product = catalog.find((p) => p.id === productId);
    if (!product) return;
    const productCurrency = legacyCurrencyToInvoiceCurrency(product.currency);
    if (productCurrency !== currency) {
      setError(`Валюта услуги (${productCurrency ?? product.currency}) отличается от валюты счёта (${currency}).`);
      return;
    }
    if (rows.length >= MAX_INVOICE_ITEMS) {
      setError(`Максимум позиций в счёте — ${MAX_INVOICE_ITEMS}`);
      return;
    }
    setError("");
    markDirty();
    let priceMinor = 0;
    try {
      priceMinor = majorToMinor(product.price);
    } catch {
      priceMinor = 0;
    }
    const row: ItemRow = {
      key: newKey(),
      productId: product.id,
      name: product.title,
      description: "",
      unit: product.type === "product" ? "шт." : "услуга",
      qty: "1",
      price: formatDecimalInputFromMinor(priceMinor),
    };
    setRows((prev) => (prev.length === 1 && !prev[0].name && !prev[0].price ? [row] : [...prev, row]));
  }

  function buildPayload():
    | { ok: true; payload: Record<string, unknown> }
    | { ok: false; message: string; fields: string[] } {
    const fields: string[] = [];
    const items: Array<Record<string, unknown>> = [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i];
      let qtyMilli = 0;
      let unitPriceMinor = 0;
      try {
        qtyMilli = parseQtyToMilli(row.qty);
      } catch {
        fields.push(`items[${i}].qtyMilli`);
      }
      try {
        unitPriceMinor = parseDecimalToMinor(row.price);
      } catch {
        fields.push(`items[${i}].unitPriceMinor`);
      }
      if (!row.name.trim()) fields.push(`items[${i}].name`);
      items.push({
        productId: row.productId,
        name: row.name,
        description: row.description,
        unit: row.unit,
        qtyMilli,
        unitPriceMinor,
      });
    }
    let discountValue = 0;
    try {
      if (discountType === "percent") discountValue = parsePercentToBp(discountInput || "0");
      if (discountType === "fixed") discountValue = parseDecimalToMinor(discountInput || "0");
    } catch {
      fields.push("discountValue");
    }
    if (customerPhone.trim() && !validatePhoneLoose(customerPhone)) {
      return {
        ok: false,
        fields: ["customer.phone"],
        message: getBusinessPhoneErrorMessage("ru"),
      };
    }
    if (fields.length > 0) {
      return {
        ok: false,
        fields,
        message: "Проверьте выделенные поля: название, количество и цена каждой позиции обязательны.",
      };
    }
    return {
      ok: true,
      payload: {
        locale,
        currency,
        orderId,
        customer: {
          name: customerName,
          binIin: customerBin,
          address: customerAddress,
          phone: customerPhone,
          email: customerEmail,
          contact: customerContact,
        },
        dueDate: dueDate || null,
        discountType,
        discountValue,
        vatMode,
        purpose,
        terms,
        note,
        items,
      },
    };
  }

  function handleApiError(err: unknown) {
    if (err instanceof InvoiceApiError) {
      if (err.status === 401) {
        onUnauthorized();
        return;
      }
      setFieldErrors(err.fields ?? []);
      setError(err.message);
      return;
    }
    setError("Не удалось выполнить операцию");
  }

  /** Persists the draft; returns the saved invoice or null on failure. */
  async function save(): Promise<Invoice | null> {
    setError("");
    setFieldErrors([]);
    const built = buildPayload();
    if (!built.ok) {
      setError(built.message);
      setFieldErrors(built.fields);
      return null;
    }
    try {
      const { invoice } = invoiceId
        ? await invoiceApi.update(invoiceId, { ...built.payload, ifUpdatedAt: updatedAt })
        : await invoiceApi.create(built.payload);
      setInvoiceId(invoice.id);
      setUpdatedAt(invoice.updatedAt);
      setDirty(false);
      onChanged();
      return invoice;
    } catch (err) {
      handleApiError(err);
      return null;
    }
  }

  async function onSave() {
    setBusy(true);
    try {
      await save();
    } finally {
      setBusy(false);
    }
  }

  async function onPreview() {
    setBusy(true);
    try {
      const saved = await save();
      if (saved) setPreviewOpen(true);
    } finally {
      setBusy(false);
    }
  }

  async function onIssue() {
    setBusy(true);
    try {
      const saved = await save();
      if (!saved) {
        setConfirm(null);
        return;
      }
      const result = await invoiceApi.issue(saved.id);
      onChanged();
      onIssued(result.invoice, result.pdfOk);
    } catch (err) {
      setConfirm(null);
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }

  async function onDelete() {
    if (!invoiceId) return onClose();
    setBusy(true);
    try {
      await invoiceApi.remove(invoiceId);
      onChanged();
      onClose();
    } catch (err) {
      setConfirm(null);
      handleApiError(err);
    } finally {
      setBusy(false);
    }
  }

  function requestClose() {
    if (dirty && !window.confirm("Есть несохранённые изменения. Закрыть без сохранения?")) return;
    onClose();
  }

  const money = (minor: number) => formatMinor(minor, currency);
  const errCls = (name: string) => (fieldErrors.includes(name) ? "border-red-400" : "");
  const totals = calc.totals;

  return (
    <>
      <Modal
        title={invoiceId ? "Редактирование черновика счёта" : "Новый счёт на оплату"}
        onClose={requestClose}
        wide
        footer={
          loading || loadError ? null : confirm ? (
            <>
              <p className="mr-auto text-sm text-navy">
                {confirm === "issue"
                  ? "После выставления счёт нельзя изменить: будет присвоен номер, зафиксированы реквизиты, цены и НДС. Продолжить?"
                  : "Удалить черновик? Это действие необратимо."}
              </p>
              <button
                type="button"
                disabled={busy}
                onClick={() => setConfirm(null)}
                className="border border-line px-4 py-2 text-sm text-muted hover:border-navy hover:text-navy"
              >
                Отмена
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void (confirm === "issue" ? onIssue() : onDelete())}
                className={`px-4 py-2 text-sm text-white disabled:opacity-50 ${
                  confirm === "issue" ? "bg-navy hover:bg-navy-soft" : "bg-red-700 hover:bg-red-800"
                }`}
              >
                {busy ? "Подождите…" : confirm === "issue" ? "Да, выставить" : "Да, удалить"}
              </button>
            </>
          ) : (
            <>
              {invoiceId && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirm("delete")}
                  className="mr-auto border border-red-200 px-4 py-2 text-sm text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Удалить черновик
                </button>
              )}
              <button
                type="button"
                disabled={busy}
                onClick={() => void onSave()}
                className="border border-navy/30 px-4 py-2 text-sm text-navy hover:border-gold disabled:opacity-50"
              >
                Сохранить черновик
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void onPreview()}
                className="border border-navy/30 px-4 py-2 text-sm text-navy hover:border-gold disabled:opacity-50"
              >
                Предпросмотр PDF
              </button>
              <button
                type="button"
                disabled={busy || !totals}
                onClick={() => setConfirm("issue")}
                className="bg-navy px-4 py-2 text-sm text-white hover:bg-navy-soft disabled:opacity-50"
              >
                Выставить счёт
              </button>
            </>
          )
        }
      >
        {loading ? (
          <p className="text-sm text-muted">Загрузка…</p>
        ) : loadError ? (
          <p role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
            {loadError}
          </p>
        ) : (
          <div className="space-y-6">
            {company && !company.legalName && (
              <p className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                Реквизиты компании не заполнены — черновик сохранить можно, но выставить счёт
                нельзя. Заполните их на вкладке «Настройки».
              </p>
            )}

            <section className="grid gap-4 sm:grid-cols-3">
              <Field label="Язык счёта">
                <select
                  value={locale}
                  onChange={(e) => {
                    markDirty();
                    setLocale(e.target.value as InvoiceLocale);
                  }}
                  className={fieldControlClass}
                >
                  <option value="ru">Русский</option>
                  <option value="kk">Қазақша</option>
                </select>
              </Field>
              <Field label="Валюта">
                <select
                  value={currency}
                  onChange={(e) => {
                    markDirty();
                    setCurrency(e.target.value as InvoiceCurrency);
                  }}
                  className={fieldControlClass}
                >
                  <option value="KZT">KZT — тенге</option>
                  <option value="USD">USD — доллар США</option>
                  <option value="RUB">RUB — рубль</option>
                </select>
              </Field>
              <Field label="Оплатить до (по умолчанию + срок из настроек)">
                <input
                  type="date"
                  value={dueDate}
                  min={todayInAlmaty()}
                  onChange={(e) => {
                    markDirty();
                    setDueDate(e.target.value);
                  }}
                  className={`${fieldControlClass} ${errCls("dueDate")}`}
                />
                {!dueDate && company && (
                  <span className="mt-1 block text-xs text-muted">
                    Будет {addDaysIso(todayInAlmaty(), company.defaultDueDays)} (через{" "}
                    {company.defaultDueDays} дн. от даты выставления)
                  </span>
                )}
              </Field>
            </section>

            <section className="space-y-4">
              <h3 className="text-xs uppercase tracking-[0.15em] text-gold-dim">Покупатель</h3>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Наименование / ФИО *">
                  <input
                    value={customerName}
                    maxLength={200}
                    onChange={(e) => {
                      markDirty();
                      setCustomerName(e.target.value);
                    }}
                    className={`${fieldControlClass} ${errCls("customer.name")}`}
                  />
                </Field>
                <Field label="БИН/ИИН">
                  <input
                    value={customerBin}
                    inputMode="numeric"
                    maxLength={20}
                    onChange={(e) => {
                      markDirty();
                      setCustomerBin(e.target.value);
                    }}
                    className={`${fieldControlClass} ${errCls("customer.binIin")}`}
                  />
                </Field>
                <Field label="Адрес">
                  <input
                    value={customerAddress}
                    maxLength={300}
                    onChange={(e) => {
                      markDirty();
                      setCustomerAddress(e.target.value);
                    }}
                    className={fieldControlClass}
                  />
                </Field>
                <Field label="Контактное лицо">
                  <input
                    value={customerContact}
                    maxLength={120}
                    onChange={(e) => {
                      markDirty();
                      setCustomerContact(e.target.value);
                    }}
                    className={fieldControlClass}
                  />
                </Field>
                <Field label="Телефон">
                  <input
                    value={customerPhone}
                    inputMode="tel"
                    placeholder={KZ_PHONE_PLACEHOLDER}
                    maxLength={25}
                    onChange={(e) => {
                      markDirty();
                      setCustomerPhone(e.target.value);
                    }}
                    className={`${fieldControlClass} ${errCls("customer.phone")}`}
                  />
                </Field>
                <Field label="E-mail">
                  <input
                    type="email"
                    value={customerEmail}
                    maxLength={254}
                    onChange={(e) => {
                      markDirty();
                      setCustomerEmail(e.target.value);
                    }}
                    className={`${fieldControlClass} ${errCls("customer.email")}`}
                  />
                </Field>
              </div>
            </section>

            <section className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-xs uppercase tracking-[0.15em] text-gold-dim">
                  Позиции ({rows.length}/{MAX_INVOICE_ITEMS})
                </h3>
                <div className="flex flex-wrap items-center gap-2">
                  <select
                    aria-label="Добавить из каталога"
                    value=""
                    onChange={(e) => {
                      if (e.target.value) addFromCatalog(e.target.value);
                    }}
                    className="max-w-[16rem] border border-line bg-white px-3 py-2 text-sm text-navy"
                  >
                    <option value="">+ Из каталога…</option>
                    {catalog
                      .filter((p) => p.active)
                      .map((p) => {
                        const pc = legacyCurrencyToInvoiceCurrency(p.currency);
                        return (
                          <option key={p.id} value={p.id} disabled={pc !== currency}>
                            {p.title}
                            {pc !== currency ? ` (${pc ?? p.currency})` : ""}
                          </option>
                        );
                      })}
                  </select>
                  <button
                    type="button"
                    disabled={rows.length >= MAX_INVOICE_ITEMS}
                    onClick={() => {
                      markDirty();
                      setRows((prev) => [...prev, emptyRow()]);
                    }}
                    className="border border-navy/30 px-3 py-2 text-sm text-navy hover:border-gold disabled:opacity-50"
                  >
                    + Своя позиция
                  </button>
                </div>
              </div>

              <datalist id="invoice-units">
                {UNIT_SUGGESTIONS.map((u) => (
                  <option key={u} value={u} />
                ))}
              </datalist>

              <ul className="space-y-3">
                {rows.map((row, index) => {
                  let lineText = "—";
                  try {
                    const q = parseQtyToMilli(row.qty);
                    const p = parseDecimalToMinor(row.price);
                    lineText = money(
                      calcInvoiceTotals({
                        items: [{ qtyMilli: q, unitPriceMinor: p }],
                        discountType: "none",
                        discountValue: 0,
                        vatMode: "none",
                        vatRateBp: 0,
                      }).totalMinor
                    );
                  } catch {
                    lineText = "—";
                  }
                  return (
                    <li key={row.key} className="space-y-2 border border-line bg-paper p-3">
                      <div className="grid gap-2 sm:grid-cols-[2rem_1fr_7rem_6rem_8rem_8rem_auto] sm:items-end">
                        <span className="hidden pb-3 text-sm text-muted sm:block">{index + 1}</span>
                        <Field label="Наименование">
                          <input
                            value={row.name}
                            maxLength={300}
                            onChange={(e) => updateRow(row.key, { name: e.target.value, productId: row.productId })}
                            className={`${fieldControlClass} ${errCls(`items[${index}].name`)}`}
                          />
                        </Field>
                        <Field label="Ед. изм.">
                          <input
                            list="invoice-units"
                            value={row.unit}
                            maxLength={20}
                            onChange={(e) => updateRow(row.key, { unit: e.target.value })}
                            className={fieldControlClass}
                          />
                        </Field>
                        <Field label="Кол-во">
                          <input
                            inputMode="decimal"
                            value={row.qty}
                            onChange={(e) => updateRow(row.key, { qty: e.target.value })}
                            className={`${fieldControlClass} ${errCls(`items[${index}].qtyMilli`)}`}
                          />
                        </Field>
                        <Field label="Цена">
                          <input
                            inputMode="decimal"
                            value={row.price}
                            onChange={(e) => updateRow(row.key, { price: e.target.value })}
                            className={`${fieldControlClass} ${errCls(`items[${index}].unitPriceMinor`)}`}
                          />
                        </Field>
                        <div className="pb-3 text-right text-sm">
                          <span className="block text-xs uppercase tracking-[0.15em] text-muted">Сумма</span>
                          <span className="text-navy">{lineText}</span>
                        </div>
                        <div className="flex gap-1 pb-1">
                          <button
                            type="button"
                            aria-label="Переместить выше"
                            disabled={index === 0}
                            onClick={() => moveRow(index, -1)}
                            className="border border-line px-2 py-2 text-xs text-muted hover:border-navy disabled:opacity-30"
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            aria-label="Переместить ниже"
                            disabled={index === rows.length - 1}
                            onClick={() => moveRow(index, 1)}
                            className="border border-line px-2 py-2 text-xs text-muted hover:border-navy disabled:opacity-30"
                          >
                            ↓
                          </button>
                          <button
                            type="button"
                            aria-label="Удалить позицию"
                            disabled={rows.length === 1}
                            onClick={() => {
                              markDirty();
                              setRows((prev) => prev.filter((r) => r.key !== row.key));
                            }}
                            className="border border-red-200 px-2 py-2 text-xs text-red-700 hover:bg-red-50 disabled:opacity-30"
                          >
                            ✕
                          </button>
                        </div>
                      </div>
                      <input
                        aria-label="Описание позиции"
                        placeholder="Описание (необязательно)"
                        value={row.description}
                        maxLength={1000}
                        onChange={(e) => updateRow(row.key, { description: e.target.value })}
                        className="w-full border border-line bg-white px-3 py-2 text-xs text-navy outline-none focus:border-gold"
                      />
                    </li>
                  );
                })}
              </ul>
            </section>

            <section className="grid gap-4 sm:grid-cols-2">
              <div className="space-y-3">
                <h3 className="text-xs uppercase tracking-[0.15em] text-gold-dim">Скидка и НДС</h3>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Скидка">
                    <select
                      value={discountType}
                      onChange={(e) => {
                        markDirty();
                        setDiscountType(e.target.value as DiscountType);
                        setDiscountInput("");
                      }}
                      className={fieldControlClass}
                    >
                      <option value="none">Нет</option>
                      <option value="percent">В процентах</option>
                      <option value="fixed">Фиксированная сумма</option>
                    </select>
                  </Field>
                  {discountType !== "none" && (
                    <Field label={discountType === "percent" ? "Процент" : "Сумма"}>
                      <input
                        inputMode="decimal"
                        value={discountInput}
                        onChange={(e) => {
                          markDirty();
                          setDiscountInput(e.target.value);
                        }}
                        className={`${fieldControlClass} ${errCls("discountValue")}`}
                      />
                    </Field>
                  )}
                </div>
                <Field label="НДС">
                  <select
                    value={vatMode}
                    onChange={(e) => {
                      markDirty();
                      setVatMode(e.target.value as VatMode);
                    }}
                    className={fieldControlClass}
                  >
                    <option value="none">Без НДС</option>
                    <option value="included" disabled={!vatAllowed}>
                      НДС включён в цену
                    </option>
                    <option value="added" disabled={!vatAllowed}>
                      НДС начисляется сверху
                    </option>
                  </select>
                  <span className="mt-1 block text-xs text-muted">
                    {vatAllowed && company
                      ? `Ставка из настроек компании: ${formatBp(company.vatRateBp)} %`
                      : "Режимы с НДС доступны после указания в настройках, что компания — плательщик НДС, и ставки."}
                  </span>
                </Field>
              </div>

              <div className="space-y-2 border border-line bg-ivory/70 p-4 text-sm">
                <h3 className="text-xs uppercase tracking-[0.15em] text-gold-dim">
                  Расчёт (предварительный)
                </h3>
                {totals ? (
                  <>
                    <Row label="Итого по позициям" value={money(totals.subtotalMinor)} />
                    {totals.discountMinor > 0 && (
                      <Row label="Скидка" value={`−${money(totals.discountMinor)}`} />
                    )}
                    {vatMode !== "none" && (
                      <Row
                        label={`${vatMode === "included" ? "В том числе НДС" : "НДС"} (${formatBp(totals.vatRateBp)} %)`}
                        value={money(totals.vatMinor)}
                      />
                    )}
                    <div className="flex items-baseline justify-between border-t border-line pt-2">
                      <span className="text-navy">Всего к оплате</span>
                      <span className="font-display text-2xl text-navy">{money(totals.totalMinor)}</span>
                    </div>
                  </>
                ) : (
                  <p className="text-muted">{calc.message || "Заполните позиции"}</p>
                )}
                <p className="pt-1 text-xs text-muted">
                  Окончательные суммы считает сервер при сохранении; в выставленном счёте они
                  фиксируются.
                </p>
              </div>
            </section>

            <section className="grid gap-4">
              <Field label="Назначение платежа (если пусто — «Оплата по счёту № …»)">
                <input
                  value={purpose}
                  maxLength={300}
                  onChange={(e) => {
                    markDirty();
                    setPurpose(e.target.value);
                  }}
                  className={fieldControlClass}
                />
              </Field>
              <Field label="Условия оплаты">
                <textarea
                  rows={3}
                  value={terms}
                  maxLength={2000}
                  onChange={(e) => {
                    markDirty();
                    setTerms(e.target.value);
                  }}
                  className={fieldControlClass}
                />
              </Field>
              <Field label="Примечание (печатается в счёте)">
                <textarea
                  rows={2}
                  value={note}
                  maxLength={1000}
                  onChange={(e) => {
                    markDirty();
                    setNote(e.target.value);
                  }}
                  className={fieldControlClass}
                />
              </Field>
            </section>

            {error && (
              <p role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {error}
              </p>
            )}
          </div>
        )}
      </Modal>

      {previewOpen && invoiceId && (
        <PdfDialog
          open
          templateId="invoice"
          source={{ type: "invoice", id: invoiceId }}
          initialLocale={locale}
          onClose={() => setPreviewOpen(false)}
          onUnauthorized={() => {
            setPreviewOpen(false);
            onUnauthorized();
          }}
        />
      )}
    </>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="text-muted">{label}</span>
      <span className="text-navy">{value}</span>
    </div>
  );
}
