import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHero } from "@/components/PageHero";
import { ShopCatalog } from "@/components/ShopCatalog";
import { Container } from "@/components/ui/Container";
import { getDictionary, isLocale } from "@/lib/i18n";
import { getActiveProducts } from "@/lib/products";

export const dynamic = "force-dynamic";

type Props = {
  params: Promise<{ locale: string }>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { locale } = await params;
  if (!isLocale(locale)) return {};
  const dict = getDictionary(locale);
  return {
    title: dict.shop.title,
    description: dict.shop.subtitle,
  };
}

export default async function ShopPage({ params }: Props) {
  const { locale } = await params;
  if (!isLocale(locale)) notFound();
  const dict = getDictionary(locale);
  const products = await getActiveProducts();

  return (
    <>
      <PageHero
        eyebrow={dict.nav.shop}
        title={dict.shop.title}
        subtitle={dict.shop.subtitle}
      />
      <section className="bg-paper py-14 md:py-20">
        <Container wide>
          {products.length === 0 ? (
            <p className="text-muted">{dict.shop.empty}</p>
          ) : (
            <ShopCatalog products={products} dict={dict} locale={locale} />
          )}
        </Container>
      </section>
    </>
  );
}
