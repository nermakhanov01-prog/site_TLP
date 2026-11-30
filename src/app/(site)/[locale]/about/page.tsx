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
    title: dict.about.title,
    description: dict.about.text,
  };
}

export default async function AboutPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);

  return (
    <>
      <PageHero eyebrow={dict.nav.about} title={dict.about.title} />
      <section className="bg-paper py-16 md:py-20">
        <Container className="grid gap-12 md:grid-cols-[1.2fr_0.8fr]">
          <Reveal>
            <p className="text-lg leading-relaxed text-muted md:text-xl">
              {dict.about.text}
            </p>
          </Reveal>
          <ul className="space-y-5">
            {dict.about.points.map((point, index) => (
              <Reveal key={point} delay={index * 70}>
                <li className="border-t border-line pt-5 text-sm leading-relaxed text-navy">
                  {point}
                </li>
              </Reveal>
            ))}
          </ul>
        </Container>
      </section>
      <CtaBand locale={locale} dict={dict} />
    </>
  );
}
