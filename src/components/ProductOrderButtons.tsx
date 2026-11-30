"use client";

import { useState } from "react";
import { CheckoutModal } from "@/components/CheckoutModal";
import { Button } from "@/components/ui/Button";
import type { CartLine } from "@/lib/cart-order";
import { Dictionary } from "@/lib/i18n";
import type { OrderChannel } from "@/lib/orders";
import type { Product } from "@/lib/product-utils";
import type { Locale } from "@/lib/site";

type Props = {
  product: Product;
  locale: Locale;
  dict: Dictionary;
  orderLabel: string;
  telegramLabel?: string;
};

export function ProductOrderButtons({
  product,
  locale,
  dict,
  orderLabel,
  telegramLabel,
}: Props) {
  const [channel, setChannel] = useState<OrderChannel | null>(null);

  const lines: CartLine[] = [
    {
      product: {
        id: product.id,
        title: product.title,
        price: product.price,
        currency: product.currency,
      },
      qty: 1,
    },
  ];

  return (
    <>
      <Button
        type="button"
        fullWidth
        variant="outline"
        onClick={() => setChannel("whatsapp")}
      >
        {orderLabel} · WhatsApp
      </Button>
      <Button
        type="button"
        fullWidth
        variant="ghost"
        onClick={() => setChannel("telegram")}
      >
        {telegramLabel || orderLabel} · Telegram
      </Button>

      {channel ? (
        <CheckoutModal
          key={channel}
          open
          channel={channel}
          items={lines}
          locale={locale}
          dict={dict}
          onClose={() => setChannel(null)}
        />
      ) : null}
    </>
  );
}
