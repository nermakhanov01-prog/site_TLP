import Link from "next/link";
import { Container } from "@/components/ui/Container";
import { Dictionary } from "@/lib/i18n";
import { Locale, site } from "@/lib/site";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

export function Footer({ locale, dict }: Props) {
  return (
    <footer className="bg-navy text-white">
      <Container className="grid gap-12 py-16 md:grid-cols-[1.4fr_1fr_1fr]">
        <div>
          <p className="font-display text-4xl text-gold">Turan</p>
          <p className="mt-1 text-xs uppercase tracking-brand text-white/70">
            Law Partners
          </p>
          <p className="mt-5 max-w-sm text-sm leading-relaxed text-white/65">
            {dict.footer.tagline}
          </p>
        </div>

        <div className="space-y-3 text-sm text-white/75">
          <Link href={`/${locale}/shop`} className="block transition hover:text-gold">
            {dict.nav.shop}
          </Link>
          <Link href={`/${locale}/cart`} className="block transition hover:text-gold">
            {dict.cart.nav}
          </Link>
          <Link href={`/${locale}/services`} className="block transition hover:text-gold">
            {dict.nav.services}
          </Link>
          <Link href={`/${locale}/quiz`} className="block transition hover:text-gold">
            {dict.nav.quiz}
          </Link>
          <Link href={`/${locale}/about`} className="block transition hover:text-gold">
            {dict.nav.about}
          </Link>
          <Link href={`/${locale}/contacts`} className="block transition hover:text-gold">
            {dict.nav.contacts}
          </Link>
        </div>

        <div className="space-y-3 text-sm text-white/75">
          <a href={site.phoneHref} className="block transition hover:text-gold">
            {site.phoneDisplay}
          </a>
          <a href={site.whatsapp} className="block transition hover:text-gold">
            WhatsApp
          </a>
          <p className="leading-relaxed">{site.address[locale]}</p>
        </div>
      </Container>

      <div className="border-t border-white/10">
        <Container className="flex flex-col gap-2 py-5 text-xs text-white/45 md:flex-row md:items-center md:justify-between">
          <p>
            © {new Date().getFullYear()} {site.name}. {dict.footer.rights}.
          </p>
          <p>{site.city[locale]}</p>
        </Container>
      </div>
    </footer>
  );
}
