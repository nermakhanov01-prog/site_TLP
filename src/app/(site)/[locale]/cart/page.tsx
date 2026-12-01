"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useState } from "react";
import { CheckoutModal } from "@/components/CheckoutModal";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/ui/Container";
import type { CartLine } from "@/lib/cart-order";
import { getDictionary, isLocale } from "@/lib/i18n";
import type { OrderChannel } from "@/lib/orders";
import { formatPrice } from "@/lib/product-utils";
import { defaultLocale, Locale } from "@/lib/site";

export default function CartPage() {
  const params = useParams();
  const localeParam = String(params.locale || defaultLocale);
  const locale: Locale = isLocale(localeParam) ? localeParam : defaultLocale;
  const dict = getDictionary(locale);
  const {
    items,
    setQty,
    removeItem,
    total,
    totalCurrency,
    mixedCurrency,
    clear,
    ready,
    unavailableNotice,
    clearUnavailableNotice,
    catalogStatus,
    refreshCatalog,
  } = useCart();
  const [checkoutChannel, setCheckoutChannel] = useState<OrderChannel | null>(
    null
  );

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
      <section className="relative overflow-hidden page-hero-surface text-white">
        <Container className="relative py-14 md:py-16">
          <h1 className="fade-up font-display text-4xl text-white md:text-6xl">
            {dict.cart.title}
          </h1>
          <div className="line-grow mt-5 h-px w-28 origin-left bg-gold/70" />
          <p className="fade-up-delay-1 mt-5 max-w-2xl text-white/70">
            {dict.cart.subtitle}
          </p>
        </Container>
      </section>

      <section className="bg-paper py-12 md:py-16">
        <Container>
          {catalogStatus === "stale" && items.length > 0 && (
            <div
              role="alert"
              className="mb-6 flex flex-wrap items-center justify-between gap-3 border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-950"
            >
              <span>
                {locale === "kk"
                  ? "Каталогқа қосылу мүмкін болмады — көрсетілген бағалардың өзектілігі тексерілмеген."
                  : "Не удалось загрузить актуальный каталог — показаны сохранённые цены, их актуальность не проверена."}
              </span>
              <button
                type="button"
                onClick={() => void refreshCatalog()}
                className="border border-amber-400 bg-white px-3 py-1 text-xs font-medium text-amber-950 hover:bg-amber-100"
              >
                {locale === "kk" ? "Бағаларды тексеру" : "Проверить цены"}
              </button>
            </div>
          )}
          {unavailableNotice && (
            <p className="mb-6 border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              {dict.cart.unavailable}{" "}
              <button
                type="button"
                onClick={clearUnavailableNotice}
                className="underline"
              >
                OK
              </button>
            </p>
          )}
          {!ready ? (
            <p className="text-muted">...</p>
          ) : items.length === 0 ? (
            <div className="border border-line bg-white px-6 py-12 text-center">
              <p className="text-muted">{dict.cart.empty}</p>
              <Button href={`/${locale}/shop`} className="mt-6">
                {dict.nav.shop}
              </Button>
            </div>
          ) : (
            <div className="grid gap-10 lg:grid-cols-[1.4fr_0.8fr]">
              <ul className="space-y-4">
                {items.map((item) => (
                  <li
                    key={item.id}
                    className="flex flex-col gap-4 border border-line bg-white p-5 sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-display text-2xl text-navy">
                        {item.title}
                      </p>
                      <p className="mt-1 text-sm text-muted">
                        {formatPrice(item.price, item.currency)}
                      </p>
                    </div>
                    <div className="flex items-center gap-3">
                      <button
                        type="button"
                        onClick={() => setQty(item.id, item.qty - 1)}
                        className="h-9 w-9 border border-line transition hover:border-gold"
                      >
                        −
                      </button>
                      <span className="min-w-6 text-center">{item.qty}</span>
                      <button
                        type="button"
                        onClick={() => setQty(item.id, item.qty + 1)}
                        className="h-9 w-9 border border-line transition hover:border-gold"
                      >
                        +
                      </button>
                      <p className="ml-2 min-w-24 text-right text-sm text-navy">
                        {formatPrice(item.price * item.qty, item.currency)}
                      </p>
                      <button
                        type="button"
                        onClick={() => removeItem(item.id)}
                        className="text-xs text-muted hover:text-red-700"
                      >
                        {dict.cart.remove}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <aside className="h-fit border border-line bg-white p-6">
                <p className="text-sm text-muted">{dict.cart.total}</p>
                <p className="mt-2 font-display text-4xl text-navy">
                  {formatPrice(total, currency)}
                </p>
                {mixedCurrency && (
                  <p className="mt-4 border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
                    {dict.cart.mixedCurrency}
                  </p>
                )}
                <div className="mt-6 flex flex-col gap-2">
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
                    href={`/${locale}/shop`}
                    className="py-2 text-center text-sm text-muted underline underline-offset-4"
                  >
                    {dict.nav.shop}
                  </Link>
                </div>
              </aside>
            </div>
          )}
        </Container>
      </section>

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
        />
      ) : null}
    </>
  );
}
