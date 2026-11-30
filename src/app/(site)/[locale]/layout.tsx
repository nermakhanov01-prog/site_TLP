import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CartDrawer } from "@/components/CartDrawer";
import { CartProvider } from "@/components/CartProvider";
import { ChatWidget } from "@/components/ChatWidget";
import { Header } from "@/components/Header";
import { Footer } from "@/components/Footer";
import { display, sans } from "@/lib/fonts";
import { getDictionary, isLocale } from "@/lib/i18n";
import { locales } from "@/lib/site";
import "../../globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://turanlaw.kz"),
  title: {
    default: "Turan Law Partners — долги, кредиты, банкротство",
    template: "%s | Turan Law Partners",
  },
  description:
    "Юридическая помощь гражданам Казахстана: кредитная задолженность, реструктуризация, банкротство физических лиц. Астана.",
  openGraph: {
    type: "website",
    locale: "ru_KZ",
    siteName: "Turan Law Partners",
  },
};

type Props = {
  children: React.ReactNode;
  params: Promise<{ locale: string }>;
};

export function generateStaticParams() {
  return locales.map((locale) => ({ locale }));
}

/** /en and other unknown locales → global 404, not a broken root layout. */
export const dynamicParams = false;

export default async function LocaleLayout({ children, params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();

  const dict = getDictionary(locale);
  const htmlLang = locale === "kk" ? "kk" : "ru";

  return (
    <html lang={htmlLang} className={`${display.variable} ${sans.variable}`}>
      <body
        className="min-h-screen"
        style={{
          fontFamily: "var(--font-sans-var), var(--font-sans)",
        }}
      >
        <CartProvider>
          <div className="flex min-h-screen flex-col">
            <Header locale={locale} dict={dict} />
            <main className="flex-1">{children}</main>
            <Footer locale={locale} dict={dict} />
            <CartDrawer locale={locale} dict={dict} />
            <ChatWidget locale={locale} dict={dict} />
          </div>
        </CartProvider>
      </body>
    </html>
  );
}
