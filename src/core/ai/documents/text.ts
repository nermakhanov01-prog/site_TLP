import { AIAbortError } from "../errors";
import { DocumentError } from "./errors";

export function normalizeText(raw: string): string {
  return raw
    .replace(/\u0000/g, "")
    .replace(/[ \t\f\v\u00a0]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function clipText(
  text: string,
  maxChars: number
): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars).trimEnd(), truncated: true };
}

export function withTimeout<T>(
  promise: Promise<T>,
  ms: number,
  signal?: AbortSignal
): Promise<T> {
  if (signal?.aborted) {
    return Promise.reject(new AIAbortError());
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;

  const race = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DocumentError("timeout")), ms);
    if (signal) {
      onAbort = () => reject(new AIAbortError());
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });

  return Promise.race([promise, race]).finally(() => {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) {
      signal.removeEventListener("abort", onAbort);
    }
  });
}
