import clsx from "clsx";

type Props = {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
  className?: string;
  light?: boolean;
};

export function SectionHeading({
  title,
  subtitle,
  action,
  className,
  light,
}: Props) {
  return (
    <div
      className={clsx(
        "flex flex-col gap-4 md:flex-row md:items-end md:justify-between",
        className
      )}
    >
      <div className="max-w-2xl">
        <h2
          className={clsx(
            "font-display text-3xl leading-tight md:text-5xl",
            light ? "text-white" : "text-navy"
          )}
        >
          {title}
        </h2>
        {subtitle ? (
          <p
            className={clsx(
              "mt-4 text-base leading-relaxed",
              light ? "text-white/65" : "text-muted"
            )}
          >
            {subtitle}
          </p>
        ) : null}
      </div>
      {action}
    </div>
  );
}
