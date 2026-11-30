import type { TDocumentDefinitions } from "pdfmake/interfaces";
import type { PdfCompanyBrand } from "./branding";
import type { PdfDictionary } from "./dictionary";
import type {
  PdfNormalizedOptions,
  PdfRequestByTemplate,
  PdfTemplateId,
  PdfTemplateMeta,
} from "./types";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/registry.ts is server-only");
}

export type PdfTemplateBuildContext = {
  options: PdfNormalizedOptions;
  brand: PdfCompanyBrand;
  dict: PdfDictionary;
  generatedAt: Date;
};

export type PdfProviderResult<TData> = {
  data: TData;
  /** Optional entity identifier used for filename construction (never PII). */
  filenameEntityId?: string;
};

export type PdfTemplateDefinition<
  TId extends PdfTemplateId = PdfTemplateId,
  TData = unknown,
> = {
  meta: PdfTemplateMeta & { id: TId };
  loadData: (
    request: PdfRequestByTemplate<TId>,
    options: PdfNormalizedOptions
  ) => Promise<PdfProviderResult<TData>>;
  buildDocument: (
    data: TData,
    context: PdfTemplateBuildContext
  ) => TDocumentDefinitions;
};

export type AnyPdfTemplateDefinition = {
  meta: PdfTemplateMeta;
  loadData: (
    request: PdfRequestByTemplate<PdfTemplateId>,
    options: PdfNormalizedOptions
  ) => Promise<PdfProviderResult<unknown>>;
  buildDocument: (
    data: unknown,
    context: PdfTemplateBuildContext
  ) => TDocumentDefinitions;
};

export function definePdfTemplate<TId extends PdfTemplateId, TData>(
  def: PdfTemplateDefinition<TId, TData>
): AnyPdfTemplateDefinition {
  return {
    meta: def.meta,
    loadData: (req, options) =>
      def.loadData(req as PdfRequestByTemplate<TId>, options),
    buildDocument: (data, context) => def.buildDocument(data as TData, context),
  };
}

export class PdfTemplateRegistry {
  private readonly templates = new Map<PdfTemplateId, AnyPdfTemplateDefinition>();

  constructor(initial: AnyPdfTemplateDefinition[] = []) {
    for (const template of initial) {
      this.register(template);
    }
  }

  register(template: AnyPdfTemplateDefinition): this {
    this.templates.set(template.meta.id, template);
    return this;
  }

  get(id: PdfTemplateId): AnyPdfTemplateDefinition | undefined {
    return this.templates.get(id);
  }

  has(id: PdfTemplateId): boolean {
    return this.templates.has(id);
  }

  listMeta(): PdfTemplateMeta[] {
    return [...this.templates.values()].map((t) => t.meta);
  }
}
