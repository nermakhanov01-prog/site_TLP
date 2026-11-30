import Link from "next/link";
import type { Metadata } from "next";
import { display, sans } from "@/lib/fonts";
import { defaultLocale } from "@/lib/site";
import "./globals.css";

export const metadata: Metadata = {
  title: "404 | Turan Law Partners",
};

export default function GlobalNotFound() {
  return (
    <html lang="ru" className={`${display.variable} ${sans.variable}`}>
      <body
        className="min-h-screen bg-paper"
        style={{ fontFamily: "var(--font-sans-var), var(--font-sans)" }}
      >
        <div className="mx-auto flex min-h-screen max-w-xl flex-col items-center justify-center px-5 py-20 text-center">
          <p className="font-display text-6xl text-gold">404</p>
          <h1 className="mt-4 font-display text-3xl text-navy">
            Страница не найдена
          </h1>
          <Link
            href={`/${defaultLocale}`}
            className="mt-8 text-sm text-navy underline decoration-gold/60 underline-offset-4"
          >
            На главную
          </Link>
        </div>
      </body>
    </html>
  );
}
