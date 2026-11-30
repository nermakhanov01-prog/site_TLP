"use client";

import { Button } from "@/components/ui/Button";

type Props = {
  label: string;
  loadingLabel: string;
  loading: boolean;
  disabled?: boolean;
  onClick: () => void;
  className?: string;
};

export function PdfDownloadButton({
  label,
  loadingLabel,
  loading,
  disabled,
  onClick,
  className,
}: Props) {
  return (
    <Button
      type="button"
      variant="primary"
      disabled={loading || disabled}
      onClick={onClick}
      className={className}
    >
      {loading ? loadingLabel : label}
    </Button>
  );
}
