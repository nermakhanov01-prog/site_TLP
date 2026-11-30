import fs from "node:fs";
import {
  isWhitelistedPdfAssetPath,
  PDF_FONT_FILES,
} from "../branding";
import { PdfError } from "../errors";
import {
  MAX_CONCURRENT_RENDERS,
  MAX_PDF_BYTES,
  PDF_RENDER_TIMEOUT_MS,
} from "../limits";
import type { PdfRenderer, PdfRenderInput } from "./renderer.interface";

if (typeof window !== "undefined") {
  throw new Error("src/core/pdf/renderers/pdfmake.renderer.ts is server-only");
}

type PdfMakeServerModule = {
  setFonts: (fonts: Record<string, Record<string, string>>) => void;
  setUrlAccessPolicy: (cb: (url: string) => boolean) => void;
  setLocalAccessPolicy: (cb: (filePath: string) => boolean) => void;
  createPdf: (
    docDefinition: PdfRenderInput["documentDefinition"]
  ) => {
    getBuffer: () => Promise<Buffer>;
  };
};

const globalPdfState = globalThis as unknown as {
  __turanPdfMakeInitialized?: boolean;
  __turanPdfActiveRenders?: number;
};

let pdfMakeSingleton: PdfMakeServerModule | null = null;

async function getPdfMake(): Promise<PdfMakeServerModule> {
  if (!pdfMakeSingleton) {
    const imported = (await import("pdfmake")) as unknown as
      | PdfMakeServerModule
      | { default: PdfMakeServerModule };
    pdfMakeSingleton =
      "default" in imported && imported.default
        ? imported.default
        : (imported as PdfMakeServerModule);
  }

  if (!globalPdfState.__turanPdfMakeInitialized) {
    for (const family of Object.values(PDF_FONT_FILES)) {
      for (const fontPath of Object.values(family)) {
        if (!fs.existsSync(fontPath)) {
          throw new PdfError(
            "render_failed",
            500,
            "Не найдены локальные шрифты для генерации PDF"
          );
        }
      }
    }

    // Never allow fetching external URLs or reading arbitrary local files
    pdfMakeSingleton.setUrlAccessPolicy(() => false);
    pdfMakeSingleton.setLocalAccessPolicy((filePath) =>
      isWhitelistedPdfAssetPath(filePath)
    );
    pdfMakeSingleton.setFonts({
      NotoSans: { ...PDF_FONT_FILES.NotoSans },
      NotoSerif: { ...PDF_FONT_FILES.NotoSerif },
    });
    globalPdfState.__turanPdfMakeInitialized = true;
  }

  return pdfMakeSingleton;
}

function withRenderTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new PdfError(
          "render_failed",
          500,
          "Превышено допустимое время формирования PDF"
        )
      );
    }, ms);
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer);
  });
}

export class PdfMakeRenderer implements PdfRenderer {
  readonly name = "pdfmake";

  async render(input: PdfRenderInput): Promise<Buffer> {
    const active = globalPdfState.__turanPdfActiveRenders ?? 0;
    if (active >= MAX_CONCURRENT_RENDERS) {
      throw new PdfError(
        "busy",
        503,
        "Сервер временно занят генерацией других документов. Повторите попытку через пару секунд."
      );
    }

    globalPdfState.__turanPdfActiveRenders = active + 1;
    // The slot is released only when the underlying pdfmake work actually settles.
    // If we released it on timeout, a hung render would keep burning CPU while new
    // requests were admitted, silently exceeding MAX_CONCURRENT_RENDERS.
    let slotHeld = true;
    let workStarted = false;
    const releaseSlot = () => {
      if (!slotHeld) return;
      slotHeld = false;
      globalPdfState.__turanPdfActiveRenders = Math.max(
        0,
        (globalPdfState.__turanPdfActiveRenders ?? 1) - 1
      );
    };
    try {
      const pdfMake = await getPdfMake();
      const created = pdfMake.createPdf(input.documentDefinition);
      const work = created.getBuffer();
      workStarted = true;
      work.then(releaseSlot, releaseSlot);
      const rawBuffer = await withRenderTimeout(work, PDF_RENDER_TIMEOUT_MS);
      const buffer = Buffer.isBuffer(rawBuffer)
        ? rawBuffer
        : Buffer.from(rawBuffer);

      if (buffer.byteLength > MAX_PDF_BYTES) {
        throw new PdfError(
          "pdf_too_large",
          413,
          "Сформированный PDF превышает допустимый размер"
        );
      }
      return buffer;
    } catch (error) {
      if (error instanceof PdfError) throw error;
      console.error("[pdf-engine:render]", error);
      throw new PdfError(
        "render_failed",
        500,
        "Ошибка формирования PDF-документа",
        { cause: error }
      );
    } finally {
      // Covers failures before pdfmake started work (e.g. module load / createPdf throw).
      if (!workStarted) releaseSlot();
    }
  }
}
