"use client";

import { Button } from "@/components/ui/Button";
import { getPdfDictionary } from "@/core/pdf/dictionary";
import type { PdfLocale } from "@/core/pdf/types";
import type { PdfArtifact } from "./usePdfDocument";

type Props = {
  artifact: PdfArtifact | null;
  outdated: boolean;
  loading: boolean;
  locale: PdfLocale;
  onDownload: () => void;
};

export function PdfPreview({
  artifact,
  outdated,
  loading,
  locale,
  onDownload,
}: Props) {
  const ui = getPdfDictionary(locale).ui;

  if (loading && !artifact) {
    return (
      <div className="flex min-h-[280px] flex-col items-center justify-center border border-line bg-ivory/60 px-6 py-10 text-center lg:min-h-[480px]">
        <p className="text-sm text-navy">{ui.generating}</p>
      </div>
    );
  }

  if (!artifact) {
    return (
      <div className="flex min-h-[220px] flex-col items-center justify-center border border-dashed border-line bg-ivory/40 px-6 py-10 text-center lg:min-h-[480px]">
        <p className="max-w-xs text-sm leading-relaxed text-muted">
          {ui.previewPlaceholder}
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      {outdated && (
        <p className="border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          {ui.previewOutdated}
        </p>
      )}

      {/* Mobile fallback: inline PDF iframes are poorly supported on iOS/Android browsers */}
      <div className="border border-line bg-white p-4 text-center md:hidden">
        <p className="text-xs font-medium text-navy">{artifact.filename}</p>
        <p className="mt-2 text-xs text-muted">{ui.mobilePreviewHint}</p>
        <div className="mt-4 flex flex-col gap-2">
          {/* Plain <a>: blob: URLs must not go through next/link's client router. */}
          <a
            href={artifact.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex w-full items-center justify-center border border-navy/20 bg-transparent px-5 py-3 text-sm text-navy transition hover:border-gold hover:text-gold-dim"
          >
            {ui.openNewTabButton}
          </a>
          <Button type="button" fullWidth onClick={onDownload}>
            {ui.downloadButton}
          </Button>
        </div>
      </div>

      {/* Desktop embedded viewer showing the exact server-generated PDF blob */}
      <div className="hidden flex-col border border-line bg-white md:flex">
        <div className="flex items-center justify-between border-b border-line bg-ivory px-3 py-2">
          <span className="truncate text-xs font-medium text-navy">
            {artifact.filename}
          </span>
          <a
            href={artifact.url}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 text-xs text-navy underline decoration-gold/70 underline-offset-2 hover:text-gold-dim"
          >
            {ui.openNewTabButton}
          </a>
        </div>
        <iframe
          title={artifact.filename}
          src={artifact.url}
          className="h-[520px] w-full bg-paper"
        />
      </div>
    </div>
  );
}
