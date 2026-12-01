import { logger } from "@/lib/observability/logger";
import { recordPdfOutcome } from "@/lib/observability/metrics";
import { trackActiveOperation } from "@/lib/observability/shutdown";
import { getCompanyBranding } from "./branding";
import { getPdfDictionary } from "./dictionary";
import { PdfError } from "./errors";
import { buildPdfFilename } from "./formatters";
import { assertPdfAccess } from "./permissions";
import { PdfTemplateRegistry, type AnyPdfTemplateDefinition } from "./registry";
import { PdfMakeRenderer } from "./renderers/pdfmake.renderer";
import type { PdfRenderer } from "./renderers/renderer.interface";
import type {
  PdfActorContext,
  PdfGeneratedDocument,
  PdfTemplateMeta,
} from "./types";
import { validatePdfGenerateRequest } from "./validation";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/engine.ts is server-only");
}

export type PdfEngineConfig = {
  templates?: AnyPdfTemplateDefinition[];
  renderer?: PdfRenderer;
};

export class PdfDocumentEngine {
  readonly registry: PdfTemplateRegistry;
  readonly renderer: PdfRenderer;

  constructor(config: PdfEngineConfig = {}) {
    this.registry = new PdfTemplateRegistry(config.templates ?? []);
    this.renderer = config.renderer ?? new PdfMakeRenderer();
  }

  registerTemplate(template: AnyPdfTemplateDefinition): this {
    this.registry.register(template);
    return this;
  }

  listTemplates(): PdfTemplateMeta[] {
    return this.registry.listMeta();
  }

  async generate(
    rawBody: Record<string, unknown>,
    actor: PdfActorContext
  ): Promise<PdfGeneratedDocument> {
    // Deny before doing any parsing/DB work: the engine must not rely solely on the route.
    if (!actor.isAdmin) {
      throw new PdfError(
        "unauthorized",
        401,
        "Требуется авторизация администратора"
      );
    }

    const { request, options } = validatePdfGenerateRequest(rawBody);

    const template = this.registry.get(request.templateId);
    if (!template) {
      throw new PdfError(
        "unsupported_template",
        400,
        `Шаблон "${request.templateId}" не зарегистрирован`
      );
    }

    assertPdfAccess(actor, template.meta);

    const startedMs = Date.now();
    const run = async (): Promise<PdfGeneratedDocument> => {
      try {
        // Load data from SQLite first (short snapshot), then run PDF rendering outside DB lock.
        const providerResult = await template.loadData(request, options);
        const generatedAt = new Date();
        const brand = getCompanyBranding(options.locale, options.showLogo);
        const dict = getPdfDictionary(options.locale);

        const documentDefinition = template.buildDocument(providerResult.data, {
          options,
          brand,
          dict,
          generatedAt,
        });

        const buffer = await this.renderer.render({ documentDefinition });
        const filename = buildPdfFilename(request.templateId, {
          entityId: providerResult.filenameEntityId,
          generatedAt,
        });

        const durationMs = Date.now() - startedMs;
        recordPdfOutcome({
          ok: true,
          templateId: request.templateId,
          durationMs,
          entityId: providerResult.filenameEntityId,
        });
        logger.info({
          module: "pdf",
          operation: `pdf.generate.${request.templateId}`,
          status: "ok",
          duration: durationMs,
          entityId: providerResult.filenameEntityId,
          meta: {
            templateId: request.templateId,
            locale: options.locale,
            bytes: buffer.byteLength,
          },
        });

        return {
          buffer,
          filename,
          contentType: "application/pdf",
          templateId: request.templateId,
          byteLength: buffer.byteLength,
        };
      } catch (error) {
        const durationMs = Date.now() - startedMs;
        const code = error instanceof PdfError ? error.code : "pdf_render_failed";
        recordPdfOutcome({
          ok: false,
          templateId: request.templateId,
          durationMs,
          errorCode: code,
          errorMessage: error instanceof Error ? error.message : String(error),
        });
        logger.error({
          module: "pdf",
          operation: `pdf.generate.${request.templateId}`,
          status: "error",
          duration: durationMs,
          errorCode: code,
          errorMessage: error instanceof Error ? error.message : "PDF generation failed",
          meta: { templateId: request.templateId },
        });
        throw error;
      }
    };

    return trackActiveOperation(run());
  }
}

export function createPdfEngine(config?: PdfEngineConfig): PdfDocumentEngine {
  return new PdfDocumentEngine(config);
}
