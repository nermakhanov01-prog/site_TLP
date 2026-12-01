import { createAIEngine } from "./engine";

export type {
  AIAction,
  AIAttachment,
  AIChannel,
  AIContentPart,
  AIContext,
  AIDegradedReason,
  AIDocumentError,
  AIExtractedDocument,
  AIHistoryItem,
  AIProcessedAttachment,
  AILocale,
  AIMessage,
  AIMiddleware,
  AIMiddlewareState,
  AIMode,
  AIProvider,
  AIProviderGenerateInput,
  AIProviderGenerateOutput,
  AIResponse,
  AIRunRequest,
  AITool,
  AIToolCall,
  AIToolExecutionResult,
  AIToolTrace,
  AnyAITool,
  JSONSchemaObject,
  JSONSchemaProperty,
} from "./types";

export { defineTool, ToolRegistry } from "./registry";
export {
  ATTACHMENT_HEADER,
  buildUserContent,
  extractMessageText,
  isSafeRasterDataUrl,
  MAX_ATTACHMENTS,
  MAX_DATA_CHARS,
  MAX_HISTORY_MESSAGES,
  MAX_MESSAGE_CHARS,
  MAX_TOTAL_DATA_CHARS,
  sanitizeAttachments,
  sanitizeContent,
  sanitizeHistory,
  toProcessedAttachments,
} from "./attachments";
export {
  builtinExtractors,
  DocumentError,
  DocumentExtractorRegistry,
  docxExtractor,
  extractDocument,
  pdfExtractor,
  resolveDocumentAttachments,
} from "./documents";
export type { DocumentExtractOptions, DocumentExtractor } from "./documents";
export {
  CLIENT_TOTAL_DATA_CHARS,
  DOCUMENT_FORMATS,
  DOCX_MIME,
  FILE_INPUT_ACCEPT,
  findDocumentFormat,
  MAX_DOCUMENT_BYTES,
  MAX_DOCUMENT_TEXT_CHARS,
  MAX_IMAGE_BYTES,
  PDF_MIME,
} from "./limits";
export type { DocumentFormat } from "./limits";
export {
  actionDedupeMiddleware,
  channelAccessMiddleware,
  defaultMiddlewares,
  inputNormalizationMiddleware,
  isSafeActionHref,
  plainTextReplyMiddleware,
  stripMarkdown,
  telemetryMiddleware,
} from "./middleware";
export { PromptBuilder } from "./prompts/builder";
export type { PromptModule } from "./prompts/knowledge";
export {
  OpenAIProvider,
  ProviderRouter,
  RuleFallbackProvider,
  detectIntent,
  fallbackReply,
} from "./providers";
export {
  builtinTools,
  catalogTool,
  contactsTool,
  leadTool,
  orderTool,
} from "./tools";
export {
  AIAbortError,
  AIChannelDisabledError,
  AIEngine,
  AIGuardrailError,
  AIProviderError,
  AIValidationError,
  createAIEngine,
  isAbortError,
  type AIEngineConfig,
} from "./engine";

/**
 * Singleton AI Core instance used by HTTP routes, widgets, and messenger bots.
 */
export const aiCore = createAIEngine();
