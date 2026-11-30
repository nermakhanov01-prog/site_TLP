import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LeadForm } from "@/components/LeadForm";
import { PageHero } from "@/components/PageHero";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/ui/Container";
import { Reveal } from "@/components/ui/Reveal";
import { getDictionary, isLocale } from "@/lib/i18n";
import { site } from "@/lib/site";

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const dict = getDictionary(locale);
  return {
    title: dict.contacts.title,
    description: dict.contacts.subtitle,
  };
}

export default async function ContactsPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);

  return (
    <>
      <PageHero
        eyebrow={dict.nav.contacts}
        title={dict.contacts.title}
        subtitle={dict.contacts.subtitle}
      />
      <section className="bg-paper py-16 md:py-20">
        <Container className="grid gap-12 md:grid-cols-2">
          <Reveal>
            <div className="space-y-8">
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-muted">
                  {dict.contacts.phone}
                </p>
                <a
                  href={site.phoneHref}
                  className="mt-2 block font-display text-3xl text-navy transition hover:text-gold-dim"
                >
                  {site.phoneDisplay}
                </a>
              </div>
              <div>
                <p className="text-xs uppercase tracking-[0.2em] text-muted">
                  {dict.contacts.address}
                </p>
                <p className="mt-2 max-w-md text-base leading-relaxed text-navy">
                  {site.address[locale]}
                </p>
              </div>
              <Button href={site.whatsapp} variant="outline" target="_blank" rel="noopener noreferrer">
                {dict.contacts.write}
              </Button>
            </div>
          </Reveal>
          <Reveal delay={100}>
            <LeadForm locale={locale} dict={dict} />
          </Reveal>
        </Container>
      </section>
    </>
  );
}
