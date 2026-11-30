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
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
};

type OpenAIChatResponse = {
  model?: string;
  choices?: Array<{
    message?: {
      content?: string | null;
      tool_calls?: OpenAIToolCallWire[];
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
    const apiKey = this.resolveApiKey();
    if (!apiKey) {
      throw new Error("openai_api_key_missing");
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
    // Too little time left for a useful answer: let the rule-based fallback reply.
    if (remaining < 3_000) throw new Error("openai_deadline_exceeded");
    if (input.signal?.aborted) throw new Error("openai_client_aborted");

    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      Math.min(baseTimeout, remaining)
    );
    const signal = input.signal
      ? AbortSignal.any([controller.signal, input.signal])
      : controller.signal;
    const startedAt = Date.now();

    try {
      const send = () =>
        fetch(`${baseUrl}/chat/completions`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(payload),
          signal,
        });

      let response = await send();

      if (!response.ok) {
        const errBody = await response.text();
        const transient =
          response.status === 429 || response.status >= 500;
        // Safety net for models that dislike our reasoning_effort: retry once without it
        // instead of dropping the whole conversation to the rule-based fallback.
        if (
          response.status === 400 &&
          "reasoning_effort" in payload &&
          /reasoning_effort/i.test(errBody)
        ) {
          delete payload.reasoning_effort;
          response = await send();
        } else if (
          transient &&
          // `insufficient_quota` is also a 429, but retrying it never helps.
          !/insufficient_quota/i.test(errBody) &&
          Math.min(baseTimeout, remaining) - (Date.now() - startedAt) > 8_000
        ) {
          await new Promise((resolve) => setTimeout(resolve, 700));
          response = await send();
        } else {
          throw new Error(
            `OpenAI HTTP ${response.status}: ${errBody.slice(0, 300)}`
          );
        }
      }

      if (!response.ok) {
        const errBody = await response.text();
        throw new Error(`OpenAI HTTP ${response.status}: ${errBody.slice(0, 300)}`);
      }

      const data = (await response.json()) as OpenAIChatResponse;
      const choice = data.choices?.[0]?.message;
      const content =
        typeof choice?.content === "string" ? choice.content.trim() : null;

      const toolCalls: AIToolCall[] = (choice?.tool_calls ?? [])
        .map((tc, index): AIToolCall | null => {
          const fnName = tc.function?.name?.trim();
          if (!fnName) return null;
          return {
            id: tc.id || `call_${Date.now()}_${index}`,
            name: fnName,
            arguments: tc.function?.arguments || "{}",
          };
        })
        .filter((tc): tc is AIToolCall => Boolean(tc));

      if (!content && toolCalls.length === 0) {
        throw new Error("openai_empty_response");
      }

      return {
        content,
        toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
        provider: this.name,
        model: data.model || model,
      };
    } finally {
      clearTimeout(timeout);
    }
  }
}
