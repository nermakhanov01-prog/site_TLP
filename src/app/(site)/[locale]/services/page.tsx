import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CtaBand } from "@/components/CtaBand";
import { PageHero } from "@/components/PageHero";
import { Container } from "@/components/ui/Container";
import { Reveal } from "@/components/ui/Reveal";
import { getDictionary, isLocale } from "@/lib/i18n";

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const dict = getDictionary(locale);
  return {
    title: dict.services.title,
    description: dict.services.subtitle,
  };
}

export default async function ServicesPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);

  return (
    <>
      <PageHero
        eyebrow={dict.nav.services}
        title={dict.services.title}
        subtitle={dict.services.subtitle}
      />
      <section className="bg-paper py-16 md:py-20">
        <Container className="space-y-14">
          {dict.services.items.map((item, index) => (
            <Reveal key={item.slug} delay={index * 60}>
              <article
                id={item.slug}
                className="scroll-mt-28 border-b border-line pb-14 last:border-0"
              >
                <h2 className="font-display text-3xl text-navy md:text-4xl">
                  {item.title}
                </h2>
                <p className="mt-4 max-w-3xl text-base leading-relaxed text-muted">
                  {item.text}
                </p>
              </article>
            </Reveal>
          ))}

          <Reveal>
            <div>
              <h3 className="font-display text-2xl text-navy">
                {dict.services.otherTitle}
              </h3>
              <ul className="mt-5 grid gap-3 text-sm text-muted sm:grid-cols-2">
                {dict.services.other.map((item) => (
                  <li key={item} className="border-l border-gold pl-4">
                    {item}
                  </li>
                ))}
              </ul>
            </div>
          </Reveal>
        </Container>
      </section>
      <CtaBand locale={locale} dict={dict} />
    </>
  );
}
