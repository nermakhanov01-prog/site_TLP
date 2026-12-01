"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
import {
  formatErrorWithRequestId,
  localizedStatusMessage,
  parseApiErrorResponse,
  parseNetworkError,
} from "@/lib/api/client";
import {
  buildSavedOrderTelegramUrl,
  buildSavedOrderWhatsAppUrl,
  type CartLine,
} from "@/lib/cart-order";
import { sumMonetaryLines } from "@/lib/currency";
import { Dictionary } from "@/lib/i18n";
import { generateSecureId } from "@/lib/id";
import { MAX_CUSTOMER_NAME_LENGTH } from "@/lib/order-limits";
import type { Order, OrderChannel } from "@/lib/orders";
import { isValidKzPhone } from "@/lib/phone";
import { formatPrice, type Product } from "@/lib/product-utils";
import type { Locale } from "@/lib/site";

type Props = {
  open: boolean;
  channel: OrderChannel;
  items: CartLine[];
  locale: Locale;
  dict: Dictionary;
  onClose: () => void;
  onOrderSaved?: () => void;
  onSuccess?: () => void;
};

function makeIdempotencyKey() {
  return generateSecureId("ord-");
}

function linesDiffer(prev: CartLine[], next: CartLine[]): boolean {
  if (prev.length !== next.length) return true;
  for (let i = 0; i < prev.length; i += 1) {
    if (
      prev[i].product.id !== next[i].product.id ||
      prev[i].product.price !== next[i].product.price ||
      prev[i].product.currency !== next[i].product.currency ||
      prev[i].qty !== next[i].qty
    ) {
      return true;
    }
  }
  return false;
}

export function CheckoutModal({
  open,
  channel,
  items,
  locale,
  dict,
  onClose,
  onOrderSaved,
  onSuccess,
}: Props) {
  const { refreshCatalog } = useCart();
  const [snapshot, setSnapshot] = useState<CartLine[]>(items);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [status, setStatus] = useState<
    | "idle"
    | "loading"
    | "error"
    | "phone"
    | "rate_limited"
    | "conflict"
    | "unavailable"
    | "success"
  >("idle");
  const [priceCheckState, setPriceCheckState] = useState<
    "checking" | "verified" | "unverified"
  >("checking");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [retryCountdown, setRetryCountdown] = useState(0);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());
  const submittingRef = useRef(false);
  const snapshotRef = useRef<CartLine[]>(snapshot);
  snapshotRef.current = snapshot;

  const verifyPricesWithServer = useCallback(async (): Promise<
    "unchanged" | "updated" | "empty" | "failed"
  > => {
    setPriceCheckState("checking");
    const syncResult = await refreshCatalog();
    if (!syncResult.ok) {
      setPriceCheckState("unverified");
      return "failed";
    }

    const catalog: Product[] = syncResult.catalog;
    const byId = new Map(catalog.map((p) => [p.id, p]));
    const currentLines = snapshotRef.current;
    const nextLines = currentLines
      .map((line): CartLine | null => {
        const fresh = byId.get(line.product.id);
        if (!fresh || !fresh.active) return null;
        return {
          product: {
            id: fresh.id,
            title: fresh.title,
            price: fresh.price,
            currency: fresh.currency,
          },
          qty: line.qty,
        };
      })
      .filter((line): line is CartLine => Boolean(line));

    setPriceCheckState("verified");

    if (nextLines.length === 0) {
      setSnapshot([]);
      setStatus("unavailable");
      return "empty";
    }

    if (linesDiffer(currentLines, nextLines)) {
      setSnapshot(nextLines);
      idempotencyKeyRef.current = makeIdempotencyKey();
      setStatus("conflict");
      return "updated";
    }

    return "unchanged";
  }, [refreshCatalog]);

  // Verify live catalog prices on server immediately when modal opens
  useEffect(() => {
    if (!open) return;
    void verifyPricesWithServer();
  }, [open, verifyPricesWithServer]);

  useEffect(() => {
    if (retryCountdown <= 0) return;
    const timer = window.setInterval(() => {
      setRetryCountdown((prev) => (prev <= 1 ? 0 : prev - 1));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [retryCountdown]);

  function handleClose() {
    if (status === "success") onSuccess?.();
    onClose();
  }

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key !== "Escape") return;
      if (status === "success") onSuccess?.();
      onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, status, onClose, onSuccess]);

  if (!open || (snapshot.length === 0 && status !== "unavailable")) return null;

  const summary = sumMonetaryLines(
    snapshot.map((item) => ({
      price: item.product.price,
      qty: item.qty,
      currency: item.product.currency,
    }))
  );

  function showError(text: string) {
    setErrorText(text);
    setStatus("error");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current || retryCountdown > 0) return;

    const customer = { name: name.trim(), phone: phone.trim() };

    if (!customer.name) {
      setErrorText(dict.form.nameRequired);
      setStatus("phone");
      return;
    }

    if (!isValidKzPhone(customer.phone)) {
      setErrorText(dict.cart.checkoutPhoneError);
      setStatus("phone");
      return;
    }

    submittingRef.current = true;
    setStatus("loading");
    setErrorText(null);
    setFallbackUrl(null);

    try {
      // Mandatory server-side price verification before submitting an order
      const verified = await verifyPricesWithServer();
      if (verified === "failed") {
        showError(
          locale === "kk"
            ? "Тапсырыс алдында серверден өзекті бағаларды тексеру мүмкін болмады. Қайта көріңіз."
            : "Не удалось проверить актуальную стоимость на сервере перед оформлением заказа. Повторите попытку."
        );
        return;
      }
      if (verified === "empty" || verified === "updated") {
        // User must inspect updated prices or unavailability before confirming
        return;
      }

      const verifiedLines = snapshotRef.current;
      const verifiedSummary = sumMonetaryLines(
        verifiedLines.map((item) => ({
          price: item.product.price,
          qty: item.qty,
          currency: item.product.currency,
        }))
      );

      const res = await fetch("/api/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current,
        },
        body: JSON.stringify({
          customerName: customer.name,
          customerPhone: customer.phone,
          channel,
          locale,
          idempotencyKey: idempotencyKeyRef.current,
          expectedTotal: verifiedSummary.total,
          expectedCurrency: verifiedSummary.currency,
          items: verifiedLines.map((item) => ({
            productId: item.product.id,
            qty: item.qty,
          })),
        }),
      });

      if (res.status === 409) {
        const recheck = await verifyPricesWithServer();
        if (recheck === "failed") {
          showError(dict.form.error);
        } else if (recheck === "empty") {
          setStatus("unavailable");
        } else {
          setStatus("conflict");
        }
        return;
      }

      if (res.status === 429) {
        const parsed = await parseApiErrorResponse(res, locale);
        setRetryCountdown(parsed.retryAfterSec ?? 60);
        setErrorText(parsed.message);
        setStatus("rate_limited");
        return;
      }

      if (res.status === 400) {
        const parsed = await parseApiErrorResponse(res, locale);
        if (parsed.code === "invalid_fields" || parsed.code === "invalid_customer") {
          setErrorText(
            parsed.fieldErrors?.customerPhone ||
              parsed.fieldErrors?.customerName ||
              dict.cart.checkoutPhoneError
          );
          setStatus("phone");
        } else if (parsed.code === "mixed_currency") {
          showError(dict.cart.mixedCurrency);
        } else if (parsed.code === "too_many_items") {
          showError(dict.cart.limitReached);
        } else {
          showError(formatErrorWithRequestId(parsed));
        }
        return;
      }

      if (!res.ok) {
        const parsed = await parseApiErrorResponse(res, locale);
        showError(formatErrorWithRequestId(parsed));
        return;
      }

      const order = (await res.json()) as Order;
      const url =
        channel === "telegram"
          ? buildSavedOrderTelegramUrl(order, locale)
          : buildSavedOrderWhatsAppUrl(order, locale);

      setOrderId(order.id);
      setFallbackUrl(url);
      setStatus("success");
      onOrderSaved?.();
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      showError(parseNetworkError(err, locale).message);
    } finally {
      submittingRef.current = false;
    }
  }

  const channelLabel =
    channel === "telegram"
      ? dict.cart.checkoutTelegram
      : dict.cart.checkoutWhatsapp;

  const conflictMessage =
    locale === "kk"
      ? "Қызмет құрамы немесе бағасы жаңартылды. Жаңа соманы тексеріп, тапсырысты қайта растаңыз."
      : "Состав или стоимость услуг обновились. Проверьте актуальную сумму и подтвердите заказ ещё раз.";

  const unverifiedPricesMessage =
    locale === "kk"
      ? "Серверден өзекті бағаларды тексеру мүмкін болмады. Тапсырыс рәсімдеу алдында тексеруді қайталаңыз."
      : "Не удалось проверить актуальные цены на сервере. Повторите проверку перед оформлением заказа.";

  const rateLimitMessage =
    retryCountdown > 0
      ? localizedStatusMessage(429, locale, retryCountdown)
      : errorText || dict.cart.rateLimited;

  return (
    <div className="fixed inset-0 z-[100] flex items-end justify-center p-4 sm:items-center">
      <button
        type="button"
        aria-label={dict.cart.close}
        className="absolute inset-0 bg-navy/50"
        onClick={handleClose}
      />
      <div className="relative z-10 w-full max-w-md border border-line bg-paper p-6 shadow-2xl md:p-8">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-3xl text-navy">
              {status === "success"
                ? dict.cart.successTitle
                : dict.cart.checkoutTitle}
            </h2>
            <p className="mt-2 text-sm text-muted">
              {status === "success"
                ? dict.cart.successText
                : dict.cart.checkoutHint}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            className="text-sm text-muted hover:text-navy"
          >
            {dict.cart.close}
          </button>
        </div>

        {status === "success" ? (
          <div className="mt-6 space-y-4">
            {orderId && (
              <p className="text-sm text-navy">
                № {orderId.replace(/^o/, "")}
              </p>
            )}
            {fallbackUrl && (
              <Button
                href={fallbackUrl}
                target="_blank"
                rel="noopener noreferrer"
                fullWidth
              >
                {dict.cart.successOpen}
              </Button>
            )}
          </div>
        ) : status === "unavailable" ? (
          <div className="mt-6 space-y-4">
            <p className="text-sm text-amber-900">{dict.cart.unavailable}</p>
            <Button type="button" fullWidth onClick={handleClose}>
              {dict.cart.close}
            </Button>
          </div>
        ) : (
          <form onSubmit={onSubmit}>
            <div className="mt-6 border border-line bg-white p-4">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs uppercase tracking-[0.15em] text-muted">
                  {dict.cart.checkoutSummary}
                </p>
                {priceCheckState === "checking" && (
                  <span className="text-[11px] text-muted">
                    {locale === "kk" ? "Баға тексерілуде…" : "Проверка цен…"}
                  </span>
                )}
              </div>
              <ul className="mt-3 space-y-2">
                {snapshot.map((item) => (
                  <li
                    key={item.product.id}
                    className="flex items-start justify-between gap-3 text-sm"
                  >
                    <span className="text-navy">
                      {item.product.title} × {item.qty}
                    </span>
                    <span className="shrink-0 text-muted">
                      {formatPrice(
                        item.product.price * item.qty,
                        item.product.currency
                      )}
                    </span>
                  </li>
                ))}
              </ul>
              <p className="mt-3 border-t border-line pt-3 text-right font-display text-xl text-navy">
                {formatPrice(summary.total, summary.currency)}
              </p>
            </div>

            {priceCheckState === "unverified" && (
              <div
                role="alert"
                className="mt-4 border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-950"
              >
                <p>{unverifiedPricesMessage}</p>
                <button
                  type="button"
                  onClick={() => void verifyPricesWithServer()}
                  className="mt-1.5 font-medium underline"
                >
                  {locale === "kk" ? "Қайта тексеру" : "Повторить проверку"}
                </button>
              </div>
            )}

            <div className="mt-6 space-y-4">
              <Field label={dict.cart.checkoutName}>
                <input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  required
                  autoFocus
                  maxLength={MAX_CUSTOMER_NAME_LENGTH}
                  autoComplete="name"
                  className={`${fieldControlClass} bg-white`}
                />
              </Field>
              <Field label={dict.cart.checkoutPhone}>
                <input
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  required
                  maxLength={32}
                  inputMode="tel"
                  autoComplete="tel"
                  placeholder={dict.form.phonePlaceholder}
                  className={`${fieldControlClass} bg-white`}
                />
              </Field>
            </div>

            {status === "phone" && (
              <p role="alert" className="mt-4 text-sm text-red-700">
                {errorText || dict.cart.checkoutPhoneError}
              </p>
            )}
            {status === "conflict" && (
              <p
                role="alert"
                className="mt-4 border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                {conflictMessage}
              </p>
            )}
            {status === "rate_limited" && (
              <p
                role="alert"
                className="mt-4 border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"
              >
                {rateLimitMessage}
              </p>
            )}
            {status === "error" && (
              <p role="alert" className="mt-4 text-sm text-red-700">
                {errorText ?? dict.form.error}
              </p>
            )}

            <Button
              type="submit"
              fullWidth
              className="mt-6"
              disabled={
                status === "loading" ||
                priceCheckState === "checking" ||
                retryCountdown > 0
              }
            >
              {status === "loading" || priceCheckState === "checking"
                ? "..."
                : retryCountdown > 0
                  ? locale === "kk"
                    ? `Қайталау (${retryCountdown} с)`
                    : `Повторить (${retryCountdown} с)`
                  : channelLabel}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
