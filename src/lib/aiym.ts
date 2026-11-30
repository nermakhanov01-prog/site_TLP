/**
 * Backwards-compatible facade over the modular AI Core (`@/core/ai`).
 * Prefer importing directly from `@/core/ai` for new features, tools, and channels.
 */
import {
  aiCore,
  buildStaticSystemPrompt,
  buildUserContent,
  fallbackReply,
  type AIAttachment,
  type AIContentPart,
  type AILocale,
} from "@/core/ai";

export type ChatContentPart = AIContentPart;

export type ChatMessage = {
  role: "user" | "assistant";
  content: string | ChatContentPart[];
};

export type ChatAttachmentPayload = AIAttachment;

export { buildUserContent, fallbackReply };

export function systemPrompt(locale: AILocale): string {
  return buildStaticSystemPrompt(locale);
}

export async function askAiym(
  messages: ChatMessage[],
  locale: AILocale
): Promise<string> {
  return aiCore.askMessages(messages, locale, "web");
}
