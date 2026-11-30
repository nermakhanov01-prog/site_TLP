import {
  buildUserContent,
  extractMessageText,
  MAX_MESSAGE_CHARS,
  sanitizeAttachments,
  sanitizeHistory,
  toProcessedAttachments,
} from "./attachments";
import {
  DocumentExtractorRegistry,
  type DocumentExtractor,
} from "./documents";
import {
  defaultMiddlewares,
  runAfterMiddlewares,
  runBeforeMiddlewares,
} from "./middleware";
import { PromptBuilder } from "./prompts/builder";
import type { PromptModule } from "./prompts/knowledge";
import { fallbackReply, ProviderRouter } from "./providers";
import { ToolRegistry } from "./registry";
import { builtinTools } from "./tools";
import type {
  AIAction,
  AIContentPart,
  AIContext,
  AILocale,
  AIMessage,
  AIMiddleware,
  AIMiddlewareState,
  AIProvider,
  AIResponse,
  AIRunRequest,
  AIToolTrace,
  AnyAITool,
} from "./types";

export class AIValidationError extends Error {
  readonly code: string;

  constructor(code: string, message?: string) {
    super(message || code);
    this.name = "AIValidationError";
    this.code = code;
  }
}

export type AIEngineConfig = {
  tools?: AnyAITool[];
  providers?: ProviderRouter;
  prompts?: PromptBuilder;
  middlewares?: AIMiddleware[];
  /** Document readers (PDF, DOCX by default). Add more to support new file formats. */
  extractors?: DocumentExtractor[];
  maxToolSteps?: number;
  /**
   * Time budget of one `run()` (all LLM steps). Keep it below the reverse proxy timeout
   * (nginx `proxy_read_timeout` is 60s by default): when it runs out, the rule-based
   * fallback answers instead, so the client never gets a 504.
   */
  maxRunMs?: number;
};

export class AIEngine {
  readonly tools: ToolRegistry;
  readonly providers: ProviderRouter;
  readonly prompts: PromptBuilder;
  readonly documents: DocumentExtractorRegistry;
  private readonly middlewares: AIMiddleware[];
  private readonly maxToolSteps: number;
  private readonly maxRunMs: number;

  constructor(config: AIEngineConfig = {}) {
    this.tools = new ToolRegistry(config.tools ?? builtinTools);
    this.providers = config.providers ?? new ProviderRouter();
    this.prompts = config.prompts ?? new PromptBuilder();
    this.documents = new DocumentExtractorRegistry(config.extractors);
    this.middlewares = [...(config.middlewares ?? defaultMiddlewares)];
    this.maxToolSteps = config.maxToolSteps ?? 4;
    this.maxRunMs = config.maxRunMs ?? 50_000;
  }

  registerTool(tool: AnyAITool): this {
    this.tools.register(tool);
    return this;
  }

  registerProvider(
    provider: AIProvider,
    position: "first" | "before-fallback" = "before-fallback"
  ): this {
    this.providers.register(provider, position);
    return this;
  }

  registerExtractor(extractor: DocumentExtractor): this {
    this.documents.register(extractor);
    return this;
  }

  addPromptModule(module: PromptModule): this {
    this.prompts.addModule(module);
    return this;
  }

  use(middleware: AIMiddleware): this {
    this.middlewares.push(middleware);
    return this;
  }

  async run(raw: AIRunRequest): Promise<AIResponse> {
    const deadline = Date.now() + this.maxRunMs;
    if (
      typeof raw.message === "string" &&
      raw.message.length > MAX_MESSAGE_CHARS + 512
    ) {
      throw new AIValidationError("message_too_long");
    }
    const rawMessage = String(raw.message ?? "");
    if (rawMessage.trim().length > MAX_MESSAGE_CHARS) {
      throw new AIValidationError("message_too_long");
    }

    const locale: AILocale = raw.locale === "kk" ? "kk" : "ru";
    const context: AIContext = {
      locale,
      channel: raw.channel || "web",
      sessionId: raw.sessionId,
      metadata: raw.metadata,
      ...(raw.fallbackOnly ? { fallbackOnly: true } : {}),
    };

    const initialState: AIMiddlewareState = {
      context,
      request: {
        message: rawMessage.trim(),
        history: sanitizeHistory(raw.history),
        attachments: sanitizeAttachments(
          raw.attachments,
          this.documents.mimeTypes()
        ),
      },
    };

    const state = await runBeforeMiddlewares(this.middlewares, initialState);

    if (
      !state.request.message &&
      state.request.attachments.length === 0
    ) {
      throw new AIValidationError("invalid_message");
    }

    // Read PDF/DOCX attachments on the server so every provider "sees" their content.
    state.request.attachments = await this.documents.resolve(
      state.request.attachments
    );

    const availableTools = this.tools.listForContext(state.context);
    const systemContent = await this.prompts.build(
      state.context,
      availableTools
    );

    const userContent = buildUserContent(
      state.request.message,
      state.request.attachments
    );

    const messages: AIMessage[] = [
      { role: "system", content: systemContent },
      ...state.request.history.map((m): AIMessage =>
        m.role === "assistant"
          ? { role: "assistant", content: extractMessageText(m.content) }
          : { role: "user", content: m.content }
      ),
      { role: "user", content: userContent },
    ];

    const collectedActions: AIAction[] = [];
    const toolTraces: AIToolTrace[] = [];
    const perTurnToolCounts = new Map<string, number>();
    let finalReply: string | null = null;
    let usedProvider = "fallback";
    let usedModel: string | undefined;

    for (let step = 0; step < this.maxToolSteps; step++) {
      if (raw.signal?.aborted) break;
      const output = await this.providers.generate({
        messages,
        tools: availableTools,
        context: state.context,
        deadline,
        signal: raw.signal,
      });

      usedProvider = output.provider;
      usedModel = output.model;

      if (output.actions?.length) {
        collectedActions.push(...output.actions);
      }

      const stepCalls = output.toolCalls?.slice(0, 4) ?? [];
      if (stepCalls.length === 0) {
        finalReply = output.content;
        break;
      }

      messages.push({
        role: "assistant",
        content: output.content,
        toolCalls: stepCalls,
      });

      const plannedCalls = stepCalls.map((call) => {
        const toolDef = this.tools.get(call.name);
        const prevCount = perTurnToolCounts.get(call.name) || 0;
        const blocked =
          toolDef?.maxCallsPerTurn !== undefined &&
          prevCount >= toolDef.maxCallsPerTurn;
        if (!blocked) {
          perTurnToolCounts.set(call.name, prevCount + 1);
        }
        return { call, blocked };
      });

      const outcomes = await Promise.all(
        plannedCalls.map(async ({ call, blocked }) => {
          if (blocked) {
            return {
              call,
              outcome: {
                resultJson: JSON.stringify({
                  ok: false,
                  error: "tool_already_called_this_turn",
                }),
                actions: [] as AIAction[],
                ok: false,
                durationMs: 0,
              },
            };
          }
          return {
            call,
            outcome: await this.tools.execute(call, state.context),
          };
        })
      );

      for (const { call, outcome } of outcomes) {
        toolTraces.push({
          tool: call.name,
          durationMs: outcome.durationMs,
          ok: outcome.ok,
        });
        if (outcome.actions.length > 0) {
          collectedActions.push(...outcome.actions);
        }
        messages.push({
          role: "tool",
          toolCallId: call.id,
          name: call.name,
          content: outcome.resultJson,
        });
      }
    }

    if (!finalReply) {
      const summaryOutput = await this.providers.generate({
        messages,
        tools: [],
        context: state.context,
        deadline,
        signal: raw.signal,
      });
      usedProvider = summaryOutput.provider;
      usedModel = summaryOutput.model;
      if (summaryOutput.actions?.length) {
        collectedActions.push(...summaryOutput.actions);
      }
      finalReply = summaryOutput.content;
    }

    const fallbackText =
      state.request.message ||
      (state.request.attachments.length > 0 ? "файл" : "");
    const response: AIResponse = {
      reply:
        finalReply?.trim() ||
        fallbackReply(fallbackText, state.context.locale),
      actions: collectedActions,
      provider: usedProvider,
      model: usedModel,
      toolTraces,
      attachments: toProcessedAttachments(state.request.attachments),
    };

    return runAfterMiddlewares(this.middlewares, response, state);
  }

  /**
   * Convenience method for pre-assembled message arrays (backwards compatibility).
   */
  async askMessages(
    messages: Array<{
      role: "user" | "assistant";
      content: string | AIContentPart[];
    }>,
    locale: AILocale,
    channel = "web"
  ): Promise<string> {
    const last = messages[messages.length - 1];
    if (!last || last.role !== "user") {
      return fallbackReply("", locale);
    }

    const history = messages.slice(0, -1);
    if (typeof last.content === "string") {
      const res = await this.run({
        message: last.content,
        history,
        locale,
        channel,
      });
      return res.reply;
    }

    // Multimodal user content already built
    const textPart = extractMessageText(last.content);
    const imageParts = last.content.filter(
      (p): p is { type: "image_url"; image_url: { url: string } } =>
        p.type === "image_url"
    );
    const res = await this.run({
      message: textPart,
      attachments: imageParts.map((img, idx) => ({
        name: `image-${idx + 1}.jpg`,
        mime: "image/jpeg",
        kind: "image" as const,
        data: img.image_url.url,
      })),
      history,
      locale,
      channel,
    });
    return res.reply;
  }
}

export function createAIEngine(config?: AIEngineConfig): AIEngine {
  return new AIEngine(config);
}
