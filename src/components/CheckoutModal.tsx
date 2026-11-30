"use client";

import { FormEvent, useEffect, useRef, useState } from "react";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import { Field, fieldControlClass } from "@/components/ui/Field";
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
    "idle" | "loading" | "error" | "phone" | "conflict" | "unavailable" | "success"
  >("idle");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [orderId, setOrderId] = useState<string | null>(null);
  const idempotencyKeyRef = useRef<string>(makeIdempotencyKey());
  const submittingRef = useRef(false);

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

  async function syncSnapshotWithServer(): Promise<"ok" | "empty" | "failed"> {
    try {
      await refreshCatalog();
      const res = await fetch("/api/products", { cache: "no-store" });
      if (!res.ok) return "failed";
      const catalog = (await res.json()) as Product[];
      const byId = new Map(catalog.map((p) => [p.id, p]));
      const nextLines = snapshot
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

      setSnapshot(nextLines);
      // Issue a fresh idempotency key so the customer can confirm the updated snapshot
      idempotencyKeyRef.current = makeIdempotencyKey();
      return nextLines.length > 0 ? "ok" : "empty";
    } catch {
      return "failed";
    }
  }

  function showError(text: string) {
    setErrorText(text);
    setStatus("error");
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (submittingRef.current) return;

    const customer = { name: name.trim(), phone: phone.trim() };

    if (!customer.name || !isValidKzPhone(customer.phone)) {
      setStatus("phone");
      return;
    }

    submittingRef.current = true;
    setStatus("loading");
    setErrorText(null);
    setFallbackUrl(null);

    try {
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
          idempotencyKey: idempotencyKeyRef.current,
          expectedTotal: summary.total,
          expectedCurrency: summary.currency,
          items: snapshot.map((item) => ({
            productId: item.product.id,
            qty: item.qty,
          })),
        }),
      });

      if (res.status === 409) {
        const sync = await syncSnapshotWithServer();
        if (sync === "failed") showError(dict.form.error);
        else setStatus(sync === "empty" ? "unavailable" : "conflict");
        return;
      }

      if (res.status === 429) {
        showError(dict.cart.rateLimited);
        return;
      }

      if (res.status === 400) {
        const { error } = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (error === "invalid_fields" || error === "invalid_customer") {
          setStatus("phone");
        } else if (error === "mixed_currency") {
          showError(dict.cart.mixedCurrency);
        } else if (error === "too_many_items") {
          showError(dict.cart.limitReached);
        } else {
          showError(dict.form.error);
        }
        return;
      }

      if (!res.ok) throw new Error("fail");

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
    } catch {
      showError(dict.form.error);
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
              <p className="text-xs uppercase tracking-[0.15em] text-muted">
                {dict.cart.checkoutSummary}
              </p>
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
                  placeholder="+7 7XX XXX XX XX"
                  className={`${fieldControlClass} bg-white`}
                />
              </Field>
            </div>

            {status === "phone" && (
              <p className="mt-4 text-sm text-red-700">
                {dict.cart.checkoutPhoneError}
              </p>
            )}
            {status === "conflict" && (
              <p className="mt-4 border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                {conflictMessage}
              </p>
            )}
            {status === "error" && (
              <p className="mt-4 text-sm text-red-700">
                {errorText ?? dict.form.error}
              </p>
            )}

            <Button
              type="submit"
              fullWidth
              className="mt-6"
              disabled={status === "loading"}
            >
              {status === "loading" ? "..." : channelLabel}
            </Button>
          </form>
        )}
      </div>
    </div>
  );
}
