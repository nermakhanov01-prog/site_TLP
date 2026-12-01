"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect } from "react";
import { Button } from "@/components/ui/Button";
import { Container } from "@/components/ui/Container";
import { isLocale } from "@/lib/i18n";
import { defaultLocale, type Locale } from "@/lib/site";

export default function LocaleError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const params = useParams();
  const rawLocale = String(params?.locale || defaultLocale);
  const locale: Locale = isLocale(rawLocale) ? rawLocale : defaultLocale;
  const kk = locale === "kk";

  useEffect(() => {
    console.error("[site-error]", error?.digest || error?.name || "Error");
  }, [error]);

  return (
    <section className="bg-paper py-20">
      <Container>
        <div className="mx-auto max-w-xl border border-line bg-white px-6 py-12 text-center md:px-10">
          <p className="text-xs uppercase tracking-[0.25em] text-gold-dim">
            {kk ? "Жүйелік қате" : "Технический сбой"}
          </p>
          <h1 className="mt-3 font-display text-3xl text-navy md:text-4xl">
            {kk
              ? "Бетті жүктеу мүмкін болмады"
              : "Не удалось загрузить страницу"}
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-muted">
            {kk
              ? "Деректерді өңдеу кезінде қате орын алды. Қайта көріңіз немесе басты бетке оралыңыз."
              : "При загрузке раздела произошла ошибка. Попробуйте повторить запрос или перейдите на главную страницу."}
          </p>
          {error?.digest && (
            <p className="mt-3 font-mono text-xs text-muted">
              {kk ? "Қате коды:" : "Код ошибки:"} {error.digest}
            </p>
          )}
          <div className="mt-8 flex flex-col gap-3 sm:flex-row sm:justify-center">
            <Button type="button" onClick={() => reset()}>
              {kk ? "Қайта көру" : "Повторить попытку"}
            </Button>
            <Link
              href={`/${locale}`}
              className="inline-flex items-center justify-center border border-line px-5 py-3 text-sm text-navy transition hover:border-navy"
            >
              {kk ? "Басты бетке" : "На главную"}
            </Link>
          </div>
        </div>
      </Container>
    </section>
  );
}
