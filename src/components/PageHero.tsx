import { Container } from "@/components/ui/Container";

type Props = {
  title: string;
  subtitle?: string;
  eyebrow?: string;
};

export function PageHero({ title, subtitle, eyebrow }: Props) {
  return (
    <section className="relative overflow-hidden page-hero-surface text-white">
      <div
        className="pointer-events-none absolute inset-0 opacity-[0.06]"
        style={{
          backgroundImage:
            "url(\"data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.85' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E\")",
        }}
      />
      <Container className="relative py-16 md:py-20">
        {eyebrow ? (
          <p className="fade-up text-xs uppercase tracking-brand text-gold/90">
            {eyebrow}
          </p>
        ) : null}
        <h1 className="fade-up max-w-3xl font-display text-4xl leading-tight text-white md:text-6xl">
          {title}
        </h1>
        <div className="line-grow mt-5 h-px w-28 origin-left bg-gold/70" />
        {subtitle ? (
          <p className="fade-up-delay-1 mt-5 max-w-2xl text-base leading-relaxed text-white/70 md:text-lg">
            {subtitle}
          </p>
        ) : null}
      </Container>
    </section>
  );
}
