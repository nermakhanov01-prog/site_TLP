import {
  AIAbortError,
  AIProviderError,
  isAbortError,
  logSafeAIDiagnostic,
} from "../errors";
import type {
  AIDegradedReason,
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
    if (input.signal?.aborted) {
      throw new AIAbortError();
    }

    const fallbackOnly = input.context.fallbackOnly === true;
    const primaryProviders = this.providers.filter(
      (p) => p.name !== "fallback"
    );
    const availablePrimary = fallbackOnly
      ? []
      : primaryProviders.filter((p) => p.isAvailable());
    const fallbackProvider = this.providers.find(
      (p) => p.name === "fallback" && p.isAvailable()
    );

    if (availablePrimary.length === 0 && !fallbackProvider) {
      throw new AIProviderError("api_key_missing", {
        provider: "router",
        message: "no_ai_providers_available",
      });
    }

    let degradedReason: AIDegradedReason | undefined;
    let retryAfterSec: number | undefined;
    let lastError: unknown;

    if (fallbackOnly) {
      degradedReason = "budget_exceeded";
    } else if (availablePrimary.length === 0) {
      degradedReason = "api_key_missing";
    } else {
      for (const provider of availablePrimary) {
        if (input.signal?.aborted) {
          throw new AIAbortError();
        }
        try {
          const out = await provider.generate(input);
          return {
            ...out,
            fallbackUsed: false,
          };
        } catch (error) {
          // Never fall back or trigger additional work after client cancellation.
          if (isAbortError(error) || input.signal?.aborted) {
            throw error instanceof AIAbortError ? error : new AIAbortError();
          }

          lastError = error;
          if (error instanceof AIProviderError) {
            degradedReason = error.code;
            retryAfterSec = error.retryAfterSec;
          } else {
            degradedReason = "provider_error";
          }
          logSafeAIDiagnostic(`provider:${provider.name}`, error, {
            degradedReason,
          });
        }
      }
    }

    if (input.signal?.aborted) {
      throw new AIAbortError();
    }

    if (fallbackProvider) {
      const out = await fallbackProvider.generate(input);
      return {
        ...out,
        fallbackUsed: true,
        degradedReason: degradedReason ?? "provider_error",
        retryAfterSec,
      };
    }

    throw lastError instanceof Error
      ? lastError
      : new AIProviderError("provider_error", {
          provider: "router",
          message: "all_ai_providers_failed",
        });
  }
}
