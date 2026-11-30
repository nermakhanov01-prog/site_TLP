import { formatPrice, Product } from "@/lib/product-utils";
import { getDictionary } from "@/lib/i18n";
import type { Order } from "@/lib/orders";
import { defaultLocale, type Locale, site } from "@/lib/site";

export type CartLine = {
  product: Pick<Product, "id" | "title" | "price" | "currency">;
  qty: number;
};

const WHATSAPP_PHONE = site.phone.replace(/\D/g, "");

function orderCopy(locale: Locale = defaultLocale) {
  return getDictionary(locale).cart;
}

/** Prefer server-confirmed order so messenger text matches CRM. */
export function buildSavedOrderText(
  order: Pick<
    Order,
    "items" | "total" | "currency" | "customerName" | "customerPhone"
  >,
  locale: Locale = defaultLocale
) {
  const t = orderCopy(locale);
  const lines = order.items.map(
    (item, index) =>
      `${index + 1}. ${item.title} × ${item.qty} — ${formatPrice(
        item.price * item.qty,
        item.currency
      )}`
  );

  return [
    t.orderGreeting,
    "",
    ...lines,
    "",
    `${t.orderTotal}: ${formatPrice(order.total, order.currency)}`,
    "",
    `${t.orderName}: ${order.customerName}`,
    `${t.orderPhone}: ${order.customerPhone}`,
    "",
    t.orderClosing,
  ].join("\n");
}

export function buildSavedOrderWhatsAppUrl(
  order: Pick<
    Order,
    "items" | "total" | "currency" | "customerName" | "customerPhone"
  >,
  locale: Locale = defaultLocale
) {
  return `https://wa.me/${WHATSAPP_PHONE}?text=${encodeURIComponent(
    buildSavedOrderText(order, locale)
  )}`;
}

export function buildSavedOrderTelegramUrl(
  order: Pick<
    Order,
    "items" | "total" | "currency" | "customerName" | "customerPhone"
  >,
  locale: Locale = defaultLocale
) {
  return buildTelegramUrl(buildSavedOrderText(order, locale));
}

function buildTelegramUrl(text: string) {
  const username = process.env.NEXT_PUBLIC_TELEGRAM_USERNAME || "";
  if (username) {
    return `https://t.me/${username.replace("@", "")}?text=${encodeURIComponent(text)}`;
  }
  return `https://t.me/share/url?url=${encodeURIComponent(site.domain)}&text=${encodeURIComponent(text)}`;
}
