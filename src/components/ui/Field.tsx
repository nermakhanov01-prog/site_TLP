import clsx from "clsx";

type Props = {
  label: string;
  children: React.ReactNode;
  className?: string;
};

export function Field({ label, children, className }: Props) {
  return (
    <label className={clsx("block", className)}>
      <span className="mb-2 block text-xs uppercase tracking-[0.15em] text-muted">
        {label}
      </span>
      {children}
    </label>
  );
}

export const fieldControlClass =
  "w-full border border-line bg-paper px-4 py-3 text-sm text-navy outline-none transition focus:border-gold";
