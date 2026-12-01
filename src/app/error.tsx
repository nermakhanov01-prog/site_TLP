"use client";

import Link from "next/link";
import { useEffect } from "react";
import { defaultLocale } from "@/lib/site";

export default function RootError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    console.error("[app-error]", error?.digest || error?.name || "Error");
  }, [error]);

  return (
    <div className="mx-auto flex min-h-[60vh] max-w-xl flex-col items-center justify-center px-5 py-16 text-center">
      <p className="text-xs uppercase tracking-[0.25em] text-gold-dim">
        Ошибка приложения
      </p>
      <h1 className="mt-3 font-display text-3xl text-navy">
        Не удалось отобразить страницу
      </h1>
      <p className="mt-4 text-sm leading-relaxed text-muted">
        Произошёл технический сбой. Попробуйте повторить загрузку или вернитесь
        на главную страницу.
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
  );
}
