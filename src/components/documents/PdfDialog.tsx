"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
import { getPdfDictionary } from "@/core/pdf/dictionary";
import { MAX_COMMENT_CHARS, MAX_CUSTOMER_NAME_CHARS } from "@/core/pdf/limits";
import {
  PDF_TEMPLATE_CATALOG,
  type PdfGenerateRequest,
  type PdfLocale,
  type PdfOptionFlag,
  type PdfOrientation,
  type PdfTemplateId,
} from "@/core/pdf/types";
import { PdfDownloadButton } from "./PdfDownloadButton";
import { PdfPreview } from "./PdfPreview";
import { usePdfDocument } from "./usePdfDocument";

export type PdfDialogSource = PdfGenerateRequest["source"];

const FOCUSABLE_SELECTOR = [
  "button:not([disabled])",
  "a[href]",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

type Props = {
  open: boolean;
  templateId: PdfTemplateId;
  source: PdfDialogSource;
  initialCustomerName?: string;
  initialLocale?: PdfLocale;
  onClose: () => void;
  onUnauthorized?: () => void;
};

export function PdfDialog({
  open,
  templateId,
  source,
  initialCustomerName = "",
  initialLocale = "ru",
  onClose,
  onUnauthorized,
}: Props) {
  const meta = PDF_TEMPLATE_CATALOG[templateId];
  const hasOption = (flag: PdfOptionFlag) => meta.supportedOptions.includes(flag);

  const [locale, setLocale] = useState<PdfLocale>(initialLocale);
  const [showLogo, setShowLogo] = useState(true);
  const [showPrices, setShowPrices] = useState(true);
  const [showTotal, setShowTotal] = useState(true);
  const [showCustomer, setShowCustomer] = useState(
    templateId !== "orders_summary"
  );
  const [showCustomerPhone, setShowCustomerPhone] = useState(
    templateId === "lead_brief"
  );
  const [showStatus, setShowStatus] = useState(true);
  const [showDescriptions, setShowDescriptions] = useState(true);
  const [showIncludes, setShowIncludes] = useState(true);
  const [groupByType, setGroupByType] = useState(true);
  const [customerName, setCustomerName] = useState(initialCustomerName);
  const [comment, setComment] = useState("");
  const [orientation, setOrientation] = useState<PdfOrientation>(
    meta.defaultOrientation
  );
  const [shareSupported, setShareSupported] = useState(false);

  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dict = getPdfDictionary(locale);
  const ui = dict.ui;

  const {
    loading,
    printing,
    error,
    printFeedback,
    artifact,
    ensurePdf,
    download,
    print,
    share,
    canShareFiles,
    revoke,
  } = usePdfDocument({ locale, onUnauthorized });

  useEffect(() => {
    setShareSupported(canShareFiles());
  }, [canShareFiles]);

  // Keep the latest onClose in a ref. Callers pass inline arrow functions, so depending on
  // onClose directly would re-run the effect on every parent render (e.g. the 25s admin poll)
  // and steal focus from whatever the user is typing into.
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!open) return;

    const previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    closeBtnRef.current?.focus();

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        revoke();
        onCloseRef.current();
        return;
      }
      if (e.key !== "Tab") return;

      // Focus trap: keep Tab / Shift+Tab inside the modal.
      const root = dialogRef.current;
      if (!root) return;
      const focusables = Array.from(
        root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)
      ).filter((el) => !el.hasAttribute("disabled") && el.getClientRects().length > 0);
      if (focusables.length === 0) {
        e.preventDefault();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement;
      const insideDialog = active instanceof Node && root.contains(active);

      if (e.shiftKey) {
        if (!insideDialog || active === first) {
          e.preventDefault();
          last.focus();
        }
      } else if (!insideDialog || active === last) {
        e.preventDefault();
        first.focus();
      }
    }

    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKeyDown);
      // Return focus to the control that opened the dialog.
      if (previouslyFocused && previouslyFocused.isConnected) {
        previouslyFocused.focus();
      }
    };
  }, [open, revoke]);

  const requestPayload = useMemo((): PdfGenerateRequest => {
    const common = {
      locale,
      showLogo,
      comment: comment.trim(),
      orientation,
    };

    switch (templateId) {
      case "order":
        return {
          templateId: "order",
          source: source as Extract<PdfDialogSource, { type: "order" }>,
          options: {
            ...common,
            showPrices,
            showTotal: showPrices ? showTotal : false,
            showCustomer,
            showCustomerPhone,
            showStatus,
          },
        };
      case "quote":
        return {
          templateId: "quote",
          source: source as Extract<PdfDialogSource, { type: "products" }>,
          options: {
            ...common,
            showPrices,
            showTotal: showPrices ? showTotal : false,
            showDescriptions,
            showIncludes,
            customerName: customerName.trim(),
          },
        };
      case "price_list":
        return {
          templateId: "price_list",
          source: source as Extract<PdfDialogSource, { type: "catalog" }>,
          options: {
            ...common,
            showPrices,
            showDescriptions,
            groupByType,
          },
        };
      case "lead_brief":
        return {
          templateId: "lead_brief",
          source: source as Extract<PdfDialogSource, { type: "lead" }>,
          options: {
            ...common,
            showCustomer,
            showCustomerPhone,
          },
        };
      case "invoice":
        return {
          templateId: "invoice",
          source: source as Extract<PdfDialogSource, { type: "invoice" }>,
          options: { locale, showLogo },
        };
      case "orders_summary":
        return {
          templateId: "orders_summary",
          source: source as Extract<PdfDialogSource, { type: "orders" }>,
          options: {
            ...common,
            showPrices,
            showTotal: showPrices ? showTotal : false,
            showCustomer,
            showStatus,
          },
        };
    }
  }, [
    templateId,
    source,
    locale,
    showLogo,
    showPrices,
    showTotal,
    showCustomer,
    showCustomerPhone,
    showStatus,
    showDescriptions,
    showIncludes,
    groupByType,
    customerName,
    comment,
    orientation,
  ]);

  const currentKey = useMemo(
    () => JSON.stringify(requestPayload),
    [requestPayload]
  );
  const previewOutdated = Boolean(artifact && artifact.key !== currentKey);

  if (!open) return null;

  function handleClose() {
    revoke();
    onClose();
  }

  return (
    <div
      ref={dialogRef}
      data-pdf-dialog
      className="fixed inset-0 z-[100] flex items-end justify-center p-2 sm:items-center sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-dialog-title"
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={ui.closeButton}
        className="absolute inset-0 bg-navy/60 backdrop-blur-[1px]"
        onClick={handleClose}
      />

      <div className="relative z-10 flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden border border-line bg-paper shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-line bg-navy px-5 py-4 text-white md:px-7">
          <div>
            <p className="text-[11px] uppercase tracking-[0.2em] text-gold">
              {meta.title[locale]}
            </p>
            <h2
              id="pdf-dialog-title"
              className="mt-1 font-display text-2xl text-white md:text-3xl"
            >
              {ui.dialogTitle}
            </h2>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            onClick={handleClose}
            className="border border-white/20 px-3 py-1.5 text-xs text-white/85 transition hover:border-gold hover:text-gold"
          >
            {ui.closeButton}
          </button>
        </div>

        {/* Body */}
        <div className="grid flex-1 gap-6 overflow-y-auto p-5 lg:grid-cols-[0.95fr_1.15fr] md:p-7">
          {/* Controls Column */}
          <div className="space-y-5">
            <div className="border border-line bg-white p-4">
              <p className="text-[11px] uppercase tracking-[0.15em] text-muted">
                {ui.templateLabel}
              </p>
              <p className="mt-1 font-display text-xl text-navy">
                {meta.title[locale]}
              </p>
              <p className="mt-1 text-xs text-muted">{meta.subtitle[locale]}</p>
            </div>

            {/* Language + Orientation */}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={ui.languageLabel}>
                <select
                  value={locale}
                  onChange={(e) =>
                    setLocale(e.target.value === "kk" ? "kk" : "ru")
                  }
                  className={`${fieldControlClass} bg-white`}
                >
                  <option value="ru">{ui.languageRu}</option>
                  <option value="kk">{ui.languageKk}</option>
                </select>
              </Field>

              {hasOption("orientation") && (
                <Field label={ui.orientationLabel}>
                  <select
                    value={orientation}
                    onChange={(e) =>
                      setOrientation(
                        e.target.value === "landscape"
                          ? "landscape"
                          : "portrait"
                      )
                    }
                    className={`${fieldControlClass} bg-white`}
                  >
                    <option value="portrait">{ui.orientationPortrait}</option>
                    <option value="landscape">{ui.orientationLandscape}</option>
                  </select>
                </Field>
              )}
            </div>

            {locale === "kk" && meta.catalogLanguageNotice && (
              <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-900">
                {ui.kkCatalogNotice}
              </p>
            )}

            {(meta.privacyWarning || showCustomerPhone) && (
              <p className="border border-red-200 bg-red-50 px-3 py-2 text-xs leading-relaxed text-red-800">
                {ui.privacyNotice}
              </p>
            )}

            {/* Toggle Settings */}
            <div className="border border-line bg-white p-4">
              <p className="mb-3 text-xs uppercase tracking-[0.15em] text-muted">
                {ui.settingsLabel}
              </p>
              <div className="space-y-2.5 text-sm text-navy">
                {hasOption("showLogo") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showLogo}
                      onChange={(e) => setShowLogo(e.target.checked)}
                    />
                    <span>{ui.optShowLogo}</span>
                  </label>
                )}

                {hasOption("showPrices") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showPrices}
                      onChange={(e) => {
                        const checked = e.target.checked;
                        setShowPrices(checked);
                        if (!checked) setShowTotal(false);
                      }}
                    />
                    <span>{ui.optShowPrices}</span>
                  </label>
                )}

                {hasOption("showTotal") && (
                  <label
                    className={`flex items-center gap-2.5 ${
                      showPrices
                        ? "cursor-pointer"
                        : "cursor-not-allowed opacity-50"
                    }`}
                  >
                    <input
                      type="checkbox"
                      checked={showPrices && showTotal}
                      disabled={!showPrices}
                      onChange={(e) => setShowTotal(e.target.checked)}
                    />
                    <span>{ui.optShowTotal}</span>
                  </label>
                )}

                {hasOption("showCustomer") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showCustomer}
                      onChange={(e) => setShowCustomer(e.target.checked)}
                    />
                    <span>{ui.optShowCustomer}</span>
                  </label>
                )}

                {hasOption("showCustomerPhone") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showCustomerPhone}
                      onChange={(e) => setShowCustomerPhone(e.target.checked)}
                    />
                    <span>{ui.optShowCustomerPhone}</span>
                  </label>
                )}

                {hasOption("showStatus") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showStatus}
                      onChange={(e) => setShowStatus(e.target.checked)}
                    />
                    <span>{ui.optShowStatus}</span>
                  </label>
                )}

                {hasOption("showDescriptions") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showDescriptions}
                      onChange={(e) => setShowDescriptions(e.target.checked)}
                    />
                    <span>{ui.optShowDescriptions}</span>
                  </label>
                )}

                {hasOption("showIncludes") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={showIncludes}
                      onChange={(e) => setShowIncludes(e.target.checked)}
                    />
                    <span>{ui.optShowIncludes}</span>
                  </label>
                )}

                {hasOption("groupByType") && (
                  <label className="flex cursor-pointer items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={groupByType}
                      onChange={(e) => setGroupByType(e.target.checked)}
                    />
                    <span>{ui.optGroupByType}</span>
                  </label>
                )}
              </div>
            </div>

            {hasOption("customerName") && (
              <Field label={ui.customerNameLabel}>
                <input
                  value={customerName}
                  maxLength={MAX_CUSTOMER_NAME_CHARS}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder={ui.customerNamePlaceholder}
                  className={`${fieldControlClass} bg-white`}
                />
              </Field>
            )}

            {hasOption("comment") && (
              <div>
                <Field label={ui.commentLabel}>
                  <textarea
                    value={comment}
                    maxLength={MAX_COMMENT_CHARS}
                    rows={3}
                    onChange={(e) => setComment(e.target.value)}
                    placeholder={ui.commentPlaceholder}
                    className={`${fieldControlClass} resize-none bg-white`}
                  />
                </Field>
                <p className="mt-1 text-right text-[11px] text-muted">
                  {comment.length} / {MAX_COMMENT_CHARS}
                </p>
              </div>
            )}

            {error && (
              <p
                role="alert"
                className="border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
              >
                {error}
              </p>
            )}

            {printFeedback && (
              <div
                role={printFeedback.status === "dialog_opened" ? "status" : "alert"}
                className={`border px-3 py-2.5 text-xs leading-relaxed ${
                  printFeedback.status === "dialog_opened"
                    ? "border-sky-200 bg-sky-50 text-sky-900"
                    : "border-amber-300 bg-amber-50 text-amber-950"
                }`}
              >
                <p>{printFeedback.message}</p>
                {printFeedback.status !== "dialog_opened" &&
                  printFeedback.fallbackUrl && (
                    <div className="mt-2 flex flex-wrap gap-2">
                      <a
                        href={printFeedback.fallbackUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="border border-amber-400 bg-white px-2.5 py-1 text-xs font-medium text-navy hover:border-navy"
                      >
                        {ui.openNewTabButton}
                      </a>
                      <button
                        type="button"
                        onClick={() => void download(requestPayload)}
                        className="bg-navy px-2.5 py-1 text-xs text-white"
                      >
                        {ui.downloadButton}
                      </button>
                    </div>
                  )}
              </div>
            )}
          </div>

          {/* Preview Column */}
          <div>
            <PdfPreview
              artifact={artifact}
              outdated={previewOutdated}
              loading={loading}
              locale={locale}
              onDownload={() => void download(requestPayload)}
            />
          </div>
        </div>

        {/* Footer Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-white px-5 py-4 md:px-7">
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={loading}
              onClick={() => void ensurePdf(requestPayload)}
            >
              {loading
                ? ui.generating
                : previewOutdated
                  ? ui.refreshPreviewButton
                  : ui.previewButton}
            </Button>

            <PdfDownloadButton
              label={ui.downloadButton}
              loadingLabel={ui.generating}
              loading={loading}
              onClick={() => void download(requestPayload)}
            />

            <Button
              type="button"
              variant="outline"
              disabled={loading || printing}
              onClick={() => void print(requestPayload)}
            >
              {printing ? ui.generating : ui.printButton}
            </Button>

            {shareSupported && (
              <Button
                type="button"
                variant="outline"
                disabled={loading}
                onClick={() => void share(requestPayload)}
              >
                {ui.shareButton}
              </Button>
            )}
          </div>

          <Button type="button" variant="ghost" onClick={handleClose}>
            {ui.closeButton}
          </Button>
        </div>
      </div>
    </div>
  );
}
