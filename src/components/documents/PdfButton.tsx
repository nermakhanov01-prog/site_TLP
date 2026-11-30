"use client";

import clsx from "clsx";

type Props = {
  label?: string;
  onClick: () => void;
  disabled?: boolean;
  variant?: "primary" | "outline";
  className?: string;
};

export function PdfButton({
  label = "PDF",
  onClick,
  disabled,
  variant = "outline",
  className,
}: Props) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={clsx(
        "inline-flex items-center justify-center gap-1.5 px-3 py-2 text-sm transition disabled:opacity-45",
        variant === "primary"
          ? "bg-navy text-white hover:bg-navy-soft"
          : "border border-navy/25 bg-white text-navy hover:border-gold hover:text-gold-dim",
        className
      )}
    >
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden
      >
        <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
        <polyline points="14 2 14 8 20 8" />
        <line x1="8" y1="13" x2="16" y2="13" />
        <line x1="8" y1="17" x2="13" y2="17" />
      </svg>
      <span>{label}</span>
    </button>
  );
}
