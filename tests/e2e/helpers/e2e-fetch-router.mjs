/**
 * Preloaded into the isolated E2E `next start` process via NODE_OPTIONS.
 * Routes external integration URLs (Bitrix24, Telegram) to the local mock TCP server
 * and blocks any accidental outbound network calls to real external hosts.
 */
const mockOrigin = process.env.E2E_MOCK_ORIGIN;
const originalFetch = globalThis.fetch;

if (mockOrigin && typeof originalFetch === "function") {
  globalThis.fetch = async (input, init) => {
    const rawUrl =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;

    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();

    if (host === "api.telegram.org") {
      return originalFetch(`${mockOrigin}/telegram${parsed.pathname}${parsed.search}`, init);
    }

    if (host === "bitrix.mock.local") {
      return originalFetch(`${mockOrigin}${parsed.pathname}${parsed.search}`, init);
    }

    const isLoopback =
      host === "127.0.0.1" || host === "localhost" || host === "::1" || host === "[::1]";
    if (!isLoopback) {
      throw new Error(
        `[e2e-isolation] Blocked outbound HTTP request to external host "${host}" (${rawUrl})`
      );
    }

    return originalFetch(input, init);
  };
}
