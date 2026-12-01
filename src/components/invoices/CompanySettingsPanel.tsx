"use client";

import { FormEvent, useCallback, useEffect, useState } from "react";
import { Field, fieldControlClass } from "@/components/ui/Field";
import {
  formatBp,
  isInvoiceCurrency,
  MoneyError,
  parsePercentToBp,
  type InvoiceCurrency,
} from "@/lib/invoices/money";
import type { CompanySettings } from "@/lib/invoices/types";
import { validatePhoneLoose } from "@/lib/invoices/validators";
import {
  getBusinessPhoneErrorMessage,
  KZ_PHONE_PLACEHOLDER,
} from "@/lib/phone";
import { COMPANY_FIELD_LABELS, InvoiceApiError, invoiceApi } from "./api";
import { ModuleNotReady } from "./ModuleNotReady";

type Form = {
  legalName: string;
  shortName: string;
  bin: string;
  legalAddress: string;
  phone: string;
  email: string;
  website: string;
  bankName: string;
  bik: string;
  iban: string;
  kbe: string;
  knp: string;
  directorName: string;
  directorPosition: string;
  vatPayer: boolean;
  vatRatePercent: string;
  vatCertificate: string;
  invoicePrefix: string;
  defaultDueDays: string;
  defaultCurrency: InvoiceCurrency;
  defaultPurpose: string;
  defaultTerms: string;
};

function toForm(s: CompanySettings): Form {
  return {
    legalName: s.legalName,
    shortName: s.shortName,
    bin: s.bin,
    legalAddress: s.legalAddress,
    phone: s.phone,
    email: s.email,
    website: s.website,
    bankName: s.bankName,
    bik: s.bik,
    iban: s.iban,
    kbe: s.kbe,
    knp: s.knp,
    directorName: s.directorName,
    directorPosition: s.directorPosition,
    vatPayer: s.vatPayer,
    vatRatePercent: s.vatRateBp > 0 ? formatBp(s.vatRateBp) : "",
    vatCertificate: s.vatCertificate,
    invoicePrefix: s.invoicePrefix,
    defaultDueDays: String(s.defaultDueDays),
    defaultCurrency: s.defaultCurrency,
    defaultPurpose: s.defaultPurpose,
    defaultTerms: s.defaultTerms,
  };
}

type Props = { onUnauthorized: () => void };

export function CompanySettingsPanel({ onUnauthorized }: Props) {
  const [form, setForm] = useState<Form | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [loadError, setLoadError] = useState("");
  const [notMigrated, setNotMigrated] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<string[]>([]);
  const [saved, setSaved] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const { settings, missing: miss } = await invoiceApi.getCompany();
      setForm(toForm(settings));
      setMissing(miss);
      setNotMigrated(false);
      setLoadError("");
    } catch (err) {
      if (err instanceof InvoiceApiError) {
        if (err.status === 401) return onUnauthorized();
        if (err.status === 503 && err.code === "module_not_migrated") return setNotMigrated(true);
        return setLoadError(err.message);
      }
      setLoadError("Не удалось загрузить настройки");
    }
  }, [onUnauthorized]);

  useEffect(() => {
    void load();
  }, [load]);

  if (notMigrated) return <ModuleNotReady />;
  if (loadError) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border border-red-200 bg-red-50 px-4 py-4 text-sm text-red-800">
        <span>{loadError}</span>
        <button
          type="button"
          onClick={() => void load()}
          className="border border-red-300 bg-white px-3 py-1.5 text-xs font-medium text-red-900 hover:bg-red-100"
        >
          Повторить
        </button>
      </div>
    );
  }
  if (!form) return <p className="text-sm text-muted">Загрузка…</p>;

  const set = <K extends keyof Form>(key: K, value: Form[K]) => {
    setSaved("");
    setForm((prev) => (prev ? { ...prev, [key]: value } : prev));
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    setError("");
    setFieldErrors([]);
    setSaved("");

    let vatRateBp = 0;
    try {
      vatRateBp = form.vatRatePercent.trim() ? parsePercentToBp(form.vatRatePercent) : 0;
    } catch (err) {
      setError(err instanceof MoneyError ? err.message : "Некорректная ставка НДС");
      setFieldErrors(["vatRateBp"]);
      return;
    }
    const dueDays = Number(form.defaultDueDays);
    if (!Number.isInteger(dueDays)) {
      setError("Срок оплаты по умолчанию — целое число дней");
      setFieldErrors(["defaultDueDays"]);
      return;
    }
    if (form.phone.trim() && !validatePhoneLoose(form.phone)) {
      setError(getBusinessPhoneErrorMessage("ru"));
      setFieldErrors(["phone"]);
      return;
    }

    setSaving(true);
    try {
      const { settings, missing: miss } = await invoiceApi.saveCompany({
        legalName: form.legalName,
        shortName: form.shortName,
        bin: form.bin,
        legalAddress: form.legalAddress,
        phone: form.phone,
        email: form.email,
        website: form.website,
        bankName: form.bankName,
        bik: form.bik,
        iban: form.iban,
        kbe: form.kbe,
        knp: form.knp,
        directorName: form.directorName,
        directorPosition: form.directorPosition,
        vatPayer: form.vatPayer,
        vatRateBp,
        vatCertificate: form.vatCertificate,
        invoicePrefix: form.invoicePrefix,
        defaultDueDays: dueDays,
        defaultCurrency: form.defaultCurrency,
        defaultPurpose: form.defaultPurpose,
        defaultTerms: form.defaultTerms,
      });
      setForm(toForm(settings));
      setMissing(miss);
      setSaved("Реквизиты сохранены. Уже выставленные счета не изменяются.");
    } catch (err) {
      if (err instanceof InvoiceApiError) {
        if (err.status === 401) return onUnauthorized();
        setFieldErrors(err.fields ?? []);
        setError(err.message);
      } else {
        setError("Не удалось сохранить");
      }
    } finally {
      setSaving(false);
    }
  }

  const cls = (name: string) =>
    `${fieldControlClass} ${fieldErrors.includes(name) ? "border-red-400" : ""}`;

  return (
    <form onSubmit={submit} className="space-y-8">
      <div>
        <h2 className="font-display text-2xl text-navy">Реквизиты компании для счетов</h2>
        <p className="mt-1 text-sm text-muted">
          Эти данные печатаются в счетах на оплату в момент выставления. Изменение реквизитов не
          затрагивает уже выставленные счета. Вносите только достоверные данные: приложение
          ничего не подставляет само.
        </p>
      </div>

      {missing.length > 0 && (
        <p className="border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Для выставления счетов не заполнено:{" "}
          {missing.map((m) => COMPANY_FIELD_LABELS[m] ?? m).join(", ")}.
        </p>
      )}

      <fieldset className="space-y-4 border border-line bg-white p-5">
        <legend className="px-2 text-xs uppercase tracking-[0.15em] text-gold-dim">Организация</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Полное наименование">
            <input className={cls("legalName")} value={form.legalName} maxLength={200} onChange={(e) => set("legalName", e.target.value)} />
          </Field>
          <Field label="Краткое наименование">
            <input className={cls("shortName")} value={form.shortName} maxLength={120} onChange={(e) => set("shortName", e.target.value)} />
          </Field>
          <Field label="БИН/ИИН (12 цифр)">
            <input className={cls("bin")} inputMode="numeric" value={form.bin} maxLength={20} onChange={(e) => set("bin", e.target.value)} />
          </Field>
          <Field label="Юридический адрес">
            <input className={cls("legalAddress")} value={form.legalAddress} maxLength={300} onChange={(e) => set("legalAddress", e.target.value)} />
          </Field>
          <Field label="Телефон">
            <input
              className={cls("phone")}
              inputMode="tel"
              placeholder={KZ_PHONE_PLACEHOLDER}
              value={form.phone}
              maxLength={25}
              onChange={(e) => set("phone", e.target.value)}
            />
          </Field>
          <Field label="E-mail">
            <input className={cls("email")} type="email" value={form.email} maxLength={254} onChange={(e) => set("email", e.target.value)} />
          </Field>
          <Field label="Сайт">
            <input className={cls("website")} value={form.website} maxLength={120} onChange={(e) => set("website", e.target.value)} />
          </Field>
          <Field label="Руководитель (ФИО)">
            <input className={cls("directorName")} value={form.directorName} maxLength={120} onChange={(e) => set("directorName", e.target.value)} />
          </Field>
          <Field label="Должность руководителя">
            <input className={cls("directorPosition")} value={form.directorPosition} maxLength={120} onChange={(e) => set("directorPosition", e.target.value)} />
          </Field>
        </div>
      </fieldset>

      <fieldset className="space-y-4 border border-line bg-white p-5">
        <legend className="px-2 text-xs uppercase tracking-[0.15em] text-gold-dim">Банковские реквизиты</legend>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Банк">
            <input className={cls("bankName")} value={form.bankName} maxLength={150} onChange={(e) => set("bankName", e.target.value)} />
          </Field>
          <Field label="БИК (SWIFT)">
            <input className={cls("bik")} value={form.bik} maxLength={20} onChange={(e) => set("bik", e.target.value)} />
          </Field>
          <Field label="ИИК (IBAN)">
            <input className={cls("iban")} value={form.iban} maxLength={40} onChange={(e) => set("iban", e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <Field label="Кбе">
              <input className={cls("kbe")} inputMode="numeric" value={form.kbe} maxLength={4} onChange={(e) => set("kbe", e.target.value)} />
            </Field>
            <Field label="КНП (необязательно)">
              <input className={cls("knp")} inputMode="numeric" value={form.knp} maxLength={6} onChange={(e) => set("knp", e.target.value)} />
            </Field>
          </div>
        </div>
      </fieldset>

      <fieldset className="space-y-4 border border-line bg-white p-5">
        <legend className="px-2 text-xs uppercase tracking-[0.15em] text-gold-dim">НДС</legend>
        <label className="flex items-center gap-3 text-sm text-navy">
          <input
            type="checkbox"
            checked={form.vatPayer}
            onChange={(e) => set("vatPayer", e.target.checked)}
          />
          Компания является плательщиком НДС
        </label>
        {form.vatPayer && (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Ставка НДС, % (из действующего законодательства)">
              <input
                className={cls("vatRateBp")}
                inputMode="decimal"
                value={form.vatRatePercent}
                onChange={(e) => set("vatRatePercent", e.target.value)}
              />
            </Field>
            <Field label="Свидетельство о постановке на учёт по НДС">
              <input className={cls("vatCertificate")} value={form.vatCertificate} maxLength={120} onChange={(e) => set("vatCertificate", e.target.value)} />
            </Field>
          </div>
        )}
        <p className="text-xs text-muted">
          Ставка не зашита в программе: она берётся только отсюда и фиксируется в каждом счёте при
          выставлении.
        </p>
      </fieldset>

      <fieldset className="space-y-4 border border-line bg-white p-5">
        <legend className="px-2 text-xs uppercase tracking-[0.15em] text-gold-dim">Параметры счетов</legend>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field label="Префикс номера (A–Z, 0–9)">
            <input className={cls("invoicePrefix")} value={form.invoicePrefix} maxLength={8} onChange={(e) => set("invoicePrefix", e.target.value.toUpperCase())} />
          </Field>
          <Field label="Срок оплаты по умолчанию, дней">
            <input className={cls("defaultDueDays")} inputMode="numeric" value={form.defaultDueDays} onChange={(e) => set("defaultDueDays", e.target.value)} />
          </Field>
          <Field label="Валюта по умолчанию">
            <select
              className={cls("defaultCurrency")}
              value={form.defaultCurrency}
              onChange={(e) => isInvoiceCurrency(e.target.value) && set("defaultCurrency", e.target.value)}
            >
              <option value="KZT">KZT — тенге</option>
              <option value="USD">USD — доллар США</option>
              <option value="RUB">RUB — рубль</option>
            </select>
          </Field>
        </div>
        <p className="text-xs text-muted">
          Номер выглядит как <code>{form.invoicePrefix || "ПРЕФИКС"}-ГГГГ-0001</code>; год — по
          часовому поясу Asia/Almaty, нумерация начинается заново каждый год. Номер присваивается
          при выставлении, у черновиков номера нет.
        </p>
        <Field label="Назначение платежа по умолчанию">
          <input className={cls("defaultPurpose")} value={form.defaultPurpose} maxLength={300} onChange={(e) => set("defaultPurpose", e.target.value)} />
        </Field>
        <Field label="Условия оплаты по умолчанию">
          <textarea className={cls("defaultTerms")} rows={3} value={form.defaultTerms} maxLength={2000} onChange={(e) => set("defaultTerms", e.target.value)} />
        </Field>
      </fieldset>

      {error && (
        <p role="alert" className="border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </p>
      )}
      {saved && (
        <p role="status" className="border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {saved}
        </p>
      )}

      <button
        type="submit"
        disabled={saving}
        className="bg-navy px-6 py-3 text-sm text-white hover:bg-navy-soft disabled:opacity-50"
      >
        {saving ? "Сохранение…" : "Сохранить реквизиты"}
      </button>
    </form>
  );
}
