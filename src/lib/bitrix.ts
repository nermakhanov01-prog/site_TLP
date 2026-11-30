export type LeadPayload = {
  name: string;
  phone: string;
  message?: string;
  locale: string;
  source: string;
  answers?: Record<string, string>;
};

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendLeadToBitrix(payload: LeadPayload) {
  const webhook = process.env.BITRIX24_WEBHOOK_URL?.trim();

  const comments = [
    `Источник: ${payload.source}`,
    `Язык: ${payload.locale}`,
    payload.message ? `Сообщение: ${payload.message}` : null,
    payload.answers
      ? Object.entries(payload.answers)
          .map(([key, value]) => `${key}: ${value}`)
          .join("\n")
      : null,
  ]
    .filter(Boolean)
    .join("\n");

  if (!webhook) {
    console.info("[lead:local-only]", {
      ...payload,
      comments,
      at: new Date().toISOString(),
    });
    return { ok: true as const, mode: "fallback" as const };
  }

  const body = {
    fields: {
      TITLE: `Заявка с сайта — ${payload.name}`,
      NAME: payload.name,
      PHONE: [{ VALUE: payload.phone, VALUE_TYPE: "WORK" }],
      COMMENTS: comments,
      SOURCE_ID: "WEB",
      SOURCE_DESCRIPTION: payload.source,
    },
  };

  // Bitrix24 incoming webhooks enforce a 2 req/sec burst limit — retry transient 429/5xx/network errors,
  // while failing fast on permanent 4xx configuration errors.
  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    let shouldRetry = false;
    try {
      const response = await fetch(webhook, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(8_000),
      });

      const data = (await response.json().catch(() => null)) as
        | { result?: unknown; error?: unknown; error_description?: unknown }
        | null;
      const apiError =
        data && typeof data.error === "string" && data.error.trim()
          ? data.error.trim()
          : null;

      if (response.ok && !apiError) {
        return {
          ok: true as const,
          mode: "bitrix" as const,
          bitrixLeadId:
            typeof data?.result === "number" || typeof data?.result === "string"
              ? String(data.result)
              : undefined,
        };
      }

      const desc =
        data && typeof data.error_description === "string"
          ? data.error_description
          : "";
      const text = apiError
        ? `${apiError}${desc ? `: ${desc}` : ""}`
        : await response.text().catch(() => "");
      shouldRetry =
        response.status === 429 ||
        response.status >= 500 ||
        apiError === "QUERY_LIMIT_EXCEEDED" ||
        apiError === "INTERNAL_SERVER_ERROR";
      lastError = new Error(
        `Bitrix24 error: ${response.status} ${text.slice(0, 200)}`
      );
    } catch (error) {
      // Network timeout / DNS / socket reset — retryable
      shouldRetry = true;
      lastError = error;
    }

    if (!shouldRetry || attempt === maxAttempts) {
      throw lastError instanceof Error
        ? lastError
        : new Error("Bitrix24 delivery failed");
    }

    await sleep(350 * attempt + Math.floor(Math.random() * 200));
  }

  throw lastError instanceof Error
    ? lastError
    : new Error("Bitrix24 delivery failed");
}
