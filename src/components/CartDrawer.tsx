"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckoutModal } from "@/components/CheckoutModal";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import type { CartLine } from "@/lib/cart-order";
import { Dictionary } from "@/lib/i18n";
import type { OrderChannel } from "@/lib/orders";
import { formatPrice } from "@/lib/product-utils";
import { Locale } from "@/lib/site";
import clsx from "clsx";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

export function CartDrawer({ locale, dict }: Props) {
  const {
    items,
    open,
    setOpen,
    setQty,
    removeItem,
    total,
    totalCurrency,
    mixedCurrency,
    clear,
    unavailableNotice,
    clearUnavailableNotice,
    limitNotice,
    clearLimitNotice,
    catalogStatus,
    refreshCatalog,
  } = useCart();
  const [checkoutChannel, setCheckoutChannel] = useState<OrderChannel | null>(
    null
  );
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    if (open) setMounted(true);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(e: KeyboardEvent) {
      // CheckoutModal handles Escape while it is open.
      if (e.key === "Escape" && checkoutChannel === null) setOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, setOpen, checkoutChannel]);

  if (!mounted && !open) return null;

  const currency = totalCurrency;
  const lines: CartLine[] = items.map((item) => ({
    product: {
      id: item.id,
      title: item.title,
      price: item.price,
      currency: item.currency,
    },
    qty: item.qty,
  }));

  return (
    <>
      <div
        className={clsx(
          "fixed inset-0 z-[80]",
          !open && "pointer-events-none"
        )}
        aria-hidden={!open}
      >
        <button
          type="button"
          aria-label="Close cart"
          className={clsx(
            "absolute inset-0 bg-navy/50 drawer-backdrop",
            open && "drawer-backdrop-open"
          )}
          onClick={() => setOpen(false)}
          tabIndex={open ? 0 : -1}
        />
        <aside
          className={clsx(
            "absolute right-0 top-0 flex h-full w-full max-w-md flex-col bg-paper shadow-2xl drawer-panel",
            open && "drawer-panel-open"
          )}
          onTransitionEnd={() => {
            if (!open) setMounted(false);
          }}
        >
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <h2 className="font-display text-2xl text-navy">{dict.cart.title}</h2>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="text-sm text-muted transition hover:text-navy"
            >
              {dict.cart.close}
            </button>
          </div>

          <div className="flex-1 overflow-y-auto px-5 py-4">
            {catalogStatus === "stale" && items.length > 0 && (
              <div
                role="alert"
                className="mb-4 border border-amber-300 bg-amber-50 px-3 py-2.5 text-xs text-amber-950"
              >
                <p>
                  {locale === "kk"
                    ? "Каталогқа қосылу мүмкін болмады — көрсетілген бағалар мен қолжетімділік тексерілмеген."
                    : "Не удалось связаться с каталогом — актуальность указанных цен и доступность услуг не проверены."}
                </p>
                <button
                  type="button"
                  onClick={() => void refreshCatalog()}
                  className="mt-1.5 font-medium underline"
                >
                  {locale === "kk" ? "Бағаларды тексеру" : "Проверить цены"}
                </button>
              </div>
            )}
            {unavailableNotice && (
              <p className="mb-4 border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {dict.cart.unavailable}
                <button
                  type="button"
                  onClick={clearUnavailableNotice}
                  className="ml-2 underline"
                >
                  OK
                </button>
              </p>
            )}
            {limitNotice && (
              <p className="mb-4 border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {dict.cart.limitReached}
                <button
                  type="button"
                  onClick={clearLimitNotice}
                  className="ml-2 underline"
                >
                  OK
                </button>
              </p>
            )}
            {mixedCurrency && (
              <p className="mb-4 border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
                {dict.cart.mixedCurrency}
              </p>
            )}
            {items.length === 0 ? (
              <div className="py-10 text-center">
                <p className="text-muted">{dict.cart.empty}</p>
                <Link
                  href={`/${locale}/shop`}
                  onClick={() => setOpen(false)}
                  className="mt-4 inline-block text-sm text-navy underline decoration-gold/60 underline-offset-4"
                >
                  {dict.nav.shop}
                </Link>
              </div>
            ) : (
              <ul className="space-y-4">
                {items.map((item) => (
                  <li key={item.id} className="border border-line bg-white p-4">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <p className="font-display text-lg text-navy">
                          {item.title}
                        </p>
                        <p className="mt-1 text-sm text-muted">
                          {formatPrice(item.price, item.currency)}
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        className="text-xs text-muted hover:text-red-700"
                      >
                        {dict.cart.remove}
                      </button>
                    </div>
                    <div className="mt-4 flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setQty(item.id, item.qty - 1)}
                        className="h-8 w-8 border border-line text-navy transition hover:border-gold"
                      >
                        −
                      </button>
                      <span className="min-w-6 text-center text-sm">
                        {item.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setQty(item.id, item.qty + 1)}
                        className="h-8 w-8 border border-line text-navy transition hover:border-gold"
                      >
                        +
                      </button>
                      <p className="ml-auto text-sm text-navy">
                        {formatPrice(item.price * item.qty, item.currency)}
                      </p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {items.length > 0 && (
            <div className="border-t border-line px-5 py-5">
              <div className="mb-4 flex items-center justify-between">
                <span className="text-sm text-muted">{dict.cart.total}</span>
                <span className="font-display text-2xl text-navy">
                  {formatPrice(total, currency)}
                </span>
              </div>
              <div className="flex flex-col gap-2">
                <Button
                  type="button"
                  fullWidth
                  disabled={mixedCurrency}
                  onClick={() => setCheckoutChannel("whatsapp")}
                >
                  {dict.cart.checkoutWhatsapp}
                </Button>
                <Button
                  type="button"
                  fullWidth
                  variant="outline"
                  disabled={mixedCurrency}
                  onClick={() => setCheckoutChannel("telegram")}
                >
                  {dict.cart.checkoutTelegram}
                </Button>
                <Link
                  href={`/${locale}/cart`}
                  onClick={() => setOpen(false)}
                  className="py-2 text-center text-sm text-muted underline underline-offset-4"
                >
                  {dict.cart.openFull}
                </Link>
              </div>
            </div>
          )}
        </aside>
      </div>

      {checkoutChannel ? (
        <CheckoutModal
          key={checkoutChannel}
          open
          channel={checkoutChannel}
          items={lines}
          locale={locale}
          dict={dict}
          onClose={() => setCheckoutChannel(null)}
          onOrderSaved={() => clear()}
          onSuccess={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
