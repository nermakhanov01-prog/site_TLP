import type { AIContext, AILocale, AnyAITool } from "../types";
import {
  basePersonaBlock,
  companyContactsModule,
  defaultPromptModules,
  legalGuardrailsModule,
  type PromptModule,
} from "./knowledge";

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

  async build(context: AIContext, tools: AnyAITool[] = []): Promise<string> {
    const renderedBlocks: string[] = [];

    for (const mod of this.modules) {
      try {
        const text = await mod.render(context, tools);
        if (text && text.trim()) {
          renderedBlocks.push(text.trim());
        }
      } catch (error) {
        console.error(`[ai-core:prompt:${mod.id}]`, error);
      }
    }

    return renderedBlocks.join("\n\n");
  }
}

/**
 * Synchronous base prompt helper (used for lightweight callers / backwards compatibility).
 */
export function buildStaticSystemPrompt(locale: AILocale): string {
  const ctx: AIContext = { locale, channel: "web" };
  return [
    basePersonaBlock(locale),
    String(legalGuardrailsModule.render(ctx, []) || ""),
    String(companyContactsModule.render(ctx, []) || ""),
  ]
    .filter(Boolean)
    .join("\n\n");
}
