import clsx from "clsx";

type Props = {
  children: React.ReactNode;
  className?: string;
  wide?: boolean;
};

export function Container({ children, className, wide }: Props) {
  return (
    <div
      className={clsx(
        "mx-auto w-full px-5 md:px-8",
        wide ? "max-w-7xl" : "max-w-6xl",
        className
      )}
    >
      {children}
    </div>
  );
}
