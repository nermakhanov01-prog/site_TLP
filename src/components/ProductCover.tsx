import {
  coverKeyForProduct,
  isSafeProductImageUrl,
  type Product,
} from "@/lib/product-utils";

type Props = {
  product: Pick<Product, "id" | "title" | "type" | "image" | "cover">;
  className?: string;
  compact?: boolean;
};

const THEMES: Record<
  string,
  { from: string; to: string; accent: string; label: string }
> = {
  consult: {
    from: "#0b1c39",
    to: "#1a3a6b",
    accent: "#c4a35a",
    label: "CONSULT",
  },
  negotiate: {
    from: "#132849",
    to: "#0b1c39",
    accent: "#d4b978",
    label: "TALKS",
  },
  restructure: {
    from: "#071428",
    to: "#1e3a5f",
    accent: "#c4a35a",
    label: "PLAN",
  },
  docs: {
    from: "#0e2448",
    to: "#132849",
    accent: "#d4b978",
    label: "DOCS",
  },
  bankruptcy: {
    from: "#071428",
    to: "#0b1c39",
    accent: "#c4a35a",
    label: "LAW",
  },
  guide: {
    from: "#132849",
    to: "#071428",
    accent: "#d4b978",
    label: "GUIDE",
  },
};

export function ProductCover({ product, className = "", compact }: Props) {
  const key = coverKeyForProduct(product);
  const theme = THEMES[key] || THEMES.consult;

  if (isSafeProductImageUrl(product.image)) {
    return (
      <div className={`relative overflow-hidden ${className}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={product.image}
          alt=""
          className="h-full w-full object-cover"
        />
        <div className="absolute inset-0 bg-gradient-to-t from-navy/50 to-transparent" />
      </div>
    );
  }

  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{
        background: `linear-gradient(145deg, ${theme.from} 0%, ${theme.to} 100%)`,
      }}
    >
      <div
        className="pointer-events-none absolute inset-0 opacity-30"
        style={{
          backgroundImage:
            "radial-gradient(circle at 80% 20%, rgba(196,163,90,0.35), transparent 40%), radial-gradient(circle at 10% 90%, rgba(255,255,255,0.08), transparent 35%)",
        }}
      />
      <svg
        className="pointer-events-none absolute -right-6 -top-6 h-40 w-40 opacity-20"
        viewBox="0 0 100 100"
        aria-hidden
      >
        <circle
          cx="50"
          cy="50"
          r="36"
          fill="none"
          stroke={theme.accent}
          strokeWidth="0.8"
        />
        <circle
          cx="50"
          cy="50"
          r="24"
          fill="none"
          stroke={theme.accent}
          strokeWidth="0.5"
        />
        <path
          d="M30 50h40M50 30v40"
          stroke={theme.accent}
          strokeWidth="0.6"
        />
      </svg>

      <div
        className={`relative flex h-full flex-col justify-between ${
          compact ? "p-4" : "p-5 md:p-6"
        }`}
      >
        <span className="text-[10px] uppercase tracking-[0.22em] text-white/55">
          {theme.label}
        </span>
        <p
          className={`font-display leading-none text-gold ${
            compact ? "text-4xl" : "text-5xl md:text-6xl"
          }`}
        >
          {product.title.slice(0, 1)}
        </p>
      </div>
    </div>
  );
}
