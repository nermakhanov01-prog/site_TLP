"use client";

import { useCart } from "@/components/CartProvider";

type Props = {
  label: string;
};

export function CartButton({ label }: Props) {
  const { count, setOpen, ready } = useCart();

  return (
    <button
      type="button"
      onClick={() => setOpen(true)}
      className="relative inline-flex items-center gap-2 text-sm text-white/90 transition hover:text-gold"
      aria-label={label}
    >
      <span className="hidden sm:inline">{label}</span>
      <span className="relative inline-flex h-9 w-9 items-center justify-center border border-white/20">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden
        >
          <path
            d="M6 6h15l-1.5 9h-12L6 6Z"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <path
            d="M6 6 5 3H2"
            stroke="currentColor"
            strokeWidth="1.5"
            strokeLinecap="round"
          />
          <circle cx="9" cy="20" r="1.2" fill="currentColor" />
          <circle cx="18" cy="20" r="1.2" fill="currentColor" />
        </svg>
        {ready && count > 0 && (
          <span className="absolute -right-1.5 -top-1.5 flex h-5 min-w-5 items-center justify-center bg-gold px-1 text-[10px] font-semibold text-navy">
            {count}
          </span>
        )}
      </span>
    </button>
  );
}
