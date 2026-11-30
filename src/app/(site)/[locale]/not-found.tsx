import Link from "next/link";
import { defaultLocale } from "@/lib/site";

export default function LocaleNotFound() {
  return (
    <div className="mx-auto flex min-h-[50vh] max-w-xl flex-col items-center justify-center px-5 py-20 text-center">
      <p className="font-display text-6xl text-gold">404</p>
      <h1 className="mt-4 font-display text-3xl text-navy">Страница не найдена</h1>
      <p className="mt-3 text-sm text-muted">
        Проверьте адрес или вернитесь на главную.
      </p>
      <Link
        href={`/${defaultLocale}`}
        className="mt-8 text-sm text-navy underline decoration-gold/60 underline-offset-4"
      >
        На главную
      </Link>
    </div>
  );
}
