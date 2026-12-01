import {
  MAX_HISTORY_DATA_CHARS,
  MAX_HISTORY_IMAGES,
  MAX_HISTORY_MESSAGES,
  MAX_HISTORY_TEXT_ATTACHMENTS,
} from "@/core/ai/limits";
import type { AIDegradedReason, AIMode } from "@/core/ai/types";

export type ChatAttachmentKind = "image" | "text" | "document";

export type ChatDraftAttachment = {
  id: string;
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  data: string;
  previewUrl?: string;
};

export type ChatProcessedDoc = {
  name: string;
  mime: string;
  text: string;
  pages?: number;
  scanned?: boolean;
  error?: string;
};

export type ChatMsgAttachment = {
  name: string;
  mime: string;
  kind: ChatAttachmentKind;
  previewUrl?: string;
  /** Image data URL or file text, resent in history so the AI keeps seeing it */
  data?: string;
};

export type ChatMsgAction = {
  id: string;
  label: string;
  href: string;
  external?: boolean;
  variant?: "primary" | "outline";
};

export type ChatMessageStatus = "sending" | "sent" | "failed";

export type ChatRetryPayload = {
  text: string;
  attachments: ChatDraftAttachment[];
  turnId: string;
  turnTimestampMs: number;
};

export type ChatMsg = {
  id: string;
  role: "user" | "assistant";
  content: string;
  status?: ChatMessageStatus;
  errorText?: string;
  retryPayload?: ChatRetryPayload;
  attachments?: ChatMsgAttachment[];
  docs?: ChatProcessedDoc[];
  actions?: ChatMsgAction[];
  mode?: AIMode;
  isFallback?: boolean;
  degradedReason?: AIDegradedReason;
  notice?: string;
  /** Error / rate-limit notices: shown to the user but never sent to the AI as history */
  transient?: boolean;
};

export type ChatHistoryAttachment = {
  name: string;
  mime: string;
  kind: "image" | "text";
  data: string;
};

export type ChatHistoryItem = {
  role: "user" | "assistant";
  content: string;
  attachments?: ChatHistoryAttachment[];
};

export function createPendingUserMessage(params: {
  id: string;
  text: string;
  fallbackLabel: string;
  attachments: ChatDraftAttachment[];
  turnId: string;
  turnTimestampMs: number;
}): ChatMsg {
  const { id, text, fallbackLabel, attachments, turnId, turnTimestampMs } =
    params;
  return {
    id,
    role: "user",
    content: text || fallbackLabel,
    status: "sending",
    attachments: attachments.map((a) => ({
      name: a.name,
      mime: a.mime,
      kind: a.kind,
      previewUrl: a.previewUrl,
      // Confirmed history only stores image/text; full PDF/DOCX stays in retryPayload until sent
      data: a.kind === "document" ? undefined : a.data,
    })),
    retryPayload: {
      text,
      attachments: [...attachments],
      turnId,
      turnTimestampMs,
    },
  };
}

/**
 * Transitions an existing failed user message back to `sending` in-place
 * so retries never create duplicate messages.
 */
export function markMessageSendingForRetry(
  messages: ChatMsg[],
  msgId: string
): ChatMsg[] {
  return messages.map((m) =>
    m.id === msgId
      ? {
          ...m,
          status: "sending",
          errorText: undefined,
        }
      : m
  );
}

/**
 * Marks a user message as `failed` while keeping its original text and attachments
 * intact in `retryPayload` for immediate retry or restoration to the composer.
 */
export function markMessageFailed(
  messages: ChatMsg[],
  msgId: string,
  errorText: string
): ChatMsg[] {
  return messages.map((m) =>
    m.id === msgId
      ? {
          ...m,
          status: "failed",
          errorText,
        }
      : m
  );
}

/**
 * Confirms the user message (`sent`), clears its raw retry payload to free memory,
 * attaches any extracted document summaries, and appends the assistant response.
 */
export function markMessageSentWithReply(
  messages: ChatMsg[],
  msgId: string,
  docs: ChatProcessedDoc[],
  assistantMessage: Omit<ChatMsg, "role" | "status">
): ChatMsg[] {
  const updated = messages.map((m) =>
    m.id === msgId
      ? {
          ...m,
          status: "sent" as const,
          errorText: undefined,
          retryPayload: undefined,
          ...(docs.length > 0 ? { docs } : {}),
        }
      : m
  );
  return [
    ...updated,
    {
      ...assistantMessage,
      role: "assistant",
      status: "sent",
    },
  ];
}

/**
 * Builds the confirmed conversation history payload for `/api/chat`.
 * Excludes welcome, transient notices, in-flight (`sending`), and failed (`failed`) messages.
 */
export function buildConfirmedHistory(list: ChatMsg[]): ChatHistoryItem[] {
  const recent = list
    .filter((m) => {
      if (m.id === "welcome" || m.transient) return false;
      if (m.role === "user") return m.status === "sent";
      return m.status !== "failed" && m.status !== "sending";
    })
    .slice(-MAX_HISTORY_MESSAGES);

  let imagesLeft = MAX_HISTORY_IMAGES;
  let textsLeft = MAX_HISTORY_TEXT_ATTACHMENTS;
  let charsLeft = MAX_HISTORY_DATA_CHARS;
  const out: ChatHistoryItem[] = [];

  for (let i = recent.length - 1; i >= 0; i--) {
    const m = recent[i];
    const attachments: ChatHistoryAttachment[] = [];
    if (m.role === "user") {
      for (const a of m.attachments ?? []) {
        if (!a.data) continue;
        if (a.kind === "image") {
          if (imagesLeft > 0 && a.data.length <= charsLeft) {
            imagesLeft -= 1;
            charsLeft -= a.data.length;
            attachments.push({
              name: a.name,
              mime: a.mime,
              kind: "image",
              data: a.data,
            });
          }
        } else if (a.kind === "text" && textsLeft > 0) {
          textsLeft -= 1;
          attachments.push({
            name: a.name,
            mime: a.mime,
            kind: "text",
            data: a.data,
          });
        }
      }
      for (const d of m.docs ?? []) {
        if (d.text && textsLeft > 0) {
          textsLeft -= 1;
          attachments.push({
            name: d.name,
            mime: d.mime,
            kind: "text",
            data: d.text,
          });
        }
      }
    }
    out.unshift({
      role: m.role,
      content: m.content,
      ...(attachments.length > 0 ? { attachments } : {}),
    });
  }
  return out;
}
