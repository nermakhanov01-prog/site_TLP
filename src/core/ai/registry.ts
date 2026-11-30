import type {
  AIAction,
  AIContext,
  AITool,
  AIToolCall,
  AnyAITool,
} from "./types";

/**
 * Helper to declare a strongly-typed AI tool / plugin.
 * To add a new capability to the AI core, create a tool with `defineTool(...)`
 * and register it in `src/core/ai/tools/index.ts` (or via `aiCore.registerTool`).
 */
export function defineTool<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
>(tool: AITool<TArgs, TResult>): AnyAITool {
  return {
    name: tool.name,
    description: tool.description,
    promptHint: tool.promptHint,
    parameters: tool.parameters,
    channels: tool.channels,
    maxCallsPerTurn: tool.maxCallsPerTurn,
    execute: (rawArgs, context) => tool.execute(rawArgs as TArgs, context),
  };
}

export type ToolExecutionOutcome = {
  resultJson: string;
  actions: AIAction[];
  ok: boolean;
  durationMs: number;
};

export class ToolRegistry {
  private readonly tools = new Map<string, AnyAITool>();

  constructor(initialTools: AnyAITool[] = []) {
    this.registerMany(initialTools);
  }

  register(tool: AnyAITool): this {
    this.tools.set(tool.name, tool);
    return this;
  }

  registerMany(tools: AnyAITool[]): this {
    for (const tool of tools) {
      this.register(tool);
    }
    return this;
  }

  unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  get(name: string): AnyAITool | undefined {
    return this.tools.get(name);
  }

  listAll(): AnyAITool[] {
    return [...this.tools.values()];
  }

  listForContext(context: AIContext): AnyAITool[] {
    return [...this.tools.values()].filter((tool) => {
      if (!tool.channels || tool.channels.length === 0) return true;
      return tool.channels.includes(context.channel);
    });
  }

  async execute(
    call: AIToolCall,
    context: AIContext
  ): Promise<ToolExecutionOutcome> {
    const startedAt = Date.now();
    const tool = this.tools.get(call.name);

    if (!tool) {
      return {
        resultJson: JSON.stringify({
          ok: false,
          error: `Unknown tool: ${call.name}`,
        }),
        actions: [],
        ok: false,
        durationMs: Date.now() - startedAt,
      };
    }

    if (
      tool.channels &&
      tool.channels.length > 0 &&
      !tool.channels.includes(context.channel)
    ) {
      return {
        resultJson: JSON.stringify({
          ok: false,
          error: `Tool "${call.name}" is not available on channel "${context.channel}"`,
        }),
        actions: [],
        ok: false,
        durationMs: Date.now() - startedAt,
      };
    }

    let parsedArgs: Record<string, unknown> = {};
    if (call.arguments && call.arguments.trim()) {
      try {
        const raw = JSON.parse(call.arguments) as unknown;
        if (raw && typeof raw === "object" && !Array.isArray(raw)) {
          parsedArgs = raw as Record<string, unknown>;
        }
      } catch {
        return {
          resultJson: JSON.stringify({
            ok: false,
            error: "Invalid JSON arguments passed to tool",
          }),
          actions: [],
          ok: false,
          durationMs: Date.now() - startedAt,
        };
      }
    }

    try {
      const outcome = await tool.execute(parsedArgs, context);
      return {
        resultJson: JSON.stringify({ ok: true, data: outcome.data }),
        actions: outcome.actions ?? [],
        ok: true,
        durationMs: Date.now() - startedAt,
      };
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "tool_execution_failed";
      console.error(`[ai-core:tool:${call.name}]`, error);
      return {
        resultJson: JSON.stringify({ ok: false, error: message }),
        actions: [],
        ok: false,
        durationMs: Date.now() - startedAt,
      };
    }
  }
}
