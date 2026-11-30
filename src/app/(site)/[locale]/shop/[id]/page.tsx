import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AddToCartButton } from "@/components/AddToCartButton";
import { ProductCover } from "@/components/ProductCover";
import { ProductOrderButtons } from "@/components/ProductOrderButtons";
import { Container } from "@/components/ui/Container";
import { Reveal } from "@/components/ui/Reveal";
import { formatDisplayPrice, normalizeCurrencyCode } from "@/lib/currency";
import { getDictionary, isLocale } from "@/lib/i18n";
import { getActiveProductById, getActiveProducts } from "@/lib/products";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ locale: string; id: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale, id } = await params;
  if (!isLocale(locale)) return {};
  const product = await getActiveProductById(id);
  if (!product) return {};
  return {
    title: product.title,
    description: product.description,
  };
}

export default async function ProductPage({ params }: Props) {
  const { locale, id } = await params;
  if (!isLocale(locale)) notFound();

  const dict = getDictionary(locale);
  const product = await getActiveProductById(id);
  if (!product) notFound();

  const related = (await getActiveProducts())
    .filter((item) => item.id !== product.id)
    .slice(0, 3);

  const typeLabel =
    product.type === "product" ? dict.shop.typeProduct : dict.shop.typeService;

  return (
    <>
      <section className="border-b border-line bg-ivory py-8 md:py-10">
        <Container>
          <Link
            href={`/${locale}/shop`}
            className="text-sm text-muted underline underline-offset-4 transition hover:text-navy"
          >
            ← {dict.shop.backToShop}
          </Link>
        </Container>
      </section>

      <section className="bg-paper py-12 md:py-16">
        <Container className="grid gap-10 lg:grid-cols-[1.1fr_0.9fr]">
          <Reveal>
            <ProductCover
              product={product}
              className="min-h-[280px] w-full md:min-h-[360px]"
            />
          </Reveal>

          <Reveal delay={80}>
            <div>
              <p className="text-xs uppercase tracking-[0.18em] text-muted">
                {typeLabel}
              </p>
              <h1 className="mt-3 font-display text-4xl text-navy md:text-5xl">
                {product.title}
              </h1>
              <p className="mt-5 text-base leading-relaxed text-muted md:text-lg">
                {product.description}
              </p>

              <div className="mt-6 flex flex-wrap gap-x-6 gap-y-2 text-sm text-navy/80">
                {product.format ? (
                  <p>
                    <span className="text-muted">{dict.shop.format}: </span>
                    {product.format}
                  </p>
                ) : null}
                {product.duration ? (
                  <p>
                    <span className="text-muted">{dict.shop.duration}: </span>
                    {product.duration}
                  </p>
                ) : null}
              </div>

              <p className="mt-8 font-display text-4xl text-navy md:text-5xl">
                {formatDisplayPrice(
                  product.price,
                  product.currency,
                  normalizeCurrencyCode(product.currency)
                )}
              </p>

              <div className="mt-8 flex flex-col gap-3 sm:max-w-sm">
                <AddToCartButton
                  product={product}
                  label={dict.shop.addToCart}
                  addedLabel={dict.shop.addedToCart}
                />
                <ProductOrderButtons
                  product={product}
                  locale={locale}
                  dict={dict}
                  orderLabel={dict.shop.order}
                />
              </div>
            </div>
          </Reveal>
        </Container>
      </section>

      {product.includes.length > 0 && (
        <section className="border-t border-line bg-ivory py-14 md:py-16">
          <Container>
            <Reveal>
              <h2 className="font-display text-3xl text-navy md:text-4xl">
                {dict.shop.includesTitle}
              </h2>
            </Reveal>
            <ul className="mt-8 grid gap-4 md:grid-cols-2">
              {product.includes.map((item, index) => (
                <Reveal key={item} delay={index * 50}>
                  <li className="border border-line bg-white px-5 py-4 text-sm leading-relaxed text-navy">
                    <span className="mr-2 text-gold">▸</span>
                    {item}
                  </li>
                </Reveal>
              ))}
            </ul>
          </Container>
        </section>
      )}

      <section className="border-t border-line bg-paper py-14 md:py-16">
        <Container>
          <Reveal>
            <h2 className="font-display text-3xl text-navy md:text-4xl">
              {dict.shop.faqTitle}
            </h2>
          </Reveal>
          <div className="mt-8 space-y-6">
            {dict.shop.faq.map((item, index) => (
              <Reveal key={item.q} delay={index * 60}>
                <div className="border-b border-line pb-6">
                  <h3 className="font-display text-xl text-navy">{item.q}</h3>
                  <p className="mt-2 text-sm leading-relaxed text-muted">
                    {item.a}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </Container>
      </section>

      {related.length > 0 && (
        <section className="border-t border-line bg-ivory py-14 md:py-16">
          <Container>
            <Reveal>
              <h2 className="font-display text-3xl text-navy">
                {dict.shop.relatedTitle}
              </h2>
            </Reveal>
            <div className="mt-8 grid gap-4 sm:grid-cols-3">
              {related.map((item, index) => (
                <Reveal key={item.id} delay={index * 70}>
                  <Link
                    href={`/${locale}/shop/${item.id}`}
                    className="block border border-line bg-white p-5 transition hover:border-gold/60"
                  >
                    <p className="font-display text-xl text-navy">{item.title}</p>
                    <p className="mt-2 line-clamp-2 text-sm text-muted">
                      {item.description}
                    </p>
                    <p className="mt-4 text-sm text-navy">
                      {formatDisplayPrice(
                        item.price,
                        item.currency,
                        normalizeCurrencyCode(item.currency)
                      )}
                    </p>
                  </Link>
                </Reveal>
              ))}
            </div>
          </Container>
        </section>
      )}
    </>
  );
}
