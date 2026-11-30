import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHero } from "@/components/PageHero";
import { QuizForm } from "@/components/QuizForm";
import { Container } from "@/components/ui/Container";
import { getDictionary, isLocale } from "@/lib/i18n";

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const dict = getDictionary(locale);
  return {
    title: dict.quiz.title,
    description: dict.quiz.subtitle,
  };
}

export default async function QuizPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);

  return (
    <>
      <PageHero
        eyebrow={dict.nav.quiz}
        title={dict.quiz.title}
        subtitle={dict.quiz.subtitle}
      />
      <section className="surface-soft py-12 md:py-16">
        <Container>
          <QuizForm locale={locale} dict={dict} />
        </Container>
      </section>
    </>
  );
}
