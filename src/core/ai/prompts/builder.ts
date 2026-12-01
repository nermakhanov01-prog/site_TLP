import {
  AIAbortError,
  AIGuardrailError,
  isAbortError,
  logSafeAIDiagnostic,
} from "../errors";
import type { AIContext, AnyAITool } from "../types";
import { defaultPromptModules, type PromptModule } from "./knowledge";

export class PromptBuilder {
  private readonly modules: PromptModule[];

  constructor(modules: PromptModule[] = defaultPromptModules) {
    this.modules = [...modules];
  }

  addModule(module: PromptModule): this {
    const existingIndex = this.modules.findIndex((m) => m.id === module.id);
    if (existingIndex >= 0) {
      this.modules[existingIndex] = module;
    } else {
      this.modules.push(module);
    }
    return this;
  }

  async build(
    context: AIContext,
    tools: AnyAITool[] = [],
    signal?: AbortSignal
  ): Promise<string> {
    const renderedBlocks: string[] = [];

    for (const mod of this.modules) {
      if (signal?.aborted) {
        throw new AIAbortError();
      }
      try {
        const text = await mod.render(context, tools);
        const trimmed = text?.trim() || "";
        if (trimmed) {
          renderedBlocks.push(trimmed);
        } else if (mod.required && !mod.allowEmpty) {
          throw new AIGuardrailError(
            mod.id,
            "required_prompt_module_empty",
            503,
            `Required prompt module "${mod.id}" returned empty content`
          );
        }
      } catch (error) {
        if (isAbortError(error)) {
          throw error instanceof AIAbortError ? error : new AIAbortError();
        }
        if (error instanceof AIGuardrailError) {
          throw error;
        }
        logSafeAIDiagnostic(`prompt:${mod.id}`, error, {
          required: Boolean(mod.required),
        });
        if (mod.required) {
          throw new AIGuardrailError(
            mod.id,
            "required_prompt_module_failed",
            503,
            `Required prompt module "${mod.id}" failed`
          );
        }
      }
    }

    return renderedBlocks.join("\n\n");
  }
}
