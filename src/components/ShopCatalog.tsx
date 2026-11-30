"use client";

import { useMemo, useState } from "react";
import { ProductCard } from "@/components/ProductCard";
import { Field, fieldControlClass } from "@/components/ui/Field";
import {
  CURRENCIES,
  DisplayCurrency,
  normalizeCurrencyCode,
} from "@/lib/currency";
import { Dictionary } from "@/lib/i18n";
import { Product, ProductType } from "@/lib/product-utils";
import { Locale } from "@/lib/site";

type TypeFilter = "all" | ProductType;

type Props = {
  products: Product[];
  dict: Dictionary;
  locale: Locale;
};

export function ShopCatalog({ products, dict, locale }: Props) {
  const [currency, setCurrency] = useState<DisplayCurrency>("KZT");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");

  const filtered = useMemo(() => {
    if (typeFilter === "all") return products;
    return products.filter((p) => p.type === typeFilter);
  }, [products, typeFilter]);

  return (
    <div>
      <div className="mb-12 grid gap-8 border-y border-line py-8 md:grid-cols-3">
        {dict.shop.trustItems.map((item) => (
          <div key={item.title}>
            <h3 className="font-display text-xl text-navy">{item.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-muted">{item.text}</p>
          </div>
        ))}
      </div>

      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Field label={dict.shop.currencyLabel} className="min-w-[160px]">
            <select
              value={currency}
              onChange={(e) => setCurrency(e.target.value as DisplayCurrency)}
              className={fieldControlClass}
            >
              {CURRENCIES.map((item) => (
                <option key={item.code} value={item.code}>
                  {locale === "kk" ? item.labelKk : item.labelRu} ({item.symbol})
                </option>
              ))}
            </select>
          </Field>

          <Field label={dict.shop.typeLabel} className="min-w-[160px]">
            <select
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as TypeFilter)}
              className={fieldControlClass}
            >
              <option value="all">{dict.shop.typeAll}</option>
              <option value="product">{dict.shop.typeProduct}</option>
              <option value="service">{dict.shop.typeService}</option>
            </select>
          </Field>
        </div>
        <p className="text-sm text-muted">
          {filtered.length} / {products.length}
        </p>
      </div>

      {products.some((p) => normalizeCurrencyCode(p.currency) !== currency) && (
        <p className="mb-6 text-xs text-muted">{dict.shop.currencyHint}</p>
      )}

      {filtered.length === 0 ? (
        <p className="text-muted">{dict.shop.empty}</p>
      ) : (
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((product) => (
            <ProductCard
              key={product.id}
              product={product}
              dict={dict}
              locale={locale}
              addLabel={dict.shop.addToCart}
              addedLabel={dict.shop.addedToCart}
              displayCurrency={currency}
              typeProductLabel={dict.shop.typeProduct}
              typeServiceLabel={dict.shop.typeService}
            />
          ))}
        </div>
      )}
    </div>
  );
}
