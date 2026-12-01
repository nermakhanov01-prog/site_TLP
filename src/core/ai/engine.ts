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
  AIAbortError,
  AIValidationError,
  isAbortError,
} from "./errors";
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
  AIAttachment,
  AIContext,
  AIDegradedReason,
  AIDocumentError,
  AILocale,
  AIMessage,
  AIMiddleware,
  AIMiddlewareState,
  AIMode,
  AIProvider,
  AIResponse,
  AIRunRequest,
  AIToolTrace,
  AnyAITool,
} from "./types";

export {
  AIAbortError,
  AIChannelDisabledError,
  AIGuardrailError,
  AIProviderError,
  AIValidationError,
  isAbortError,
} from "./errors";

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
   * (nginx `proxy_read_timeout` is 60s by default): when it runs out, the engine switches
   * explicitly to a degraded mode instead of hanging until 504.
   */
  maxRunMs?: number;
};

function describeDocumentErrorForUser(
  code: AIDocumentError,
  locale: AILocale
): string {
  const ru = locale !== "kk";
  switch (code) {
    case "encrypted":
      return ru ? "файл защищён паролем" : "файл құпиясөзбен қорғалған";
    case "too_large":
      return ru
        ? "файл превышает допустимый размер"
        : "файл рұқсат етілген көлемнен асады";
    case "empty":
      return ru
        ? "файл пустой или не содержит текста"
        : "файл бос немесе мәтін жоқ";
    case "unsupported":
      return ru ? "формат файла не поддерживается" : "файл форматы қолдау таппайды";
    case "timeout":
      return ru
        ? "превышено время обработки файла"
        : "файлды өңдеу уақыты асып кетті";
    default:
      return ru
        ? "файл повреждён или не читается"
        : "файл зақымдалған немесе оқылмайды";
  }
}

function resolveModeAndNotice(params: {
  locale: AILocale;
  isFallback: boolean;
  fallbackOnly: boolean;
  degradedReason?: AIDegradedReason;
  attachments: AIAttachment[];
  toolTraces: AIToolTrace[];
}): {
  mode: AIMode;
  degradedReason?: AIDegradedReason;
  notice?: string;
} {
  const { locale, isFallback, fallbackOnly, attachments, toolTraces } = params;
  const ru = locale !== "kk";
  const failedAttachments = attachments.filter((a) =>
    Boolean(a.extracted?.error)
  );

  if (failedAttachments.length > 0) {
    const details = failedAttachments
      .map(
        (a) =>
          `«${a.name}» (${describeDocumentErrorForUser(a.extracted!.error!, locale)})`
      )
      .join(", ");
    const baseNotice = ru
      ? `Ошибка обработки документа: ${details}. Проверьте файл или отправьте фото страниц (JPG/PNG).`
      : `Құжатты өңдеу қатесі: ${details}. Файлды тексеріңіз немесе беттердің фотосын (JPG/PNG) жіберіңіз.`;
    const extraAiNote = isFallback
      ? ru
        ? " Кроме того, AI-консультант сейчас работает в ограниченном режиме."
        : " Сонымен қатар, AI-кеңесші қазір шектеулі режимде жұмыс істеп тұр."
      : "";
    return {
      mode: "document_processing_error",
      degradedReason: params.degradedReason ?? "document_error",
      notice: `${baseNotice}${extraAiNote}`,
    };
  }

  if (isFallback) {
    const reason: AIDegradedReason =
      params.degradedReason ??
      (fallbackOnly ? "budget_exceeded" : "provider_error");

    if (attachments.length > 0) {
      return {
        mode: "document_analysis_unavailable",
        degradedReason: reason,
        notice: ru
          ? "Анализ прикреплённого файла сейчас недоступен (AI временно недоступен или работает в ограниченном режиме). Содержимое документа не анализировалось."
          : "Тіркелген файлды талдау қазір қолжетімсіз (AI уақытша қолжетімсіз немесе шектеулі режимде). Құжат мазмұны талданбады.",
      };
    }

    if (fallbackOnly || reason === "budget_exceeded") {
      return {
        mode: "autoresponder_limited",
        degradedReason: "budget_exceeded",
        notice: ru
          ? "Ограниченный режим автоответчика: это шаблонный ответ, а не полноценный ответ AI."
          : "Шектеулі автожауап режимі: бұл толық AI жауабы емес, шаблонды жауап.",
      };
    }

    return {
      mode: "ai_unavailable",
      degradedReason: reason,
      notice: ru
        ? "AI-консультант временно недоступен — показан шаблонный ответ автоответчика."
        : "AI-кеңесші уақытша қолжетімсіз — автожауап бергіштің шаблонды жауабы көрсетілді.",
    };
  }

  const hasToolFailure = toolTraces.some((t) => !t.ok);
  return {
    mode: "ai_available",
    ...(hasToolFailure ? { degradedReason: "partial_tool_failure" as const } : {}),
  };
}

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
    if (raw.signal?.aborted) {
      throw new AIAbortError();
    }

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
      turnId: raw.turnId,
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

    if (raw.signal?.aborted) {
      throw new AIAbortError();
    }

    if (
      !state.request.message &&
      state.request.attachments.length === 0
    ) {
      throw new AIValidationError("invalid_message");
    }

    // Read PDF/DOCX attachments on the server so every provider "sees" their content.
    state.request.attachments = await this.documents.resolve(
      state.request.attachments,
      raw.signal
    );

    if (raw.signal?.aborted) {
      throw new AIAbortError();
    }

    const availableTools = this.tools.listForContext(state.context);
    const systemContent = await this.prompts.build(
      state.context,
      availableTools,
      raw.signal
    );

    if (raw.signal?.aborted) {
      throw new AIAbortError();
    }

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
    let fallbackUsed = false;
    let degradedReason: AIDegradedReason | undefined;

    for (let step = 0; step < this.maxToolSteps; step++) {
      if (raw.signal?.aborted) {
        throw new AIAbortError();
      }
      const output = await this.providers.generate({
        messages,
        tools: availableTools,
        context: state.context,
        deadline,
        signal: raw.signal,
      });

      usedProvider = output.provider;
      usedModel = output.model;
      fallbackUsed = Boolean(output.fallbackUsed) || output.provider === "fallback";
      if (output.degradedReason) {
        degradedReason = output.degradedReason;
      }

      if (output.actions?.length) {
        collectedActions.push(...output.actions);
      }

      const stepCalls = output.toolCalls?.slice(0, 4) ?? [];
      if (stepCalls.length === 0) {
        finalReply = output.content;
        break;
      }

      if (raw.signal?.aborted) {
        throw new AIAbortError();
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
          if (raw.signal?.aborted) {
            throw new AIAbortError();
          }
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
                error: "tool_already_called_this_turn",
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
          ...(outcome.error ? { error: outcome.error } : {}),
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

    if (raw.signal?.aborted) {
      throw new AIAbortError();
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
      fallbackUsed =
        Boolean(summaryOutput.fallbackUsed) ||
        summaryOutput.provider === "fallback";
      if (summaryOutput.degradedReason) {
        degradedReason = summaryOutput.degradedReason;
      }
      if (summaryOutput.actions?.length) {
        collectedActions.push(...summaryOutput.actions);
      }
      finalReply = summaryOutput.content;
    }

    if (raw.signal?.aborted) {
      throw new AIAbortError();
    }

    const isFallback = fallbackUsed || usedProvider === "fallback";
    const resolvedStatus = resolveModeAndNotice({
      locale: state.context.locale,
      isFallback,
      fallbackOnly: state.context.fallbackOnly === true,
      degradedReason,
      attachments: state.request.attachments,
      toolTraces,
    });

    const fallbackText =
      state.request.attachments.length > 0
        ? "файл"
        : state.request.message;
    const reply =
      finalReply?.trim() ||
      (resolvedStatus.mode === "document_processing_error" &&
      resolvedStatus.notice
        ? resolvedStatus.notice
        : fallbackReply(fallbackText, state.context.locale));

    const response: AIResponse = {
      reply,
      actions: collectedActions,
      provider: usedProvider,
      model: usedModel,
      mode: resolvedStatus.mode,
      isFallback,
      ...(resolvedStatus.degradedReason
        ? { degradedReason: resolvedStatus.degradedReason }
        : {}),
      ...(resolvedStatus.notice ? { notice: resolvedStatus.notice } : {}),
      toolTraces,
      attachments: toProcessedAttachments(state.request.attachments),
    };

    try {
      return await runAfterMiddlewares(this.middlewares, response, state);
    } catch (error) {
      if (isAbortError(error)) {
        throw error instanceof AIAbortError ? error : new AIAbortError();
      }
      throw error;
    }
  }
}

export function createAIEngine(config?: AIEngineConfig): AIEngine {
  return new AIEngine(config);
}
