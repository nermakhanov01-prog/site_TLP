import { Button } from "@/components/ui/Button";
import { Container } from "@/components/ui/Container";
import { Dictionary } from "@/lib/i18n";
import { Locale } from "@/lib/site";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

export function CtaBand({ locale, dict }: Props) {
  return (
    <section className="relative overflow-hidden bg-navy">
      <div
        className="pointer-events-none absolute inset-0 opacity-40"
        style={{
          backgroundImage:
            "radial-gradient(ellipse 50% 80% at 100% 50%, rgba(196,163,90,0.18), transparent 55%)",
        }}
      />
      <Container className="relative flex flex-col items-start justify-between gap-8 py-16 md:flex-row md:items-center md:py-20">
        <div>
          <h2 className="font-display text-3xl text-white md:text-4xl">
            {dict.cta.title}
          </h2>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/65 md:text-base">
            {dict.cta.text}
          </p>
        </div>
        <Button href={`/${locale}/quiz`} variant="goldOutline">
          {dict.cta.button}
        </Button>
      </Container>
    </section>
  );
}
