import clsx from "clsx";
import Link from "next/link";

const variants = {
  primary:
    "bg-navy text-white hover:bg-navy-soft border border-transparent",
  gold: "bg-gold text-navy hover:bg-gold-light border border-transparent",
  outline:
    "border border-navy/20 text-navy hover:border-gold hover:text-gold-dim bg-transparent",
  outlineLight:
    "border border-white/25 text-white hover:border-gold hover:text-gold bg-transparent",
  ghost: "text-muted underline underline-offset-4 hover:text-navy bg-transparent",
  goldOutline:
    "border border-gold/70 text-gold hover:bg-gold hover:text-navy bg-transparent",
} as const;

type Variant = keyof typeof variants;

type Common = {
  children: React.ReactNode;
  className?: string;
  variant?: Variant;
  fullWidth?: boolean;
};

type ButtonAsButton = Common &
  React.ButtonHTMLAttributes<HTMLButtonElement> & {
    href?: undefined;
  };

type ButtonAsLink = Common & {
  href: string;
  target?: string;
  rel?: string;
  onClick?: React.MouseEventHandler<HTMLAnchorElement>;
};

function isExternalHref(href: string) {
  return /^(https?:|tel:|mailto:|wa\.me)/i.test(href) || href.startsWith("//");
}

export function Button({
  children,
  className,
  variant = "primary",
  fullWidth,
  ...props
}: ButtonAsButton | ButtonAsLink) {
  const classes = clsx(
    "inline-flex items-center justify-center px-5 py-3 text-sm transition disabled:opacity-50",
    variants[variant],
    fullWidth && "w-full",
    className
  );

  if ("href" in props && props.href) {
    const { href, target, rel, onClick } = props;
    if (isExternalHref(href)) {
      return (
        <a href={href} target={target} rel={rel} onClick={onClick} className={classes}>
          {children}
        </a>
      );
    }
    return (
      <Link href={href} target={target} rel={rel} onClick={onClick} className={classes}>
        {children}
      </Link>
    );
  }

  const buttonProps = props as ButtonAsButton;
  return (
    <button
      {...buttonProps}
      type={buttonProps.type || "button"}
      className={classes}
    >
      {children}
    </button>
  );
}
