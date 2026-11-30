import { MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS } from "./attachments";
import type {
  AIAction,
  AIMiddleware,
  AIMiddlewareState,
  AIResponse,
} from "./types";

export function isSafeActionHref(href: string): boolean {
  if (!href || href.length > 512) return false;
  if (href.startsWith("/") && !href.startsWith("//")) return true;
  if (href.startsWith("https://")) return true;
  if (/^tel:\+?[0-9]+$/.test(href)) return true;
  return false;
}

export const inputNormalizationMiddleware: AIMiddleware = {
  name: "input-normalization",
  beforeRun(state) {
    return {
      ...state,
      request: {
        ...state.request,
        message: state.request.message.trim().slice(0, MAX_MESSAGE_CHARS),
        history: state.request.history.slice(-MAX_HISTORY_MESSAGES),
      },
    };
  },
};

/** The chat widgets render replies as plain text, so Markdown markup would show up literally. */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^([ \t]*)[*•][ \t]+/gm, "$1— ");
}

export const plainTextReplyMiddleware: AIMiddleware = {
  name: "plain-text-reply",
  afterRun(response) {
    return { ...response, reply: stripMarkdown(response.reply) };
  },
};

export const actionDedupeMiddleware: AIMiddleware = {
  name: "action-dedupe",
  afterRun(response) {
    const seen = new Set<string>();
    const uniqueActions: AIAction[] = [];

    for (const action of response.actions) {
      const label = String(action.label || "").trim().slice(0, 80);
      const href = String(action.href || "").trim();
      if (!label || !isSafeActionHref(href)) continue;

      const key = `${href}::${label}`;
      if (seen.has(key)) continue;
      seen.add(key);

      uniqueActions.push({
        id: String(action.id || `act-${uniqueActions.length + 1}`).slice(0, 64),
        label,
        href,
        external: action.external ?? !href.startsWith("/"),
        variant: action.variant === "primary" ? "primary" : "outline",
      });
      if (uniqueActions.length >= 4) break;
    }

    return {
      ...response,
      reply: response.reply.trim(),
      actions: uniqueActions,
    };
  },
};

export const telemetryMiddleware: AIMiddleware = {
  name: "telemetry",
  afterRun(response, state) {
    if (process.env.AI_DEBUG === "1") {
      console.info("[ai-core:trace]", {
        channel: state.context.channel,
        locale: state.context.locale,
        provider: response.provider,
        model: response.model,
        tools: response.toolTraces,
      });
    }
    return response;
  },
};

export const defaultMiddlewares: AIMiddleware[] = [
  inputNormalizationMiddleware,
  plainTextReplyMiddleware,
  actionDedupeMiddleware,
  telemetryMiddleware,
];

export async function runBeforeMiddlewares(
  middlewares: AIMiddleware[],
  initial: AIMiddlewareState
): Promise<AIMiddlewareState> {
  let current = initial;
  for (const mw of middlewares) {
    if (!mw.beforeRun) continue;
    try {
      const next = await mw.beforeRun(current);
      if (next) current = next;
    } catch (error) {
      console.error(`[ai-core:middleware:before:${mw.name}]`, error);
    }
  }
  return current;
}

export async function runAfterMiddlewares(
  middlewares: AIMiddleware[],
  initial: AIResponse,
  state: AIMiddlewareState
): Promise<AIResponse> {
  let current = initial;
  for (const mw of middlewares) {
    if (!mw.afterRun) continue;
    try {
      const next = await mw.afterRun(current, state);
      if (next) current = next;
    } catch (error) {
      console.error(`[ai-core:middleware:after:${mw.name}]`, error);
    }
  }
  return current;
}
