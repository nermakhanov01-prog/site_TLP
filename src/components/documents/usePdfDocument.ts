"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getPdfDictionary } from "@/core/pdf/dictionary";
import type { PdfGenerateRequest, PdfLocale } from "@/core/pdf/types";

export type PdfArtifact = {
  key: string;
  blob: Blob;
  url: string;
  filename: string;
};

type UsePdfDocumentOptions = {
  locale: PdfLocale;
  onUnauthorized?: () => void;
};

/** How many generated documents we keep in memory (blob URLs) per dialog session. */
const MAX_CACHED_ARTIFACTS = 4;

function parseFilenameFromHeaders(res: Response, fallback: string): string {
  const custom = res.headers.get("x-pdf-filename");
  if (custom && /^[a-zA-Z0-9._-]+$/.test(custom)) return custom;

  const disposition = res.headers.get("content-disposition") || "";
  const utf8Match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1]);
    } catch {
      // fall through
    }
  }
  const plainMatch = disposition.match(/filename="([^"]+)"/i);
  if (plainMatch?.[1]) return plainMatch[1];
  return fallback;
}

function mapApiError(
  status: number,
  code: string | undefined,
  serverMessage: string | undefined,
  locale: PdfLocale
): string {
  const ui = getPdfDictionary(locale).ui;
  if (status === 401 || code === "unauthorized") return ui.errorUnauthorized;
  if (status === 429 || code === "rate_limited") return ui.errorRateLimited;
  if (status === 503 || code === "busy") return ui.errorBusy;
  if (status === 404 || code === "not_found") return ui.errorNotFound;
  if (code === "limit_exceeded" || status === 413) {
    return serverMessage || ui.errorLimitExceeded;
  }
  return serverMessage || ui.errorGeneric;
}

/**
 * Client-side PDF orchestration.
 *
 * - Requests are keyed by their payload. Identical in-flight requests are de-duplicated.
 * - Different requests may run concurrently (e.g. preview for one set of options while the
 *   user downloads another). Nothing is silently dropped: each call resolves to its own result.
 * - The "shown" artifact is always the one for the most recently requested payload.
 * - `revoke()` (dialog close) bumps a generation counter so that late responses from an
 *   old session are discarded instead of resurrecting blob URLs or state.
 */
export function usePdfDocument({
  locale,
  onUnauthorized,
}: UsePdfDocumentOptions) {
  const [error, setError] = useState("");
  const [artifact, setArtifact] = useState<PdfArtifact | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  const cacheRef = useRef(new Map<string, PdfArtifact>());
  const pendingRef = useRef(new Map<string, Promise<PdfArtifact | null>>());
  const controllersRef = useRef(new Set<AbortController>());
  const latestKeyRef = useRef<string | null>(null);
  const shownKeyRef = useRef<string | null>(null);
  const generationRef = useRef(0);

  // Keep the latest callback without making ensurePdf unstable.
  const onUnauthorizedRef = useRef(onUnauthorized);
  useEffect(() => {
    onUnauthorizedRef.current = onUnauthorized;
  }, [onUnauthorized]);

  const releaseAll = useCallback(() => {
    generationRef.current += 1;
    for (const controller of controllersRef.current) controller.abort();
    controllersRef.current.clear();
    pendingRef.current.clear();
    for (const entry of cacheRef.current.values()) {
      URL.revokeObjectURL(entry.url);
    }
    cacheRef.current.clear();
    latestKeyRef.current = null;
    shownKeyRef.current = null;
  }, []);

  const revoke = useCallback(() => {
    releaseAll();
    setPendingCount(0);
    setArtifact(null);
    setError("");
  }, [releaseAll]);

  // Free blob URLs and abort requests on unmount.
  useEffect(() => {
    return () => {
      releaseAll();
    };
  }, [releaseAll]);

  const evictOldEntries = useCallback(() => {
    const cache = cacheRef.current;
    for (const [key, entry] of cache) {
      if (cache.size <= MAX_CACHED_ARTIFACTS) break;
      // Never revoke the URL that is currently displayed or requested last.
      if (key === latestKeyRef.current || key === shownKeyRef.current) continue;
      URL.revokeObjectURL(entry.url);
      cache.delete(key);
    }
  }, []);

  const showArtifact = useCallback((next: PdfArtifact) => {
    shownKeyRef.current = next.key;
    setArtifact(next);
  }, []);

  const ensurePdf = useCallback(
    (request: PdfGenerateRequest): Promise<PdfArtifact | null> => {
      const requestKey = JSON.stringify(request);
      latestKeyRef.current = requestKey;

      const cached = cacheRef.current.get(requestKey);
      if (cached) {
        // Refresh LRU position.
        cacheRef.current.delete(requestKey);
        cacheRef.current.set(requestKey, cached);
        showArtifact(cached);
        setError("");
        return Promise.resolve(cached);
      }

      const inFlight = pendingRef.current.get(requestKey);
      if (inFlight) return inFlight;

      const generation = generationRef.current;
      const controller = new AbortController();
      controllersRef.current.add(controller);
      setPendingCount((count) => count + 1);
      setError("");

      const promise = (async (): Promise<PdfArtifact | null> => {
        try {
          const res = await fetch("/api/documents/pdf", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: requestKey,
            cache: "no-store",
            signal: controller.signal,
          });
          if (generation !== generationRef.current) return null;

          if (!res.ok) {
            const payload = (await res.json().catch(() => ({}))) as {
              error?: string;
              message?: string;
            };
            if (res.status === 401) {
              onUnauthorizedRef.current?.();
            }
            setError(
              mapApiError(res.status, payload.error, payload.message, locale)
            );
            return null;
          }

          const blob = await res.blob();
          if (generation !== generationRef.current) return null;

          const filename = parseFilenameFromHeaders(
            res,
            `Turan_${request.templateId}.pdf`
          );
          const next: PdfArtifact = {
            key: requestKey,
            blob,
            url: URL.createObjectURL(blob),
            filename,
          };
          cacheRef.current.set(requestKey, next);
          evictOldEntries();
          if (latestKeyRef.current === requestKey) {
            showArtifact(next);
          }
          return next;
        } catch (err) {
          if ((err as { name?: string })?.name === "AbortError") return null;
          if (generation === generationRef.current) {
            setError(getPdfDictionary(locale).ui.errorGeneric);
          }
          return null;
        } finally {
          controllersRef.current.delete(controller);
          if (generation === generationRef.current) {
            pendingRef.current.delete(requestKey);
            setPendingCount((count) => Math.max(0, count - 1));
          }
        }
      })();

      pendingRef.current.set(requestKey, promise);
      return promise;
    },
    [locale, evictOldEntries, showArtifact]
  );

  const download = useCallback(
    async (request: PdfGenerateRequest) => {
      const ready = await ensurePdf(request);
      if (!ready) return false;
      const a = document.createElement("a");
      a.href = ready.url;
      a.download = ready.filename;
      a.rel = "noopener noreferrer";
      document.body.appendChild(a);
      a.click();
      a.remove();
      return true;
    },
    [ensurePdf]
  );

  const print = useCallback(
    async (request: PdfGenerateRequest) => {
      const ready = await ensurePdf(request);
      if (!ready) return false;

      const iframe = document.createElement("iframe");
      iframe.style.position = "fixed";
      iframe.style.right = "0";
      iframe.style.bottom = "0";
      iframe.style.width = "0";
      iframe.style.height = "0";
      iframe.style.border = "0";
      iframe.src = ready.url;
      document.body.appendChild(iframe);

      iframe.onload = () => {
        try {
          iframe.contentWindow?.focus();
          iframe.contentWindow?.print();
        } catch {
          window.open(ready.url, "_blank", "noopener,noreferrer");
        }
        window.setTimeout(() => iframe.remove(), 60_000);
      };
      return true;
    },
    [ensurePdf]
  );

  const canShareFiles = useCallback((): boolean => {
    if (typeof navigator === "undefined" || typeof navigator.canShare !== "function") {
      return false;
    }
    try {
      const probe = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], "probe.pdf", {
        type: "application/pdf",
      });
      return navigator.canShare({ files: [probe] });
    } catch {
      return false;
    }
  }, []);

  const share = useCallback(
    async (request: PdfGenerateRequest) => {
      const ready = await ensurePdf(request);
      if (!ready) return false;
      try {
        const file = new File([ready.blob], ready.filename, {
          type: "application/pdf",
        });
        if (navigator.canShare?.({ files: [file] })) {
          await navigator.share({
            files: [file],
            title: ready.filename,
          });
          return true;
        }
      } catch (err) {
        // User dismissed the share sheet: nothing else to do.
        if ((err as { name?: string })?.name === "AbortError") {
          return false;
        }
        // Otherwise (e.g. Safari "must be initiated from a user gesture" after an await)
        // fall through to a plain download, which does not need transient activation.
      }
      return download(request);
    },
    [ensurePdf, download]
  );

  return {
    loading: pendingCount > 0,
    error,
    artifact,
    ensurePdf,
    download,
    print,
    share,
    canShareFiles,
    revoke,
  };
}
