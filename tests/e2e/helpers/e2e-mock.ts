import http from "node:http";
import type { AddressInfo } from "node:net";

export type MockExternalMode =
  | "ok"
  | "http_503"
  | "http_429"
  | "malformed_json"
  | "timeout";

export type MockExternalState = {
  openaiMode: MockExternalMode;
  bitrixMode: MockExternalMode;
  telegramMode: MockExternalMode;
  openaiDelayMs: number;
  bitrixDelayMs: number;
  telegramDelayMs: number;
  openaiReplyText: string;
  openaiRequests: Array<{ url: string; body: Record<string, unknown> }>;
  bitrixLeads: Array<{ id: string; fields: Record<string, unknown> }>;
  bitrixRequests: Array<{ url: string; body: Record<string, unknown> }>;
  telegramMessages: Array<{ chatId: string; text: string }>;
  telegramRequests: Array<{ url: string; body: Record<string, unknown> }>;
};

export type MockExternalServer = {
  baseUrl: string;
  state: MockExternalState;
  reset: () => void;
  close: () => Promise<void>;
};

export async function startE2eMockServer(): Promise<MockExternalServer> {
  const state: MockExternalState = {
    openaiMode: "ok",
    bitrixMode: "ok",
    telegramMode: "ok",
    openaiDelayMs: 0,
    bitrixDelayMs: 0,
    telegramDelayMs: 0,
    openaiReplyText: "Консультация E2E OpenAI: оцените реструктуризацию и график платежей.",
    openaiRequests: [],
    bitrixLeads: [],
    bitrixRequests: [],
    telegramMessages: [],
    telegramRequests: [],
  };

  let leadSeq = 1000;
  let tgSeq = 5000;

  const readJsonBody = async (
    req: http.IncomingMessage
  ): Promise<Record<string, unknown>> => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const text = Buffer.concat(chunks).toString("utf8");
    if (!text.trim()) return {};
    try {
      return JSON.parse(text) as Record<string, unknown>;
    } catch {
      return { raw: text };
    }
  };

  const server = http.createServer(async (req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    const body = await readJsonBody(req);

    if (urlPath === "/openai/v1/chat/completions") {
      state.openaiRequests.push({ url: urlPath, body });
      if (state.openaiDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.openaiDelayMs));
      }
      if (state.openaiMode === "timeout") {
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.openaiMode === "http_503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Service unavailable" } }));
        return;
      }
      if (state.openaiMode === "http_429") {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "15" });
        res.end(JSON.stringify({ error: { message: "Rate limit exceeded" } }));
        return;
      }
      if (state.openaiMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><body>Upstream gateway error</body></html>");
        return;
      }

      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-e2e-mock",
          model: "gpt-4o-mini",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: state.openaiReplyText,
              },
            },
          ],
          usage: { prompt_tokens: 42, completion_tokens: 21, total_tokens: 63 },
        })
      );
      return;
    }

    if (urlPath.startsWith("/bitrix/") && urlPath.endsWith("/crm.lead.add.json")) {
      state.bitrixRequests.push({ url: urlPath, body });
      if (state.bitrixDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.bitrixDelayMs));
      }
      if (state.bitrixMode === "timeout") {
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.bitrixMode === "http_503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "BACKEND_UNAVAILABLE" }));
        return;
      }
      if (state.bitrixMode === "http_429") {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "12" });
        res.end(JSON.stringify({ error: "QUERY_LIMIT_EXCEEDED" }));
        return;
      }
      if (state.bitrixMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("not-json");
        return;
      }

      leadSeq += 1;
      const fields = (body.fields as Record<string, unknown>) || {};
      state.bitrixLeads.push({ id: String(leadSeq), fields });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ result: leadSeq }));
      return;
    }

    if (urlPath.startsWith("/telegram/") && urlPath.endsWith("/sendMessage")) {
      state.telegramRequests.push({ url: urlPath, body });
      if (state.telegramDelayMs > 0) {
        await new Promise((r) => setTimeout(r, state.telegramDelayMs));
      }
      if (state.telegramMode === "timeout") {
        await new Promise((r) => setTimeout(r, 10_000));
        return;
      }
      if (state.telegramMode === "http_503") {
        res.writeHead(503, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: false, error_code: 503, description: "Bad Gateway" }));
        return;
      }
      if (state.telegramMode === "http_429") {
        res.writeHead(429, { "content-type": "application/json", "retry-after": "7" });
        res.end(
          JSON.stringify({
            ok: false,
            error_code: 429,
            description: "Too Many Requests",
            parameters: { retry_after: 7 },
          })
        );
        return;
      }
      if (state.telegramMode === "malformed_json") {
        res.writeHead(200, { "content-type": "text/plain" });
        res.end("{broken");
        return;
      }

      tgSeq += 1;
      state.telegramMessages.push({
        chatId: String(body.chat_id || ""),
        text: String(body.text || ""),
      });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, result: { message_id: tgSeq } }));
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "mock_not_found", url: urlPath }));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => resolve());
  });

  const addr = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    state,
    reset: () => {
      state.openaiMode = "ok";
      state.bitrixMode = "ok";
      state.telegramMode = "ok";
      state.openaiDelayMs = 0;
      state.bitrixDelayMs = 0;
      state.telegramDelayMs = 0;
      state.openaiRequests.length = 0;
      state.bitrixLeads.length = 0;
      state.bitrixRequests.length = 0;
      state.telegramMessages.length = 0;
      state.telegramRequests.length = 0;
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
