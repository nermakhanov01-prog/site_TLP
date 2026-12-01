"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { getPdfDictionary } from "@/core/pdf/dictionary";
import type { PdfGenerateRequest, PdfLocale } from "@/core/pdf/types";
import {
  formatErrorWithRequestId,
  parseApiErrorResponse,
  parseNetworkError,
  type ParsedApiError,
} from "@/lib/api/client";

export type PdfArtifact = {
  key: string;
  blob: Blob;
  url: string;
  filename: string;
};

export type PdfPrintResult =
  | { status: "dialog_opened"; message: string }
  | { status: "popup_blocked"; message: string; fallbackUrl: string; filename: string }
  | { status: "error"; message: string; fallbackUrl?: string; filename?: string };

type UsePdfDocumentOptions = {
  locale: PdfLocale;
  onUnauthorized?: () => void;
};

/** How many generated documents we keep in memory (blob URLs) per dialog session. */
const MAX_CACHED_ARTIFACTS = 4;
const PRINT_LOAD_TIMEOUT_MS = 10_000;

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

function mapApiError(parsed: ParsedApiError, locale: PdfLocale): string {
  const ui = getPdfDictionary(locale).ui;
  if (parsed.status === 401 || parsed.code === "unauthorized") {
    return ui.errorUnauthorized;
  }
  if (parsed.status === 403 || parsed.code === "forbidden") {
    return ui.errorForbidden;
  }
  if (parsed.status === 429 || parsed.code === "rate_limited") {
    return parsed.retryAfterSec
      ? locale === "kk"
        ? `PDF жасау сұраулары тым көп. ${parsed.retryAfterSec} секундтан кейін қайталаңыз.`
        : `Слишком много запросов на генерацию PDF. Повторите через ${parsed.retryAfterSec} сек.`
      : ui.errorRateLimited;
  }
  if (parsed.status === 503 || parsed.code === "busy") {
    return ui.errorBusy;
  }
  if (parsed.status === 404 || parsed.code === "not_found") {
    return ui.errorNotFound;
  }
  if (parsed.code === "limit_exceeded" || parsed.status === 413) {
    return formatErrorWithRequestId({
      message: parsed.message || ui.errorLimitExceeded,
      requestId: parsed.requestId,
    });
  }
  return formatErrorWithRequestId({
    message: parsed.message || ui.errorGeneric,
    requestId: parsed.requestId,
  });
}

/**
 * Waits until the hidden iframe finishes loading the PDF artifact and actually invokes
 * the browser's print dialog. Never claims physical printing completed; falls back to
 * `window.open` and explicitly reports popup blocking so UI can offer Open/Download.
 */
function invokeIframePrint(
  artifact: PdfArtifact,
  locale: PdfLocale,
  isStale: () => boolean
): Promise<PdfPrintResult> {
  const ui = getPdfDictionary(locale).ui;

  return new Promise((resolve) => {
    if (typeof document === "undefined" || typeof window === "undefined") {
      resolve({ status: "error", message: ui.printErrorNotice });
      return;
    }

    const iframe = document.createElement("iframe");
    iframe.style.position = "fixed";
    iframe.style.right = "0";
    iframe.style.bottom = "0";
    iframe.style.width = "0";
    iframe.style.height = "0";
    iframe.style.border = "0";
    iframe.setAttribute("aria-hidden", "true");

    let settled = false;
    let loadTimer: number | null = null;

    const cleanupIframe = (delayMs = 0) => {
      if (loadTimer !== null) {
        window.clearTimeout(loadTimer);
        loadTimer = null;
      }
      const removeNow = () => {
        iframe.onload = null;
        iframe.onerror = null;
        if (iframe.isConnected) iframe.remove();
      };
      if (delayMs > 0) {
        window.setTimeout(removeNow, delayMs);
      } else {
        removeNow();
      }
    };

    const tryWindowFallback = (): PdfPrintResult => {
      cleanupIframe(0);
      const popup = window.open(artifact.url, "_blank", "noopener,noreferrer");
      if (!popup) {
        return {
          status: "popup_blocked",
          message: ui.printPopupBlockedNotice,
          fallbackUrl: artifact.url,
          filename: artifact.filename,
        };
      }
      return {
        status: "dialog_opened",
        message: ui.printDialogOpenedNotice,
      };
    };

    const finish = (result: PdfPrintResult) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    loadTimer = window.setTimeout(() => {
      if (settled) return;
      if (isStale()) {
        cleanupIframe(0);
        finish({ status: "error", message: ui.printErrorNotice });
        return;
      }
      finish(tryWindowFallback());
    }, PRINT_LOAD_TIMEOUT_MS);

    iframe.onerror = () => {
      if (settled) return;
      finish(tryWindowFallback());
    };

    iframe.onload = () => {
      if (settled) return;
      if (isStale()) {
        cleanupIframe(0);
        finish({ status: "error", message: ui.printErrorNotice });
        return;
      }
      if (loadTimer !== null) {
        window.clearTimeout(loadTimer);
        loadTimer = null;
      }
      try {
        const win = iframe.contentWindow;
        if (!win || typeof win.print !== "function") {
          finish(tryWindowFallback());
          return;
        }
        win.focus();
        win.print();
        // Keep iframe mounted briefly so the browser print spooler can read it.
        cleanupIframe(60_000);
        finish({
          status: "dialog_opened",
          message: ui.printDialogOpenedNotice,
        });
      } catch {
        finish(tryWindowFallback());
      }
    };

    iframe.src = artifact.url;
    document.body.appendChild(iframe);
  });
}

/**
 * Client-side PDF orchestration.
 *
 * - Requests are keyed by their payload. Identical in-flight requests are de-duplicated.
 * - Different requests may run concurrently. Nothing is silently dropped.
 * - The "shown" artifact is always the one for the most recently requested payload.
 * - `revoke()` (dialog close) bumps a generation counter so late responses are discarded.
 */
export function usePdfDocument({
  locale,
  onUnauthorized,
}: UsePdfDocumentOptions) {
  const [error, setError] = useState("");
  const [printFeedback, setPrintFeedback] = useState<PdfPrintResult | null>(null);
  const [printing, setPrinting] = useState(false);
  const [artifact, setArtifact] = useState<PdfArtifact | null>(null);
  const [pendingCount, setPendingCount] = useState(0);

  const cacheRef = useRef(new Map<string, PdfArtifact>());
  const pendingRef = useRef(new Map<string, Promise<PdfArtifact | null>>());
  const controllersRef = useRef(new Set<AbortController>());
  const latestKeyRef = useRef<string | null>(null);
  const shownKeyRef = useRef<string | null>(null);
  const generationRef = useRef(0);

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
    setPrinting(false);
    setArtifact(null);
    setError("");
    setPrintFeedback(null);
  }, [releaseAll]);

  useEffect(() => {
    return () => {
      releaseAll();
    };
  }, [releaseAll]);

  const evictOldEntries = useCallback(() => {
    const cache = cacheRef.current;
    for (const [key, entry] of cache) {
      if (cache.size <= MAX_CACHED_ARTIFACTS) break;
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
      setPrintFeedback(null);

      const cached = cacheRef.current.get(requestKey);
      if (cached) {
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
            const parsed = await parseApiErrorResponse(res, locale);
            if (res.status === 401) {
              onUnauthorizedRef.current?.();
            }
            setError(mapApiError(parsed, locale));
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
            setError(parseNetworkError(err, locale).message);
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
    async (request: PdfGenerateRequest): Promise<PdfPrintResult> => {
      const generation = generationRef.current;
      setPrintFeedback(null);
      setPrinting(true);
      try {
        const ready = await ensurePdf(request);
        if (!ready || generation !== generationRef.current) {
          const ui = getPdfDictionary(locale).ui;
          return { status: "error", message: ui.printErrorNotice };
        }
        const result = await invokeIframePrint(
          ready,
          locale,
          () => generation !== generationRef.current
        );
        if (generation === generationRef.current) {
          setPrintFeedback(result);
        }
        return result;
      } finally {
        if (generation === generationRef.current) {
          setPrinting(false);
        }
      }
    },
    [ensurePdf, locale]
  );

  const canShareFiles = useCallback((): boolean => {
    if (
      typeof navigator === "undefined" ||
      typeof navigator.canShare !== "function"
    ) {
      return false;
    }
    try {
      const probe = new File(
        [new Uint8Array([0x25, 0x50, 0x44, 0x46])],
        "probe.pdf",
        {
          type: "application/pdf",
        }
      );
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
        if ((err as { name?: string })?.name === "AbortError") {
          return false;
        }
      }
      return download(request);
    },
    [ensurePdf, download]
  );

  return {
    loading: pendingCount > 0,
    printing,
    error,
    printFeedback,
    clearPrintFeedback: () => setPrintFeedback(null),
    artifact,
    ensurePdf,
    download,
    print,
    share,
    canShareFiles,
    revoke,
  };
}
