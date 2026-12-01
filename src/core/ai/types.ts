export type AILocale = "ru" | "kk";

export type AIChannel =
  | "web"
  | "telegram"
  | "whatsapp"
  | "admin"
  | (string & {});

export type AIContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string } }
  /** Native PDF input (OpenAI Chat Completions). Dropped for providers that do not support it. */
  | { type: "file"; file: { filename: string; file_data: string } };

export type AIDocumentError =
  | "unsupported"
  | "corrupt"
  | "encrypted"
  | "timeout"
  | "too_large"
  | "empty";

/** Result of server-side text extraction from a document attachment (PDF, DOCX). */
export type AIExtractedDocument = {
  text: string;
  pages?: number;
  /** True when the text was cut because of the size limit */
  truncated: boolean;
  /** PDF without a text layer (scan / photo of a document) */
  scanned: boolean;
  error?: AIDocumentError;
};

export type AIAttachment = {
  name: string;
  mime: string;
  /**
   * - image: raster data URL
   * - text: plain text
   * - document: PDF/DOCX data URL (replaced after extraction; raw data is kept only for scanned PDFs)
   */
  data: string;
  kind: "image" | "text" | "document" | "other";
  /** Filled by the engine for `document` attachments */
  extracted?: AIExtractedDocument;
};

export type AIToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type AIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | AIContentPart[] }
  | { role: "assistant"; content: string | null; toolCalls?: AIToolCall[] }
  | { role: "tool"; toolCallId: string; name: string; content: string };

export type AIAction = {
  id: string;
  label: string;
  href: string;
  external?: boolean;
  variant?: "primary" | "outline";
};

export type AIMode =
  | "ai_available"
  | "ai_unavailable"
  | "autoresponder_limited"
  | "document_analysis_unavailable"
  | "document_processing_error";

export type AIDegradedReason =
  | "api_key_missing"
  | "budget_exceeded"
  | "provider_timeout"
  | "provider_rate_limited"
  | "provider_error"
  | "invalid_provider_response"
  | "document_error"
  | "partial_tool_failure";

export type AIContext = {
  locale: AILocale;
  channel: AIChannel;
  sessionId?: string;
  /** Stable per-message idempotency key from the client (survives retries of the same turn) */
  turnId?: string;
  metadata?: Record<string, unknown>;
  /** Only the rule-based fallback answers (e.g. the daily LLM budget is spent) */
  fallbackOnly?: boolean;
};

export type JSONSchemaProperty = {
  type: "string" | "number" | "integer" | "boolean" | "array" | "object";
  description?: string;
  enum?: string[];
  items?: JSONSchemaProperty;
  properties?: Record<string, JSONSchemaProperty>;
  required?: string[];
};

export type JSONSchemaObject = {
  type: "object";
  properties: Record<string, JSONSchemaProperty>;
  required?: string[];
  additionalProperties?: boolean;
};

export type AIToolExecutionResult<TData = unknown> = {
  data: TData;
  actions?: AIAction[];
};

export type AITool<
  TArgs extends Record<string, unknown> = Record<string, unknown>,
  TResult = unknown,
> = {
  name: string;
  description: string;
  /** Optional localized usage hint injected automatically into the system prompt */
  promptHint?: string | { ru: string; kk: string };
  parameters: JSONSchemaObject;
  /** Optional list of channels where this tool is enabled (all channels if omitted) */
  channels?: AIChannel[];
  /** Maximum times this tool may be invoked within a single engine.run() turn */
  maxCallsPerTurn?: number;
  execute: (
    args: TArgs,
    context: AIContext
  ) =>
    | Promise<AIToolExecutionResult<TResult>>
    | AIToolExecutionResult<TResult>;
};

export type AnyAITool = AITool<Record<string, unknown>, unknown>;

export type AIProviderGenerateInput = {
  messages: AIMessage[];
  tools: AnyAITool[];
  context: AIContext;
  maxTokens?: number;
  /** Epoch ms after which the provider must give up (the engine's whole-turn budget) */
  deadline?: number;
  /** Aborted when the client disconnects */
  signal?: AbortSignal;
};

export type AIProviderGenerateOutput = {
  content: string | null;
  toolCalls?: AIToolCall[];
  actions?: AIAction[];
  provider: string;
  model?: string;
  /** Set when a non-primary fallback generated the output instead of a primary LLM */
  fallbackUsed?: boolean;
  /** Structured reason why primary LLM was unavailable or failed */
  degradedReason?: AIDegradedReason;
  retryAfterSec?: number;
};

export interface AIProvider {
  readonly name: string;
  isAvailable(): boolean;
  generate(input: AIProviderGenerateInput): Promise<AIProviderGenerateOutput>;
}

export type AIHistoryItem = {
  role: "user" | "assistant";
  content: string | AIContentPart[];
};

export type AIRunRequest = {
  message?: string;
  history?: Array<{ role?: string; content?: unknown; attachments?: unknown }>;
  attachments?: Array<Partial<AIAttachment>>;
  locale?: string;
  channel?: AIChannel;
  sessionId?: string;
  /** Stable per-message client ID used for retry idempotency */
  turnId?: string;
  metadata?: Record<string, unknown>;
  /** Aborted when the client disconnects: remaining LLM calls are skipped */
  signal?: AbortSignal;
  /** Skip paid LLM providers and answer with the rule-based fallback */
  fallbackOnly?: boolean;
};

export type NormalizedAIRequest = {
  message: string;
  history: AIHistoryItem[];
  attachments: AIAttachment[];
};

export type AIToolTrace = {
  tool: string;
  durationMs: number;
  ok: boolean;
  error?: string;
};

/** Per-attachment processing summary returned to the client so it can keep document context in history. */
export type AIProcessedAttachment = {
  name: string;
  mime: string;
  kind: AIAttachment["kind"];
  /** Extracted text for documents (empty for scans/unreadable files) */
  text: string;
  pages?: number;
  truncated?: boolean;
  scanned?: boolean;
  error?: AIDocumentError;
};

export type AIResponse = {
  reply: string;
  actions: AIAction[];
  provider: string;
  model?: string;
  /** Explicit operational mode so UI never misrepresents fallback/errors as full AI */
  mode: AIMode;
  /** True whenever response did not come from a primary LLM */
  isFallback: boolean;
  /** Machine-readable reason when mode !== "ai_available" */
  degradedReason?: AIDegradedReason;
  /** Honest localized banner/notice shown to the user when degraded or document failed */
  notice?: string;
  toolTraces: AIToolTrace[];
  attachments?: AIProcessedAttachment[];
};

export type AIMiddlewareState = {
  request: NormalizedAIRequest;
  context: AIContext;
};

export type AIMiddleware = {
  name: string;
  /**
   * Required (critical) middlewares fail closed: if they throw, execution stops immediately.
   * Optional middlewares (`required: false` / omitted) log a safe diagnostic and continue.
   */
  required?: boolean;
  beforeRun?: (
    state: AIMiddlewareState
  ) => Promise<AIMiddlewareState | void> | AIMiddlewareState | void;
  afterRun?: (
    response: AIResponse,
    state: AIMiddlewareState
  ) => Promise<AIResponse | void> | AIResponse | void;
};
