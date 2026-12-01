import { getRequestContext } from "@/lib/observability/context";
import { logger } from "@/lib/observability/logger";
import { recordOpenAiCallOutcome } from "@/lib/observability/metrics";
import { AIAbortError, AIProviderError, isAbortError } from "../errors";
import type {
  AIMessage,
  AIProvider,
  AIProviderGenerateInput,
  AIProviderGenerateOutput,
  AIToolCall,
  AnyAITool,
} from "../types";

export type OpenAIProviderOptions = {
  apiKey?: string;
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
};

type OpenAIToolCallWire = {
  id?: unknown;
  type?: unknown;
  function?: {
    name?: unknown;
    arguments?: unknown;
  };
};

type OpenAIChatResponse = {
  model?: unknown;
  choices?: Array<{
    message?: {
      content?: unknown;
      tool_calls?: unknown;
    };
  }>;
};

const FILE_PART_UNSUPPORTED_NOTE =
  "[Приложен PDF-скан, но текущая модель не умеет читать PDF напрямую. Попроси клиента прислать фото страниц (JPG/PNG) или описать суть документа.]";

function mapUserContent(
  content: Extract<AIMessage, { role: "user" }>["content"],
  supportsFileParts: boolean
) {
  if (typeof content === "string") return content;
  if (supportsFileParts) return content;
  // OpenAI-compatible gateways usually reject the `file` part: degrade it to a text note.
  return content.map((part) =>
    part.type === "file"
      ? { type: "text" as const, text: FILE_PART_UNSUPPORTED_NOTE }
      : part
  );
}

function mapMessageToWire(
  msg: AIMessage,
  supportsFileParts: boolean
): Record<string, unknown> {
  if (msg.role === "system") {
    return { role: "system", content: msg.content };
  }
  if (msg.role === "user") {
    return {
      role: "user",
      content: mapUserContent(msg.content, supportsFileParts),
    };
  }
  if (msg.role === "tool") {
    return {
      role: "tool",
      tool_call_id: msg.toolCallId,
      content: msg.content,
    };
  }
  const wire: Record<string, unknown> = {
    role: "assistant",
    content: msg.content,
  };
  if (msg.toolCalls && msg.toolCalls.length > 0) {
    wire.tool_calls = msg.toolCalls.map((tc) => ({
      id: tc.id,
      type: "function",
      function: {
        name: tc.name,
        arguments: tc.arguments,
      },
    }));
  }
  return wire;
}

function mapToolsToWire(tools: AnyAITool[]) {
  return tools.map((tool) => ({
    type: "function" as const,
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters,
    },
  }));
}

/**
 * Reasoning models need an explicit effort to stay fast, but the accepted values differ:
 * GPT-5.1+ (e.g. "gpt-5.4-mini") reject function tools unless the effort is "none",
 * while o-series / the original GPT-5 accept "low".
 * Override with OPENAI_REASONING_EFFORT (use "omit" to not send the parameter at all).
 */
function resolveReasoningEffort(model: string): string | undefined {
  const override = process.env.OPENAI_REASONING_EFFORT?.trim().toLowerCase();
  if (override) return override === "omit" ? undefined : override;
  if (/^gpt-5\.\d/i.test(model)) return "none";
  if (/^gpt-5/i.test(model) || /\bo[1-9]\b/i.test(model)) return "low";
  return undefined;
}

function parseRetryAfterSec(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const asNum = Number(trimmed);
  if (Number.isFinite(asNum) && asNum > 0) {
    return Math.min(300, Math.ceil(asNum));
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    const delta = Math.ceil((parsedDate - Date.now()) / 1000);
    if (delta > 0) return Math.min(300, delta);
  }
  return undefined;
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new AIAbortError());
  }
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AIAbortError());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function classifyHttpError(
  provider: string,
  status: number,
  errBody: string,
  retryAfterSec?: number
): AIProviderError {
  if (status === 429) {
    if (/insufficient_quota|billing_hard_limit/i.test(errBody)) {
      return new AIProviderError("budget_exceeded", {
        provider,
        status,
        retryable: false,
        message: "openai_quota_exceeded",
      });
    }
    return new AIProviderError("provider_rate_limited", {
      provider,
      status,
      retryable: true,
      retryAfterSec,
      message: "openai_rate_limited",
    });
  }
  if (status === 401 || status === 403) {
    return new AIProviderError("api_key_missing", {
      provider,
      status,
      retryable: false,
      message: `openai_auth_${status}`,
    });
  }
  if (status >= 500) {
    return new AIProviderError("provider_error", {
      provider,
      status,
      retryable: true,
      message: `openai_http_${status}`,
    });
  }
  return new AIProviderError("provider_error", {
    provider,
    status,
    retryable: false,
    message: `openai_http_${status}`,
  });
}

export class OpenAIProvider implements AIProvider {
  readonly name = "openai";
  private readonly options: OpenAIProviderOptions;

  constructor(options: OpenAIProviderOptions = {}) {
    this.options = options;
  }

  private resolveApiKey(): string {
    return (this.options.apiKey ?? process.env.OPENAI_API_KEY ?? "").trim();
  }

  private resolveBaseUrl(): string {
    const raw =
      this.options.baseUrl ??
      process.env.OPENAI_BASE_URL ??
      "https://api.openai.com/v1";
    return raw.trim().replace(/\/+$/, "");
  }

  private resolveModel(): string {
    return (
      this.options.model ??
      process.env.OPENAI_MODEL ??
      "gpt-4o-mini"
    ).trim();
  }

  isAvailable(): boolean {
    return Boolean(this.resolveApiKey());
  }

  async generate(
    input: AIProviderGenerateInput
  ): Promise<AIProviderGenerateOutput> {
    if (input.signal?.aborted) {
      throw new AIAbortError();
    }

    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new AIProviderError("api_key_missing", {
        provider: this.name,
        retryable: false,
        message: "openai_api_key_missing",
      });
    }

    const model = this.resolveModel();
    const baseUrl = this.resolveBaseUrl();
    const isOfficialOpenAI = baseUrl.includes("api.openai.com");
    const tokenLimit = input.maxTokens ?? 900;
    const payload: Record<string, unknown> = {
      model,
      ...(isOfficialOpenAI
        ? { max_completion_tokens: tokenLimit }
        : { max_tokens: tokenLimit }),
      messages: input.messages.map((m) =>
        mapMessageToWire(m, isOfficialOpenAI)
      ),
    };

    if (input.tools.length > 0) {
      payload.tools = mapToolsToWire(input.tools);
      payload.tool_choice = "auto";
    }

    const reasoningEffort = resolveReasoningEffort(model);
    if (reasoningEffort) {
      payload.reasoning_effort = reasoningEffort;
    }

    // Reading PDF scans takes noticeably longer than plain chat.
    const hasFileParts =
      isOfficialOpenAI &&
      input.messages.some(
        (m) =>
          m.role === "user" &&
          Array.isArray(m.content) &&
          m.content.some((p) => p.type === "file")
      );

    const baseTimeout =
      this.options.timeoutMs ?? (hasFileParts ? 50_000 : 25_000);
    const remaining = input.deadline
      ? input.deadline - Date.now()
      : baseTimeout;
    if (remaining < 3_000) {
      throw new AIProviderError("provider_timeout", {
        provider: this.name,
        retryable: true,
        message: "openai_deadline_exceeded",
      });
    }

    const effectiveTimeout = Math.min(baseTimeout, remaining);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), effectiveTimeout);
    const signal = input.signal
      ? AbortSignal.any([controller.signal, input.signal])
      : controller.signal;
    const startedAt = Date.now();

    const send = async () => {
      if (input.signal?.aborted) throw new AIAbortError();
      const trace = getRequestContext();
      try {
        return await fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
            ...(trace?.requestId ? { "X-Client-Request-Id": trace.requestId } : {}),
          },
          body: JSON.stringify(payload),
          signal,
        });
      } catch (error) {
        if (input.signal?.aborted) {
          throw new AIAbortError();
        }
        if (controller.signal.aborted || isAbortError(error)) {
          throw new AIProviderError("provider_timeout", {
            provider: this.name,
            retryable: true,
            message: "openai_request_timeout",
          });
        }
        throw new AIProviderError("provider_error", {
          provider: this.name,
          retryable: true,
          message: "openai_network_error",
        });
      }
    };

    try {
      let response = await send();

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        const retryAfterSec = parseRetryAfterSec(
          response.headers.get("retry-after")
        );
        const transient = response.status === 429 || response.status >= 500;
        const quotaExhausted =
          response.status === 429 &&
          /insufficient_quota|billing_hard_limit/i.test(errBody);

        if (
          response.status === 400 &&
          "reasoning_effort" in payload &&
          /reasoning_effort/i.test(errBody)
        ) {
          delete payload.reasoning_effort;
          response = await send();
        } else if (transient && !quotaExhausted) {
          const retryDelayMs =
            response.status === 429 && retryAfterSec && retryAfterSec <= 3
              ? retryAfterSec * 1000
              : 700;
          const timeLeftMs = effectiveTimeout - (Date.now() - startedAt);
          if (timeLeftMs > retryDelayMs + 7_000) {
            await abortableSleep(retryDelayMs, signal);
            response = await send();
          } else {
            throw classifyHttpError(
              this.name,
              response.status,
              errBody,
              retryAfterSec
            );
          }
        } else {
          throw classifyHttpError(
            this.name,
            response.status,
            errBody,
            retryAfterSec
          );
        }
      }

      if (!response.ok) {
        const errBody = await response.text().catch(() => "");
        const retryAfterSec = parseRetryAfterSec(
          response.headers.get("retry-after")
        );
        throw classifyHttpError(
          this.name,
          response.status,
          errBody,
          retryAfterSec
        );
      }

      let rawData: unknown;
      try {
        rawData = await response.json();
      } catch {
        throw new AIProviderError("invalid_provider_response", {
          provider: this.name,
          retryable: true,
          message: "openai_invalid_json",
        });
      }

      if (
        !rawData ||
        typeof rawData !== "object" ||
        !Array.isArray((rawData as OpenAIChatResponse).choices) ||
        (rawData as OpenAIChatResponse).choices!.length === 0
      ) {
        throw new AIProviderError("invalid_provider_response", {
          provider: this.name,
          retryable: true,
          message: "openai_missing_choices",
        });
      }

      const data = rawData as OpenAIChatResponse;
      const choice = data.choices?.[0]?.message;
      if (!choice || typeof choice !== "object") {
        throw new AIProviderError("invalid_provider_response", {
          provider: this.name,
          retryable: true,
          message: "openai_missing_message",
        });
      }

      const content =
        typeof choice.content === "string" ? choice.content.trim() : null;

      const rawToolCalls = Array.isArray(choice.tool_calls)
        ? (choice.tool_calls as OpenAIToolCallWire[])
        : [];
      const toolCalls: AIToolCall[] = rawToolCalls
        .map((tc, index): AIToolCall | null => {
          const fnName =
            typeof tc?.function?.name === "string"
              ? tc.function.name.trim()
              : "";
          if (!fnName) return null;
          const args =
            typeof tc.function?.arguments === "string"
              ? tc.function.arguments
              : "{}";
          return {
            id:
              typeof tc.id === "string" && tc.id.trim()
                ? tc.id.trim()
                : `call_${Date.now()}_${index}`,
            name: fnName,
            arguments: args,
          };
        })
        .filter((tc): tc is AIToolCall => Boolean(tc));

      if (!content && toolCalls.length === 0) {
        throw new AIProviderError("invalid_provider_response", {
          provider: this.name,
          retryable: true,
          message: "openai_empty_response",
        });
      }

      const resolvedModel =
        typeof data.model === "string" && data.model ? data.model : model;
      const durationMs = Date.now() - startedAt;
      recordOpenAiCallOutcome({
        ok: true,
        model: resolvedModel,
        durationMs,
      });
      logger.info({
        module: "ai",
        operation: "openai.chat",
        status: "ok",
        duration: durationMs,
        meta: { model: resolvedModel, toolCalls: toolCalls.length },
      });

      return {
        content,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        provider: this.name,
        model: resolvedModel,
      };
    } catch (error) {
      if (!(error instanceof AIAbortError)) {
        const durationMs = Date.now() - startedAt;
        const code =
          error instanceof AIProviderError ? error.code : "openai_error";
        recordOpenAiCallOutcome({
          ok: false,
          model,
          durationMs,
          errorCode: code,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        logger.warn({
          module: "ai",
          operation: "openai.chat",
          status: "error",
          duration: durationMs,
          errorCode: code,
          errorMessage: error instanceof Error ? error.message : "OpenAI call failed",
          meta: { model },
        });
      }
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
}
