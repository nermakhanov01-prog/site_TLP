import type {
  AIProvider,
  AIProviderGenerateInput,
  AIProviderGenerateOutput,
} from "../types";
import { RuleFallbackProvider } from "./fallback.provider";
import { OpenAIProvider } from "./openai.provider";

export { OpenAIProvider } from "./openai.provider";
export {
  RuleFallbackProvider,
  fallbackReply,
  detectIntent,
  type FallbackIntent,
} from "./fallback.provider";

export class ProviderRouter {
  private readonly providers: AIProvider[];

  constructor(providers?: AIProvider[]) {
    this.providers = providers ?? [
      new OpenAIProvider(),
      new RuleFallbackProvider(),
    ];
  }

  /**
   * Registers an additional LLM provider (e.g. Anthropic, Gemini, local model).
   * By default inserts right before the fallback provider.
   */
  register(
    provider: AIProvider,
    position: "first" | "before-fallback" = "before-fallback"
  ): this {
    const existingIdx = this.providers.findIndex(
      (p) => p.name === provider.name
    );
    if (existingIdx >= 0) {
      this.providers.splice(existingIdx, 1);
    }

    if (position === "first") {
      this.providers.unshift(provider);
      return this;
    }

    const fallbackIdx = this.providers.findIndex((p) => p.name === "fallback");
    if (fallbackIdx >= 0) {
      this.providers.splice(fallbackIdx, 0, provider);
    } else {
      this.providers.push(provider);
    }
    return this;
  }

  list(): AIProvider[] {
    return [...this.providers];
  }

  async generate(
    input: AIProviderGenerateInput
  ): Promise<AIProviderGenerateOutput> {
    const fallbackOnly = input.context.fallbackOnly === true;
    const available = this.providers.filter(
      (p) => p.isAvailable() && (!fallbackOnly || p.name === "fallback")
    );
    if (available.length === 0) {
      throw new Error("no_ai_providers_available");
    }

    let lastError: unknown;
    for (const provider of available) {
      try {
        return await provider.generate(input);
      } catch (error) {
        lastError = error;
        console.error(`[ai-core:provider:${provider.name}]`, error);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("all_ai_providers_failed");
  }
}
