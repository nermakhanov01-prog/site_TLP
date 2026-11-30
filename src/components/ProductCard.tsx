import Link from "next/link";
import { AddToCartButton } from "@/components/AddToCartButton";
import { ProductCover } from "@/components/ProductCover";
import {
  DisplayCurrency,
  formatDisplayPrice,
  normalizeCurrencyCode,
} from "@/lib/currency";
import { Dictionary } from "@/lib/i18n";
import { Product } from "@/lib/product-utils";
import { Locale } from "@/lib/site";

type Props = {
  product: Product;
  dict: Dictionary;
  locale: Locale;
  addLabel: string;
  addedLabel: string;
  displayCurrency?: DisplayCurrency;
  typeProductLabel?: string;
  typeServiceLabel?: string;
};

export function ProductCard({
  product,
  dict,
  locale,
  addLabel,
  addedLabel,
  displayCurrency = "KZT",
  typeProductLabel = "Товар",
  typeServiceLabel = "Услуга",
}: Props) {
  const typeLabel =
    product.type === "product" ? typeProductLabel : typeServiceLabel;
  const href = `/${locale}/shop/${product.id}`;
  const productCurrency = normalizeCurrencyCode(product.currency);
  const converted = productCurrency !== displayCurrency;

  return (
    <article className="group flex h-full flex-col border border-line/80 bg-white transition duration-300 hover:border-gold/50 hover:shadow-[0_18px_40px_-28px_rgba(11,28,57,0.45)]">
      <Link href={href} className="block overflow-hidden">
        <ProductCover
          product={product}
          className="h-40 w-full transition duration-500 group-hover:scale-[1.02] md:h-44"
          compact
        />
      </Link>

      <div className="flex flex-1 flex-col p-5 md:p-6">
        <div className="flex items-center justify-between gap-3">
          <span className="text-[10px] uppercase tracking-[0.15em] text-muted">
            {typeLabel}
          </span>
          {product.duration ? (
            <span className="text-[11px] text-muted">{product.duration}</span>
          ) : null}
        </div>

        <Link href={href} className="mt-3 block">
          <h3 className="font-display text-xl text-navy transition group-hover:text-gold-dim md:text-2xl">
            {product.title}
          </h3>
        </Link>

        <p className="mt-3 line-clamp-3 flex-1 text-sm leading-relaxed text-muted">
          {product.description}
        </p>

        {product.includes.length > 0 && (
          <ul className="mt-4 space-y-1.5 border-t border-line pt-4">
            {product.includes.slice(0, 2).map((item) => (
              <li key={item} className="text-xs leading-snug text-navy/80">
                <span className="mr-2 text-gold">▸</span>
                {item}
              </li>
            ))}
          </ul>
        )}

        <p className="mt-5 font-display text-2xl text-navy md:text-3xl">
          {converted ? "≈ " : ""}
          {formatDisplayPrice(product.price, product.currency, displayCurrency)}
        </p>
        {converted && (
          <p className="mt-1 text-xs text-muted">
            {formatDisplayPrice(product.price, product.currency, productCurrency)}
          </p>
        )}

        <div className="mt-5 flex flex-col gap-2">
          <AddToCartButton
            product={product}
            label={addLabel}
            addedLabel={addedLabel}
          />
          <Link
            href={href}
            className="py-2 text-center text-sm text-muted underline underline-offset-4 transition hover:text-navy"
          >
            {dict.shop.details}
          </Link>
        </div>
      </div>
    </article>
  );
}
