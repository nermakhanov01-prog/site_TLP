"use client";

import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { CartButton } from "@/components/CartButton";
import { useCart } from "@/components/CartProvider";
import { Button } from "@/components/ui/Button";
import { Dictionary } from "@/lib/i18n";
import { Locale, site } from "@/lib/site";
import clsx from "clsx";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

export function Header({ locale, dict }: Props) {
  const pathname = usePathname();
  const { open: cartOpen } = useCart();
  const [open, setOpen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const otherLocale: Locale = locale === "ru" ? "kk" : "ru";

  const links = [
    { href: `/${locale}/shop`, label: dict.nav.shop },
    { href: `/${locale}/services`, label: dict.nav.services },
    { href: `/${locale}/about`, label: dict.nav.about },
    { href: `/${locale}/quiz`, label: dict.nav.quiz },
    { href: `/${locale}/contacts`, label: dict.nav.contacts },
  ];

  useEffect(() => {
    function onScroll() {
      setScrolled(window.scrollY > 12);
    }
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    setOpen(false);
  }, [pathname]);

  useEffect(() => {
    if (cartOpen) setOpen(false);
  }, [cartOpen]);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  function isActive(href: string) {
    if (!pathname) return false;
    return pathname === href || pathname.startsWith(`${href}/`);
  }

  const otherLocaleHref = pathname
    ? pathname.replace(new RegExp(`^/${locale}(?=/|$)`), `/${otherLocale}`)
    : `/${otherLocale}`;


  return (
    <header
      className={clsx(
        "sticky top-0 z-50 border-b transition-colors",
        scrolled
          ? "border-white/10 bg-navy/98 backdrop-blur-md"
          : "border-white/10 bg-navy/95 backdrop-blur"
      )}
    >
      <div className="mx-auto flex max-w-6xl items-center justify-between px-5 py-3.5 md:px-8">
        <Link href={`/${locale}`} className="relative block h-10 w-36 md:h-11 md:w-40">
          <Image
            src="/logo.jpg"
            alt={site.name}
            fill
            className="object-contain object-left"
            priority
            sizes="160px"
          />
        </Link>

        <nav className="hidden items-center gap-7 lg:flex">
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={clsx(
                "text-sm transition",
                isActive(link.href)
                  ? "text-gold"
                  : "text-white/80 hover:text-gold"
              )}
            >
              {link.label}
            </Link>
          ))}
        </nav>

        <div className="hidden items-center gap-4 lg:flex">
          <CartButton label={dict.cart.nav} />
          <Link
            href={otherLocaleHref}
            className="text-xs uppercase tracking-[0.2em] text-white/60 transition hover:text-gold"
          >
            {otherLocale.toUpperCase()}
          </Link>
          <a
            href={site.phoneHref}
            className="text-sm text-white/90 transition hover:text-gold"
          >
            {site.phoneDisplay}
          </a>
          <Button href={`/${locale}/quiz`} variant="goldOutline" className="px-4 py-2">
            {dict.nav.consult}
          </Button>
        </div>

        <div className="flex items-center gap-2 lg:hidden">
          <CartButton label={dict.cart.nav} />
          <button
            type="button"
            aria-label="Menu"
            aria-expanded={open}
            className="relative z-50 flex h-10 w-10 items-center justify-center"
            onClick={() => setOpen((v) => !v)}
          >
            <span className="sr-only">Menu</span>
            <div className="space-y-1.5">
              <span
                className={clsx(
                  "block h-px w-6 bg-white transition",
                  open && "translate-y-2 rotate-45"
                )}
              />
              <span
                className={clsx(
                  "block h-px w-6 bg-white transition",
                  open && "opacity-0"
                )}
              />
              <span
                className={clsx(
                  "block h-px w-6 bg-white transition",
                  open && "-translate-y-2 -rotate-45"
                )}
              />
            </div>
          </button>
        </div>
      </div>

      {open ? (
        <div className="border-t border-white/10 bg-navy-deep lg:hidden">
          <div className="flex flex-col gap-1 px-5 py-5">
            {links.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className={clsx(
                  "py-2 text-lg transition",
                  isActive(link.href) ? "text-gold" : "text-white"
                )}
                onClick={() => setOpen(false)}
              >
                {link.label}
              </Link>
            ))}
            <Link
              href={`/${locale}/cart`}
              className="py-2 text-lg text-gold"
              onClick={() => setOpen(false)}
            >
              {dict.cart.nav}
            </Link>
            <a href={site.phoneHref} className="py-2 text-gold">
              {site.phoneDisplay}
            </a>
            <Link
              href={otherLocaleHref}
              className="py-2 text-sm uppercase tracking-[0.2em] text-white/60"
              onClick={() => setOpen(false)}
            >
              {otherLocale === "ru" ? "Русский" : "Қазақша"}
            </Link>
          </div>
        </div>
      ) : null}
    </header>
  );
}
