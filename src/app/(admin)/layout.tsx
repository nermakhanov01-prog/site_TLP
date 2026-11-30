import type { Metadata } from "next";
import { display, sans } from "@/lib/fonts";
import "../globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://turanlaw.kz"),
  title: "Админка | Turan Law Partners",
  robots: { index: false, follow: false },
};

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="ru" className={`${display.variable} ${sans.variable}`}>
      <body
        className="min-h-screen bg-paper"
        style={{
          fontFamily: "var(--font-sans-var), var(--font-sans)",
        }}
      >
        <div className="border-b border-line bg-navy px-5 py-4 text-white md:px-8">
          <p className="font-display text-2xl text-gold">Turan</p>
          <p className="text-xs uppercase tracking-[0.25em] text-white/60">
            Admin
          </p>
        </div>
        <div className="px-5 py-10 md:px-8">{children}</div>
      </body>
    </html>
  );
}
