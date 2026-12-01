"use client";

import { FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  CLIENT_TOTAL_DATA_CHARS,
  FILE_INPUT_ACCEPT,
  findDocumentFormat,
  MAX_ATTACHMENTS,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  MAX_MESSAGE_CHARS,
  MAX_TEXT_ATTACHMENT_CHARS,
} from "@/core/ai/limits";
import type { AIDegradedReason, AIMode } from "@/core/ai/types";
import { Dictionary } from "@/lib/i18n";
import { generateSecureId } from "@/lib/id";
import { Locale, site } from "@/lib/site";
import {
  buildConfirmedHistory,
  createPendingUserMessage,
  markMessageFailed,
  markMessageSendingForRetry,
  markMessageSentWithReply,
  type ChatDraftAttachment as Attachment,
  type ChatMsg as Msg,
  type ChatMsgAction as MsgAction,
  type ChatProcessedDoc as ProcessedDoc,
} from "./chat-state";

type Props = {
  locale: Locale;
  dict: Dictionary;
};

const SIZE_KEY = "turan_chat_size_v1";
const SESSION_KEY = "turan_chat_sid_v1";
/** Above the server's whole-turn budget plus document parsing and CRM delivery */
const REQUEST_TIMEOUT_MS = 120_000;
const MIN_W = 320;
const MAX_W = 560;
const MIN_H = 380;
const MAX_H = 780;
function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n));
}

function getOrCreateChatSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = generateSecureId("s-");
    sessionStorage.setItem(SESSION_KEY, created);
    return created;
  } catch {
    return generateSecureId("s-");
  }
}

function isRasterImageMime(mime: string) {
  return /^image\/(png|jpe?g|webp|gif)$/i.test(mime);
}

function isTextMime(mime: string, name: string) {
  if (mime.startsWith("text/")) return true;
  if (
    [
      "application/json",
      "application/xml",
      "application/javascript",
      "application/csv",
    ].includes(mime)
  )
    return true;
  return /\.(txt|md|csv|json|xml|html|htm|log)$/i.test(name);
}

type FileClass = "image" | "document" | "text" | "unsupported";

function classifyFile(file: File): FileClass {
  const type = file.type.toLowerCase();
  const name = file.name.toLowerCase();
  if (findDocumentFormat(type, name)) return "document";
  // SVG can carry scripts and external references, so it is never accepted.
  if (type === "image/svg+xml" || name.endsWith(".svg")) return "unsupported";
  if (
    type.startsWith("image/") ||
    /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp)$/.test(name)
  ) {
    return "image";
  }
  if (isTextMime(type, name)) return "text";
  return "unsupported";
}

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/**
 * Prepares a photo for the model: downsizes large images and converts formats the
 * model cannot read (HEIC, AVIF, BMP, ...) to JPEG. Returns null when the browser
 * cannot decode the image.
 */
async function normalizeImage(
  dataUrl: string,
  mime: string
): Promise<{ data: string; mime: string } | null> {
  const nativeRaster = isRasterImageMime(mime);
  if (nativeRaster && (dataUrl.length <= 500_000 || mime === "image/gif")) {
    return { data: dataUrl, mime };
  }

  return new Promise((resolve) => {
    const fallback = nativeRaster ? { data: dataUrl, mime } : null;
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      let { width, height } = img;
      if (!width || !height) {
        resolve(fallback);
        return;
      }
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve(fallback);
        return;
      }
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);
      const compressed = canvas.toDataURL("image/jpeg", 0.84);
      if (nativeRaster && compressed.length >= dataUrl.length) {
        resolve({ data: dataUrl, mime });
        return;
      }
      resolve({ data: compressed, mime: "image/jpeg" });
    };
    img.onerror = () => resolve(fallback);
    img.src = dataUrl;
  });
}

type ReadResult =
  | { item: Attachment }
  | { error: "unsupported" | "too_large" };

function newId() {
  return generateSecureId("f-");
}

async function readAttachment(file: File): Promise<ReadResult> {
  const fileClass = classifyFile(file);
  if (fileClass === "unsupported") return { error: "unsupported" };

  if (fileClass === "image") {
    if (file.size > MAX_IMAGE_BYTES) return { error: "too_large" };
    const raw = await readAsDataUrl(file);
    const optimized = await normalizeImage(raw, file.type.toLowerCase());
    if (!optimized) return { error: "unsupported" };
    return {
      item: {
        id: newId(),
        name: file.name,
        mime: optimized.mime,
        kind: "image",
        data: optimized.data,
        previewUrl: optimized.data,
      },
    };
  }

  if (file.size > MAX_DOCUMENT_BYTES) return { error: "too_large" };

  if (fileClass === "document") {
    const mime = findDocumentFormat(file.type, file.name)?.mime ?? file.type;
    // Browsers often report an empty/odd MIME type: force the right one in the data URL.
    const raw = (await readAsDataUrl(file)).replace(/^data:[^;,]*/, `data:${mime}`);
    return {
      item: { id: newId(), name: file.name, mime, kind: "document", data: raw },
    };
  }

  const text = await file.text();
  return {
    item: {
      id: newId(),
      name: file.name,
      mime: file.type || "text/plain",
      kind: "text",
      data: text.slice(0, MAX_TEXT_ATTACHMENT_CHARS),
    },
  };
}

const VALID_AI_MODES = new Set<AIMode>([
  "ai_available",
  "ai_unavailable",
  "autoresponder_limited",
  "document_analysis_unavailable",
  "document_processing_error",
]);

function parseAIMode(raw: unknown): AIMode | undefined {
  if (typeof raw === "string" && VALID_AI_MODES.has(raw as AIMode)) {
    return raw as AIMode;
  }
  return undefined;
}

function getModeLabel(mode: AIMode | undefined, dict: Dictionary): string | null {
  switch (mode) {
    case "ai_unavailable":
      return dict.chat.modeAiUnavailable;
    case "autoresponder_limited":
      return dict.chat.modeAutoresponderLimited;
    case "document_analysis_unavailable":
      return dict.chat.modeDocAnalysisUnavailable;
    case "document_processing_error":
      return dict.chat.modeDocProcessingError;
    default:
      return null;
  }
}

export function ChatWidget({ locale, dict }: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [notice, setNotice] = useState("");
  const [dragging, setDragging] = useState(false);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [width, setWidth] = useState(380);
  const [height, setHeight] = useState(560);
  const listRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const booted = useRef(false);
  const sendingRef = useRef(false);
  const activeControllerRef = useRef<AbortController | null>(null);
  const abortReasonRef = useRef<"user" | "timeout" | "unmount" | null>(null);
  const sessionIdRef = useRef<string>("");
  const resizeRef = useRef<{
    mode: "width" | "height" | "both";
    startX: number;
    startY: number;
    startW: number;
    startH: number;
  } | null>(null);

  useEffect(() => {
    return () => {
      if (activeControllerRef.current) {
        abortReasonRef.current = "unmount";
        activeControllerRef.current.abort();
        activeControllerRef.current = null;
      }
      if (noticeTimer.current) {
        clearTimeout(noticeTimer.current);
      }
    };
  }, []);

  useEffect(() => {
    sessionIdRef.current = getOrCreateChatSessionId();
    try {
      const raw = localStorage.getItem(SIZE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { w?: number; h?: number };
      if (parsed.w) setWidth(clamp(parsed.w, MIN_W, MAX_W));
      if (parsed.h) setHeight(clamp(parsed.h, MIN_H, MAX_H));
    } catch {
      /* ignore */
    }
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem(SIZE_KEY, JSON.stringify({ w: width, h: height }));
    } catch {
      /* storage blocked (privacy mode / cookies disabled) */
    }
  }, [width, height]);

  useEffect(() => {
    if (!open || booted.current) return;
    booted.current = true;
    setMessages([
      {
        id: "welcome",
        role: "assistant",
        content: dict.chat.welcome,
      },
    ]);
  }, [open, dict.chat.welcome]);

  useEffect(() => {
    if (!listRef.current) return;
    listRef.current.scrollTop = listRef.current.scrollHeight;
  }, [messages, open, loading, attachments]);

  const onResizeMove = useCallback((e: PointerEvent) => {
    const state = resizeRef.current;
    if (!state) return;
    const dx = state.startX - e.clientX;
    const dy = state.startY - e.clientY;
    if (state.mode === "width" || state.mode === "both") {
      setWidth(clamp(state.startW + dx, MIN_W, Math.min(MAX_W, window.innerWidth - 40)));
    }
    if (state.mode === "height" || state.mode === "both") {
      setHeight(
        clamp(state.startH + dy, MIN_H, Math.min(MAX_H, window.innerHeight - 100))
      );
    }
  }, []);

  const onResizeEnd = useCallback(() => {
    resizeRef.current = null;
    window.removeEventListener("pointermove", onResizeMove);
    window.removeEventListener("pointerup", onResizeEnd);
  }, [onResizeMove]);

  useEffect(() => onResizeEnd, [onResizeEnd]);

  function startResize(
    e: React.PointerEvent,
    mode: "width" | "height" | "both"
  ) {
    e.preventDefault();
    e.stopPropagation();
    resizeRef.current = {
      mode,
      startX: e.clientX,
      startY: e.clientY,
      startW: width,
      startH: height,
    };
    window.addEventListener("pointermove", onResizeMove);
    window.addEventListener("pointerup", onResizeEnd);
  }

  function notify(message: string) {
    setNotice(message);
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), 7000);
  }

  async function addFiles(files: File[]) {
    if (files.length === 0 || loading) return;

    const free = MAX_ATTACHMENTS - attachments.length;
    if (free <= 0) {
      notify(dict.chat.tooManyFiles);
      return;
    }

    const next: Attachment[] = [];
    let used = attachments.reduce(
      (sum, a) => sum + (a.kind === "text" ? 0 : a.data.length),
      0
    );
    let problem = files.length > free ? dict.chat.tooManyFiles : "";

    for (const file of files.slice(0, free)) {
      try {
        const result = await readAttachment(file);
        if ("error" in result) {
          problem =
            result.error === "too_large"
              ? dict.chat.fileTooLarge
              : dict.chat.unsupportedFile;
          continue;
        }
        const size = result.item.kind === "text" ? 0 : result.item.data.length;
        if (used + size > CLIENT_TOTAL_DATA_CHARS) {
          problem = dict.chat.attachmentsTooLarge;
          continue;
        }
        used += size;
        next.push(result.item);
      } catch {
        problem = dict.chat.unsupportedFile;
      }
    }

    if (next.length) {
      setAttachments((prev) => [...prev, ...next].slice(0, MAX_ATTACHMENTS));
    }
    if (problem) notify(problem);
  }

  async function onPickFiles(files: FileList | null) {
    const list = files ? Array.from(files) : [];
    if (fileRef.current) fileRef.current.value = "";
    await addFiles(list);
  }

  function onPaste(e: React.ClipboardEvent) {
    const files = Array.from(e.clipboardData.files);
    if (files.length === 0) return;
    e.preventDefault();
    void addFiles(files);
  }

  function onDragOver(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragging(true);
  }

  function onDragLeave(e: React.DragEvent) {
    if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragging(false);
  }

  function onDrop(e: React.DragEvent) {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragging(false);
    void addFiles(Array.from(e.dataTransfer.files));
  }

  function cancelActiveRequest() {
    if (!activeControllerRef.current) return;
    abortReasonRef.current = "user";
    activeControllerRef.current.abort();
  }

  function restoreFailedDraft(msgId: string) {
    if (loading || sendingRef.current) return;
    const failedMsg = messages.find((m) => m.id === msgId && m.status === "failed");
    if (!failedMsg?.retryPayload) return;
    const { text, attachments: savedAttachments } = failedMsg.retryPayload;
    if (text) {
      setInput((current) => (current ? current : text));
    }
    if (savedAttachments.length > 0) {
      setAttachments((prev) => {
        const merged = [...savedAttachments, ...prev];
        return merged.slice(0, MAX_ATTACHMENTS);
      });
    }
    setMessages((prev) => prev.filter((m) => m.id !== msgId));
  }

  async function dispatchMessage(options: {
    text: string;
    attachments: Attachment[];
    retryMsgId?: string;
    turnId: string;
    turnTimestampMs: number;
  }) {
    if (loading || sendingRef.current) return;
    const { text, attachments: currentAttachments, retryMsgId, turnId, turnTimestampMs } =
      options;
    if (!text && currentAttachments.length === 0) return;

    sendingRef.current = true;
    const msgId = retryMsgId || `u-${generateSecureId()}`;
    const historySnapshot = buildConfirmedHistory(messages);

    if (retryMsgId) {
      setMessages((prev) => markMessageSendingForRetry(prev, retryMsgId));
    } else {
      const userMsg = createPendingUserMessage({
        id: msgId,
        text,
        fallbackLabel: dict.chat.attachedFiles,
        attachments: currentAttachments,
        turnId,
        turnTimestampMs,
      });
      setMessages((prev) => [...prev, userMsg]);
      setInput("");
      setAttachments([]);
    }
    setLoading(true);

    const controller = new AbortController();
    activeControllerRef.current = controller;
    abortReasonRef.current = null;
    const requestTimer = setTimeout(() => {
      abortReasonRef.current = "timeout";
      controller.abort();
    }, REQUEST_TIMEOUT_MS);

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        signal: controller.signal,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          locale,
          sessionId: sessionIdRef.current || getOrCreateChatSessionId(),
          turnId,
          turnTimestampMs,
          message: text,
          attachments: currentAttachments.map((a) => ({
            name: a.name,
            mime: a.mime,
            kind: a.kind,
            data: a.data,
          })),
          messages: historySnapshot,
        }),
      });
      const data = await res.json().catch(() => ({}));
      const succeeded = res.ok && Boolean(data.reply);

      if (!succeeded) {
        const retryAfterRaw =
          typeof data.retryAfterSec === "number"
            ? data.retryAfterSec
            : Number(res.headers.get("retry-after") || 0);
        const errorText =
          res.status === 429
            ? retryAfterRaw > 0
              ? `${dict.chat.rateLimited} (${Math.ceil(retryAfterRaw)} с.)`
              : dict.chat.rateLimited
            : typeof data.message === "string" && data.message.trim()
              ? data.message.trim()
              : dict.chat.error;

        setMessages((prev) => markMessageFailed(prev, msgId, errorText));
        return;
      }

      const actions: MsgAction[] = Array.isArray(data.actions)
        ? data.actions
            .filter(
              (a: unknown): a is MsgAction =>
                Boolean(
                  a &&
                    typeof a === "object" &&
                    typeof (a as MsgAction).label === "string" &&
                    typeof (a as MsgAction).href === "string" &&
                    (((a as MsgAction).href.startsWith("/") &&
                      !(a as MsgAction).href.startsWith("//")) ||
                      (a as MsgAction).href.startsWith("https://") ||
                      (a as MsgAction).href.startsWith("tel:"))
                )
            )
            .slice(0, 4)
        : [];
      const docs: ProcessedDoc[] = Array.isArray(data.documents)
        ? data.documents
            .filter(
              (d: unknown): d is ProcessedDoc =>
                Boolean(
                  d &&
                    typeof d === "object" &&
                    typeof (d as ProcessedDoc).name === "string" &&
                    typeof (d as ProcessedDoc).text === "string"
                )
            )
            .slice(0, MAX_ATTACHMENTS)
            .map((d: ProcessedDoc) => ({
              name: d.name,
              mime: typeof d.mime === "string" ? d.mime : "",
              text: d.text.slice(0, MAX_TEXT_ATTACHMENT_CHARS),
              pages: typeof d.pages === "number" ? d.pages : undefined,
              scanned: d.scanned === true,
              error: typeof d.error === "string" ? d.error : undefined,
            }))
        : [];

      const mode = parseAIMode(data.mode);
      const isFallback = data.isFallback === true;
      const degradedReason =
        typeof data.degradedReason === "string"
          ? (data.degradedReason as AIDegradedReason)
          : undefined;
      const responseNotice =
        typeof data.notice === "string" && data.notice.trim()
          ? data.notice.trim()
          : undefined;

      setMessages((prev) =>
        markMessageSentWithReply(prev, msgId, docs, {
          id: `a-${generateSecureId()}`,
          content: String(data.reply),
          actions: actions.length > 0 ? actions : undefined,
          mode,
          isFallback,
          degradedReason,
          notice: responseNotice,
        })
      );
    } catch {
      if (abortReasonRef.current === "unmount") return;
      const errorText =
        abortReasonRef.current === "user"
          ? dict.chat.cancelled
          : abortReasonRef.current === "timeout"
            ? dict.chat.timeoutError
            : dict.chat.networkError;
      setMessages((prev) => markMessageFailed(prev, msgId, errorText));
    } finally {
      clearTimeout(requestTimer);
      if (activeControllerRef.current === controller) {
        activeControllerRef.current = null;
      }
      abortReasonRef.current = null;
      sendingRef.current = false;
      setLoading(false);
    }
  }

  async function sendMessage(textRaw: string) {
    const text = textRaw.trim();
    if ((!text && attachments.length === 0) || loading || sendingRef.current) {
      return;
    }
    await dispatchMessage({
      text,
      attachments,
      turnId: generateSecureId("t-"),
      turnTimestampMs: Date.now(),
    });
  }

  async function retryMessage(msgId: string) {
    if (loading || sendingRef.current) return;
    const failedMsg = messages.find((m) => m.id === msgId && m.status === "failed");
    if (!failedMsg?.retryPayload) return;
    await dispatchMessage({
      text: failedMsg.retryPayload.text,
      attachments: failedMsg.retryPayload.attachments,
      retryMsgId: msgId,
      turnId: failedMsg.retryPayload.turnId,
      turnTimestampMs: failedMsg.retryPayload.turnTimestampMs,
    });
  }

  function onSubmit(e: FormEvent) {
    e.preventDefault();
    void sendMessage(input);
  }

  const panelStyle = {
    width: `min(${width}px, calc(100vw - 2rem))`,
    height: `min(${height}px, 72vh)`,
  };

  return (
    <div className="pointer-events-none fixed bottom-5 right-5 z-[70] flex flex-col items-end gap-3 md:bottom-8 md:right-8">
      {open && (
        <div
          className="pointer-events-auto relative flex flex-col overflow-hidden border border-gold/30 bg-paper shadow-[0_20px_60px_rgba(7,20,40,0.35)]"
          style={panelStyle}
          onDragOver={onDragOver}
          onDragLeave={onDragLeave}
          onDrop={onDrop}
        >
          {dragging && (
            <div className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center border-2 border-dashed border-gold bg-navy/85 p-6 text-center text-sm font-medium text-gold">
              {dict.chat.dropHere}
            </div>
          )}
          {/* Left edge: width + height resize */}
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label={dict.chat.resize}
            onPointerDown={(e) => startResize(e, "both")}
            className="absolute inset-y-0 left-0 z-20 flex w-5 cursor-ew-resize items-center justify-center bg-gradient-to-r from-navy/10 to-transparent"
          >
            <span className="flex h-20 w-2.5 flex-col items-center justify-center gap-1 rounded-full border border-gold/50 bg-navy shadow-md">
              <span className="h-1 w-1 rounded-full bg-gold" />
              <span className="h-1 w-1 rounded-full bg-gold" />
              <span className="h-1 w-1 rounded-full bg-gold" />
              <span className="h-1 w-1 rounded-full bg-gold" />
            </span>
          </div>
          {/* Top edge: height */}
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={dict.chat.resizeHeight}
            onPointerDown={(e) => startResize(e, "height")}
            className="absolute inset-x-0 top-0 z-20 flex h-4 cursor-ns-resize items-start justify-center"
          >
            <span className="mt-1 flex h-1.5 w-14 items-center justify-center rounded-full border border-gold/40 bg-navy">
              <span className="h-0.5 w-8 rounded-full bg-gold" />
            </span>
          </div>

          <button
            type="button"
            onClick={() => setOpen(false)}
            className="absolute right-2 top-2 z-30 flex h-8 w-8 items-center justify-center rounded-full border border-white/15 bg-navy-deep/80 text-sm text-white/80 transition hover:border-gold hover:text-gold"
            aria-label={dict.chat.close}
          >
            ✕
          </button>

          <div className="flex items-center bg-navy px-4 py-3 pl-5 pr-12 text-white">
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center border border-gold/40 bg-navy-soft text-[11px] font-semibold tracking-wide text-gold">
                AI
              </div>
              <div>
                <p className="font-display text-xl leading-none text-gold">
                  {dict.chat.name}
                </p>
                <p className="mt-1 text-[11px] text-white/55">{dict.chat.role}</p>
              </div>
            </div>
          </div>

          <div
            ref={listRef}
            aria-live="polite"
            className="flex-1 space-y-3 overflow-y-auto px-4 py-4 pl-5"
          >
            <p className="text-center text-[10px] leading-snug text-muted">
              {dict.chat.privacyNote}
            </p>
            {messages.map((msg) => {
              const modeLabel =
                msg.role === "assistant"
                  ? getModeLabel(msg.mode, dict)
                  : null;
              const isDocError = msg.mode === "document_processing_error";
              return (
                <div
                  key={msg.id}
                  className={`flex ${msg.role === "user" ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[85%] px-3.5 py-2.5 text-sm leading-relaxed ${
                      msg.role === "user"
                        ? msg.status === "failed"
                          ? "border border-red-300 bg-navy/90 text-white"
                          : "bg-navy text-white"
                        : "border border-line bg-white text-ink"
                    }`}
                  >
                    {modeLabel && (
                      <div
                        className={`mb-2 border px-2 py-1 text-[11px] font-medium leading-snug ${
                          isDocError
                            ? "border-red-200 bg-red-50 text-red-800"
                            : "border-amber-200 bg-amber-50 text-amber-900"
                        }`}
                      >
                        {modeLabel}
                      </div>
                    )}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="mb-2 space-y-2">
                        {msg.attachments.map((a, i) =>
                          a.previewUrl ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              key={`${msg.id}-${i}`}
                              src={a.previewUrl}
                              alt={a.name}
                              className="max-h-36 max-w-full border border-white/20 object-contain"
                            />
                          ) : (
                            <p
                              key={`${msg.id}-${i}`}
                              className="text-xs opacity-80"
                            >
                              {a.kind === "document" ? "📄" : "📎"} {a.name}
                              {(() => {
                                const doc = msg.docs?.find(
                                  (d) => d.name === a.name
                                );
                                if (!doc) return null;
                                if (doc.error)
                                  return ` — ${dict.chat.fileUnreadable}`;
                                return doc.pages
                                  ? ` · ${doc.pages} ${locale === "kk" ? "бет" : "стр."}`
                                  : null;
                              })()}
                            </p>
                          )
                        )}
                      </div>
                    )}
                    <div className="whitespace-pre-line">{msg.content}</div>
                    {msg.role === "assistant" && msg.notice && (
                      <p
                        role="status"
                        className={`mt-2 border px-2 py-1.5 text-[11px] leading-snug ${
                          isDocError
                            ? "border-red-200 bg-red-50 text-red-800"
                            : "border-amber-200 bg-amber-50 text-amber-900"
                        }`}
                      >
                        {msg.notice}
                      </p>
                    )}
                    {msg.role === "user" && msg.status && (
                      <div className="mt-1.5 flex items-center justify-end gap-2 text-[10px]">
                        {msg.status === "sending" && (
                          <span className="text-white/65">
                            {dict.chat.statusSending}
                          </span>
                        )}
                        {msg.status === "sent" && (
                          <span className="text-white/55">
                            {dict.chat.statusSent}
                          </span>
                        )}
                        {msg.status === "failed" && (
                          <span className="font-medium text-red-200">
                            {dict.chat.statusFailed}
                          </span>
                        )}
                      </div>
                    )}
                    {msg.role === "user" && msg.status === "failed" && (
                      <div className="mt-2 border-t border-white/15 pt-2 text-[11px]">
                        {msg.errorText && (
                          <p className="mb-2 leading-snug text-red-200">
                            {msg.errorText}
                          </p>
                        )}
                        <div className="flex flex-wrap gap-1.5">
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => void retryMessage(msg.id)}
                            className="border border-gold bg-gold px-2.5 py-1 text-[11px] font-medium text-navy transition hover:bg-gold-light disabled:opacity-40"
                          >
                            {dict.chat.retry}
                          </button>
                          <button
                            type="button"
                            disabled={loading}
                            onClick={() => restoreFailedDraft(msg.id)}
                            className="border border-white/30 px-2.5 py-1 text-[11px] text-white/90 transition hover:border-gold hover:text-gold disabled:opacity-40"
                          >
                            {dict.chat.restoreDraft}
                          </button>
                        </div>
                      </div>
                    )}
                    {msg.actions && msg.actions.length > 0 && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5 border-t border-line/70 pt-2.5">
                        {msg.actions.map((action) => {
                          const actionClass =
                            action.variant === "primary"
                              ? "border border-gold bg-navy px-2.5 py-1 text-xs font-medium text-gold transition hover:bg-navy-soft"
                              : "border border-line bg-paper px-2.5 py-1 text-xs text-navy transition hover:border-gold";

                          if (action.external || !action.href.startsWith("/")) {
                            return (
                              <a
                                key={action.id}
                                href={action.href}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={actionClass}
                              >
                                {action.label}
                              </a>
                            );
                          }

                          return (
                            <button
                              key={action.id}
                              type="button"
                              onClick={() => {
                                setOpen(false);
                                router.push(action.href);
                              }}
                              className={actionClass}
                            >
                              {action.label}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
            {loading && (
              <div className="flex justify-start">
                <div className="flex items-center gap-3 border border-line bg-white px-3.5 py-2.5 text-sm text-muted">
                  <span>{dict.chat.typing}</span>
                  <button
                    type="button"
                    onClick={cancelActiveRequest}
                    className="border border-line px-2 py-0.5 text-[11px] text-navy transition hover:border-gold hover:text-gold-dim"
                  >
                    {dict.chat.cancel}
                  </button>
                </div>
              </div>
            )}
          </div>

          <div className="border-t border-line px-3 pb-2 pl-5 pt-3">
            <div className="mb-2 flex flex-wrap gap-2">
              {dict.chat.quick.map((q) => {
                const isShop =
                  /пакет|package|қызмет пакет/i.test(q);
                return (
                  <button
                    key={q}
                    type="button"
                    onClick={() => {
                      if (isShop) {
                        setOpen(false);
                        router.push(`/${locale}/shop`);
                        return;
                      }
                      void sendMessage(q);
                    }}
                    className="border border-line px-2.5 py-1 text-[11px] text-muted transition hover:border-gold hover:text-navy"
                  >
                    {q}
                  </button>
                );
              })}
            </div>

            {attachments.length > 0 && (
              <div className="mb-2 flex flex-wrap gap-2">
                {attachments.map((a) => (
                  <div
                    key={a.id}
                    className="relative flex items-center gap-2 border border-line bg-white px-2 py-1.5 text-xs text-navy"
                  >
                    {a.previewUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img
                        src={a.previewUrl}
                        alt=""
                        className="h-8 w-8 object-cover"
                      />
                    ) : (
                      <span>📎</span>
                    )}
                    <span className="max-w-[120px] truncate">{a.name}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAttachments((prev) =>
                          prev.filter((x) => x.id !== a.id)
                        )
                      }
                      className="text-muted hover:text-red-700"
                      aria-label={dict.chat.removeFile}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            )}

            {notice && (
              <p
                role="alert"
                className="mb-2 border border-red-200 bg-red-50 px-2.5 py-1.5 text-[11px] leading-snug text-red-800"
              >
                {notice}
              </p>
            )}
            {attachments.length === 0 && !notice && (
              <p className="mb-1.5 text-[11px] leading-snug text-muted">
                {dict.chat.attachHint}
              </p>
            )}

            <form onSubmit={onSubmit} className="flex items-end gap-2">
              <input
                ref={fileRef}
                type="file"
                className="hidden"
                multiple
                accept={FILE_INPUT_ACCEPT}
                onChange={(e) => void onPickFiles(e.target.files)}
              />
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                disabled={loading || attachments.length >= MAX_ATTACHMENTS}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-2 border-gold bg-gold text-navy shadow-sm transition hover:bg-gold-light hover:shadow-md disabled:opacity-40"
                aria-label={dict.chat.attach}
                title={dict.chat.attach}
              >
                <svg
                  width="18"
                  height="18"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden
                >
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </button>
              <textarea
                value={input}
                onChange={(e) => setInput(e.target.value)}
                onPaste={onPaste}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey) {
                    e.preventDefault();
                    void sendMessage(input);
                  }
                }}
                rows={2}
                maxLength={MAX_MESSAGE_CHARS}
                placeholder={dict.chat.placeholder}
                className="max-h-24 min-h-[44px] flex-1 resize-none border border-line bg-white px-3 py-2.5 text-base outline-none focus:border-gold md:text-sm"
              />
              <button
                type="submit"
                disabled={
                  loading || (!input.trim() && attachments.length === 0)
                }
                aria-label={dict.chat.send}
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-navy text-white transition hover:bg-navy-soft disabled:opacity-40"
              >
                <svg
                  width="16"
                  height="16"
                  viewBox="0 0 24 24"
                  fill="currentColor"
                  aria-hidden
                  className="ml-0.5"
                >
                  <path d="M8 5.5v13l11-6.5L8 5.5z" />
                </svg>
              </button>
            </form>
            <a
              href={site.whatsapp}
              target="_blank"
              rel="noopener noreferrer"
              className="mt-2 block text-center text-[11px] text-muted underline underline-offset-2 hover:text-gold-dim"
            >
              {dict.chat.whatsapp}
            </a>
          </div>
        </div>
      )}

      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="pointer-events-auto group flex items-center gap-3 bg-navy px-4 py-3 text-white shadow-[0_12px_40px_rgba(7,20,40,0.4)] transition hover:bg-navy-soft"
          aria-label={dict.chat.open}
        >
          <span className="flex h-9 w-9 items-center justify-center border border-gold/50 text-[11px] font-semibold tracking-wide text-gold">
            AI
          </span>
          <span className="pr-1 text-left">
            <span className="block text-sm font-medium text-gold">
              {dict.chat.name}
            </span>
            <span className="block text-[11px] text-white/60">{dict.chat.cta}</span>
          </span>
        </button>
      )}
    </div>
  );
}
