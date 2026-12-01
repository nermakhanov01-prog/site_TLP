import Link from "next/link";
import { notFound } from "next/navigation";
import { CtaBand } from "@/components/CtaBand";
import { ProductCard } from "@/components/ProductCard";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/ui/Container";
import { Reveal } from "@/components/ui/Reveal";
import { SectionHeading } from "@/components/ui/SectionHeading";
import { getDictionary, isLocale } from "@/lib/i18n";
import { logger } from "@/lib/observability/logger";
import { getActiveProducts, type Product } from "@/lib/products";
import { site } from "@/lib/site";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ locale: string }>;
};

export default async function HomePage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);
  let products: Product[] = [];
  try {
    products = (await getActiveProducts()).slice(0, 4);
  } catch (error) {
    logger.error({
      module: "ssr",
      operation: "home:load_featured_products",
      status: "degraded",
      errorCode: "db_unavailable",
      errorMessage: error instanceof Error ? error.name : "db_error",
    });
  }

  return (
    <>
      <section className="relative min-h-[calc(100svh-4.5rem)] overflow-hidden hero-grain text-white">
        <div
          className="pointer-events-none absolute inset-0 opacity-[0.07]"
          style={{
            backgroundImage:
              "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")",
          }}
        />

        <Container className="relative flex min-h-[calc(100svh-4.5rem)] flex-col justify-end pb-16 pt-16 md:justify-center md:pb-24 md:pt-20">
          <div className="max-w-3xl">
            <p className="fade-up font-display text-5xl text-gold md:text-7xl lg:text-8xl">
              {dict.hero.brand}
            </p>
            <div className="line-grow mt-3 h-px w-40 origin-left bg-gold/80 md:w-56" />
            <p className="fade-up-delay-1 mt-3 text-xs uppercase tracking-brand text-white/80 md:text-sm">
              {dict.hero.brandSub}
            </p>

            <h1 className="fade-up-delay-2 mt-10 max-w-2xl font-display text-3xl leading-tight text-white md:text-5xl">
              {dict.hero.title}
            </h1>
            <p className="fade-up-delay-2 mt-5 max-w-xl text-base leading-relaxed text-white/70 md:text-lg">
              {dict.hero.subtitle}
            </p>

            <div className="fade-up-delay-3 mt-10 flex flex-col gap-3 sm:flex-row">
              <Button href={`/${locale}/quiz`} variant="gold">
                {dict.hero.ctaPrimary}
              </Button>
              <Button href={site.phoneHref} variant="outlineLight">
                {dict.hero.ctaSecondary}
              </Button>
            </div>
          </div>
        </Container>
      </section>

      <section className="bg-paper py-20 md:py-24">
        <Container>
          <Reveal>
            <h2 className="font-display text-3xl text-navy md:text-5xl">
              {dict.trust.title}
            </h2>
          </Reveal>
          <div className="mt-12 grid gap-10 md:grid-cols-3">
            {dict.trust.items.map((item, index) => (
              <Reveal key={item.title} delay={index * 80}>
                <div className="border-t border-gold/50 pt-6">
                  <h3 className="font-display text-2xl text-navy">{item.title}</h3>
                  <p className="mt-3 text-sm leading-relaxed text-muted">
                    {item.text}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
        </Container>
      </section>

      <section className="border-y border-line surface-soft py-20 md:py-24">
        <Container>
          <Reveal>
            <SectionHeading
              title={dict.services.title}
              subtitle={dict.services.subtitle}
              action={
                <Link
                  href={`/${locale}/services`}
                  className="text-sm text-navy underline decoration-gold/60 underline-offset-4 hover:text-gold-dim"
                >
                  {dict.services.more}
                </Link>
              }
            />
          </Reveal>

          <div className="mt-12 grid gap-8 md:grid-cols-2">
            {dict.services.items.map((item, index) => (
              <Reveal key={item.slug} delay={index * 60}>
                <Link
                  href={`/${locale}/services#${item.slug}`}
                  className="group block border-b border-line pb-8 transition hover:border-gold"
                >
                  <h3 className="font-display text-2xl text-navy transition group-hover:text-gold-dim md:text-3xl">
                    {item.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-muted">
                    {item.text}
                  </p>
                </Link>
              </Reveal>
            ))}
          </div>

          <Reveal>
            <div className="mt-14">
              <p className="text-xs uppercase tracking-[0.2em] text-muted">
                {dict.services.otherTitle}
              </p>
              <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 text-sm text-navy/80">
                {dict.services.other.map((item) => (
                  <span key={item}>{item}</span>
                ))}
              </div>
            </div>
          </Reveal>
        </Container>
      </section>

      {products.length > 0 && (
        <section className="bg-paper py-20 md:py-24">
          <Container>
            <Reveal>
              <SectionHeading
                title={dict.shop.title}
                subtitle={dict.shop.subtitle}
                action={
                  <Link
                    href={`/${locale}/shop`}
                    className="text-sm text-navy underline decoration-gold/60 underline-offset-4 hover:text-gold-dim"
                  >
                    {dict.shop.more}
                  </Link>
                }
              />
            </Reveal>
            <div className="mt-12 grid grid-cols-1 gap-5 sm:grid-cols-2 lg:grid-cols-4">
              {products.map((product, index) => (
                <Reveal key={product.id} delay={index * 70}>
                  <ProductCard
                    product={product}
                    dict={dict}
                    locale={locale}
                    addLabel={dict.shop.addToCart}
                    addedLabel={dict.shop.addedToCart}
                    typeProductLabel={dict.shop.typeProduct}
                    typeServiceLabel={dict.shop.typeService}
                  />
                </Reveal>
              ))}
            </div>
          </Container>
        </section>
      )}

      <section className="border-t border-line bg-ivory py-20 md:py-24">
        <Container>
          <Reveal>
            <h2 className="font-display text-3xl text-navy md:text-5xl">
              {dict.process.title}
            </h2>
          </Reveal>
          <div className="mt-12 grid gap-10 md:grid-cols-3">
            {dict.process.steps.map((step, index) => (
              <Reveal key={step.n} delay={index * 80}>
                <div>
                  <p className="font-display text-4xl text-gold">{step.n}</p>
                  <h3 className="mt-4 font-display text-2xl text-navy">
                    {step.title}
                  </h3>
                  <p className="mt-3 text-sm leading-relaxed text-muted">
                    {step.text}
                  </p>
                </div>
              </Reveal>
            ))}
          </div>
          <Reveal>
            <Button href={`/${locale}/quiz`} className="mt-12">
              {dict.quiz.start}
            </Button>
          </Reveal>
        </Container>
      </section>

      <CtaBand locale={locale} dict={dict} />
    </>
  );
}
