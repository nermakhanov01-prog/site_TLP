"use client";

import Link from "next/link";
import { useEffect } from "react";
import { defaultLocale } from "@/lib/site";
import "./globals.css";

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    // Log only non-sensitive error identifier (never expose stack trace in UI)
    console.error("[global-error]", error?.digest || error?.name || "Error");
  }, [error]);

  return (
    <html lang="ru">
      <body className="min-h-screen bg-paper text-navy">
        <div className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-5 py-20 text-center">
          <p className="text-xs uppercase tracking-[0.25em] text-gold-dim">
            Turan Law Partners
          </p>
          <h1 className="mt-4 font-display text-3xl text-navy md:text-4xl">
            Произошла непредвиденная ошибка
          </h1>
          <p className="mt-4 text-sm leading-relaxed text-muted">
            При обработке страницы возник сбой. Вы можете повторить попытку или
            вернуться на главную страницу.
          </p>
          {error?.digest && (
            <p className="mt-3 font-mono text-xs text-muted">
              Код обращения: {error.digest}
            </p>
          )}
          <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
            <button
              type="button"
              onClick={() => reset()}
              className="bg-navy px-5 py-2.5 text-sm text-white transition hover:opacity-90"
            >
              Повторить попытку
            </button>
            <Link
              href={`/${defaultLocale}`}
              className="border border-line px-5 py-2.5 text-sm text-navy transition hover:border-navy"
            >
              На главную
            </Link>
          </div>
        </div>
      </body>
    </html>
  );
}
