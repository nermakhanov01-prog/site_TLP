import { PdfError } from "./errors";
import {
  MAX_COMMENT_CHARS,
  MAX_CUSTOMER_NAME_CHARS,
  MAX_ENTITY_ID_CHARS,
  MAX_PRICE_LIST_ITEMS,
  MAX_QUOTE_ITEMS,
  MAX_QUOTE_QTY_PER_ITEM,
  MAX_SUMMARY_ORDERS,
} from "./limits";
import {
  PDF_TEMPLATE_CATALOG,
  type PdfGenerateRequest,
  type PdfLocale,
  type PdfNormalizedOptions,
  type PdfOrientation,
  type PdfTemplateId,
} from "./types";

const ALLOWED_TOP_KEYS = new Set(["templateId", "source", "options"]);

const ALLOWED_OPTION_KEYS = new Set([
  "locale",
  "showLogo",
  "showPrices",
  "showTotal",
  "showCustomer",
  "showCustomerPhone",
  "showStatus",
  "showDescriptions",
  "showIncludes",
  "groupByType",
  "customerName",
  "comment",
  "orientation",
]);

const ENTITY_ID_RE = /^[a-zA-Z0-9_-]{1,128}$/;

// Defense in depth: pdfmake never interprets HTML, but we still reject markup-looking
// input so that it cannot be copied into any future HTML-based surface.
// `<` must be immediately followed by a tag name (no leading space) to avoid
// rejecting plain text such as "x < y and z > w"; event-handler attributes are only
// relevant inside a tag, so they are matched there only.
const FORBIDDEN_MARKUP_RE =
  /<\/?[a-z][a-z0-9-]*(?:\s[^<>]*)?\/?>|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html/i;

const FORBIDDEN_URL_RE = /\b(?:https?|ftp|file):\/\/\S+/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function assertAllowedKeys(
  obj: Record<string, unknown>,
  allowed: Set<string>,
  context: string
) {
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) {
      throw new PdfError(
        "invalid_request",
        400,
        `Недопустимый параметр "${key}" в ${context}`
      );
    }
  }
}

function assertEntityId(raw: unknown, fieldName: string): string {
  if (typeof raw !== "string") {
    throw new PdfError("invalid_request", 400, `Некорректное поле ${fieldName}`);
  }
  const trimmed = raw.trim();
  if (
    !trimmed ||
    trimmed.length > MAX_ENTITY_ID_CHARS ||
    !ENTITY_ID_RE.test(trimmed)
  ) {
    throw new PdfError("invalid_request", 400, `Некорректный идентификатор ${fieldName}`);
  }
  return trimmed;
}

export function assertSafeUserText(
  raw: unknown,
  fieldName: string,
  maxChars: number,
  options?: { allowUrls?: boolean }
): string {
  if (raw === undefined || raw === null) return "";
  if (typeof raw !== "string") {
    throw new PdfError("invalid_request", 400, `Поле ${fieldName} должно быть строкой`);
  }
  // Reject NUL bytes and dangerous C0 control chars (allow \n, \r, \t)
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(raw)) {
    throw new PdfError(
      "invalid_request",
      400,
      `Поле ${fieldName} содержит недопустимые управляющие символы`
    );
  }
  const trimmed = raw.trim();
  if (trimmed.length > maxChars) {
    throw new PdfError(
      "limit_exceeded",
      400,
      `Поле ${fieldName} превышает лимит ${maxChars} символов`
    );
  }
  if (FORBIDDEN_MARKUP_RE.test(trimmed)) {
    throw new PdfError(
      "invalid_request",
      400,
      `Поле ${fieldName} содержит недопустимую HTML/скрипт-разметку`
    );
  }
  if (!options?.allowUrls && FORBIDDEN_URL_RE.test(trimmed)) {
    throw new PdfError(
      "invalid_request",
      400,
      `Поле ${fieldName} не должно содержать произвольные URL`
    );
  }
  return trimmed;
}

function assertOptionalBoolean(
  raw: unknown,
  fieldName: string,
  fallback: boolean
): boolean {
  if (raw === undefined) return fallback;
  if (typeof raw !== "boolean") {
    throw new PdfError(
      "invalid_request",
      400,
      `Параметр ${fieldName} должен быть логическим значением`
    );
  }
  return raw;
}

function parseLocale(raw: unknown): PdfLocale {
  if (raw === undefined) return "ru";
  if (raw === "ru" || raw === "kk") return raw;
  throw new PdfError("invalid_request", 400, "Поддерживаются только языки ru и kk");
}

function parseOrientation(
  raw: unknown,
  fallback: PdfOrientation
): PdfOrientation {
  if (raw === undefined) return fallback;
  if (raw === "portrait" || raw === "landscape") return raw;
  throw new PdfError(
    "invalid_request",
    400,
    "Ориентация должна быть portrait или landscape"
  );
}

export type ValidatedPdfRequest = {
  request: PdfGenerateRequest;
  options: PdfNormalizedOptions;
};

export function validatePdfGenerateRequest(
  rawBody: Record<string, unknown>
): ValidatedPdfRequest {
  assertAllowedKeys(rawBody, ALLOWED_TOP_KEYS, "теле запроса");

  const rawTemplateId = rawBody.templateId;
  // Own-property check only: `in` would also accept inherited keys like "constructor".
  if (
    typeof rawTemplateId !== "string" ||
    !Object.prototype.hasOwnProperty.call(PDF_TEMPLATE_CATALOG, rawTemplateId)
  ) {
    throw new PdfError(
      "unsupported_template",
      400,
      "Указанный тип документа не поддерживается"
    );
  }
  const templateId = rawTemplateId as PdfTemplateId;
  const meta = PDF_TEMPLATE_CATALOG[templateId];

  if (!isPlainObject(rawBody.source)) {
    throw new PdfError("invalid_request", 400, "Отсутствует блок source");
  }
  const rawSource = rawBody.source;
  if (rawSource.type !== meta.sourceType) {
    throw new PdfError(
      "incompatible_source",
      400,
      `Источник данных "${String(rawSource.type || "")}" несовместим с шаблоном "${templateId}"`
    );
  }

  let validatedRequest: PdfGenerateRequest;

  switch (templateId) {
    case "order": {
      assertAllowedKeys(rawSource, new Set(["type", "id"]), "source");
      const id = assertEntityId(rawSource.id, "source.id");
      validatedRequest = { templateId: "order", source: { type: "order", id } };
      break;
    }

    case "invoice": {
      assertAllowedKeys(rawSource, new Set(["type", "id"]), "source");
      const id = assertEntityId(rawSource.id, "source.id");
      validatedRequest = {
        templateId: "invoice",
        source: { type: "invoice", id },
      };
      break;
    }

    case "lead_brief": {
      assertAllowedKeys(rawSource, new Set(["type", "id"]), "source");
      const id = assertEntityId(rawSource.id, "source.id");
      validatedRequest = {
        templateId: "lead_brief",
        source: { type: "lead", id },
      };
      break;
    }

    case "quote": {
      assertAllowedKeys(rawSource, new Set(["type", "items"]), "source");
      if (!Array.isArray(rawSource.items) || rawSource.items.length === 0) {
        throw new PdfError(
          "invalid_request",
          400,
          "Для коммерческого предложения требуется хотя бы одна позиция"
        );
      }
      if (rawSource.items.length > MAX_QUOTE_ITEMS) {
        throw new PdfError(
          "limit_exceeded",
          400,
          `Максимальное количество позиций в КП — ${MAX_QUOTE_ITEMS}`
        );
      }

      const items: Array<{ productId: string; qty: number }> = [];
      for (const entry of rawSource.items) {
        if (!isPlainObject(entry)) {
          throw new PdfError("invalid_request", 400, "Некорректная позиция КП");
        }
        assertAllowedKeys(entry, new Set(["productId", "qty"]), "source.items[]");
        const productId = assertEntityId(entry.productId, "productId");
        // Strict: only real JSON numbers. Number("2"), Number(true) etc. must not pass.
        const qty = entry.qty;
        if (
          typeof qty !== "number" ||
          !Number.isInteger(qty) ||
          qty < 1 ||
          qty > MAX_QUOTE_QTY_PER_ITEM
        ) {
          throw new PdfError(
            "limit_exceeded",
            400,
            `Количество по позиции должно быть целым от 1 до ${MAX_QUOTE_QTY_PER_ITEM}`
          );
        }
        items.push({ productId, qty });
      }
      validatedRequest = {
        templateId: "quote",
        source: { type: "products", items },
      };
      break;
    }

    case "price_list": {
      const mode = rawSource.mode;
      if (mode === "all_active") {
        assertAllowedKeys(rawSource, new Set(["type", "mode"]), "source");
        validatedRequest = {
          templateId: "price_list",
          source: { type: "catalog", mode: "all_active" },
        };
      } else if (mode === "selected") {
        assertAllowedKeys(
          rawSource,
          new Set(["type", "mode", "productIds"]),
          "source"
        );
        if (
          !Array.isArray(rawSource.productIds) ||
          rawSource.productIds.length === 0
        ) {
          throw new PdfError(
            "invalid_request",
            400,
            "Выберите хотя бы одну услугу для прайс-листа"
          );
        }
        if (rawSource.productIds.length > MAX_PRICE_LIST_ITEMS) {
          throw new PdfError(
            "limit_exceeded",
            400,
            `Максимальное количество позиций в прайс-листе — ${MAX_PRICE_LIST_ITEMS}`
          );
        }
        const productIds = rawSource.productIds.map((id) =>
          assertEntityId(id, "productIds[]")
        );
        validatedRequest = {
          templateId: "price_list",
          source: { type: "catalog", mode: "selected", productIds },
        };
      } else {
        throw new PdfError(
          "invalid_request",
          400,
          "Режим прайс-листа должен быть all_active или selected"
        );
      }
      break;
    }

    case "orders_summary": {
      assertAllowedKeys(rawSource, new Set(["type", "ids"]), "source");
      if (!Array.isArray(rawSource.ids) || rawSource.ids.length === 0) {
        throw new PdfError(
          "invalid_request",
          400,
          "Выберите хотя бы один заказ для сводного реестра"
        );
      }
      if (rawSource.ids.length > MAX_SUMMARY_ORDERS) {
        throw new PdfError(
          "limit_exceeded",
          400,
          `Максимальное количество заказов в сводном реестре — ${MAX_SUMMARY_ORDERS}`
        );
      }
      const ids = rawSource.ids.map((id) => assertEntityId(id, "source.ids[]"));
      validatedRequest = {
        templateId: "orders_summary",
        source: { type: "orders", ids },
      };
      break;
    }
  }

  let rawOptions: Record<string, unknown> = {};
  if (rawBody.options !== undefined) {
    if (!isPlainObject(rawBody.options)) {
      throw new PdfError("invalid_request", 400, "Поле options должно быть объектом");
    }
    rawOptions = rawBody.options;
    assertAllowedKeys(rawOptions, ALLOWED_OPTION_KEYS, "options");
  }

  const locale = parseLocale(rawOptions.locale);
  const showPrices = assertOptionalBoolean(
    rawOptions.showPrices,
    "showPrices",
    true
  );
  // If showPrices is false, totals MUST also be hidden to avoid leaking monetary values.
  const showTotal = showPrices
    ? assertOptionalBoolean(rawOptions.showTotal, "showTotal", true)
    : false;

  const defaultShowCustomer = templateId !== "orders_summary";
  const defaultShowCustomerPhone = templateId === "lead_brief";

  const options: PdfNormalizedOptions = {
    locale,
    showLogo: assertOptionalBoolean(rawOptions.showLogo, "showLogo", true),
    showPrices,
    showTotal,
    showCustomer: assertOptionalBoolean(
      rawOptions.showCustomer,
      "showCustomer",
      defaultShowCustomer
    ),
    showCustomerPhone: assertOptionalBoolean(
      rawOptions.showCustomerPhone,
      "showCustomerPhone",
      defaultShowCustomerPhone
    ),
    showStatus: assertOptionalBoolean(rawOptions.showStatus, "showStatus", true),
    showDescriptions: assertOptionalBoolean(
      rawOptions.showDescriptions,
      "showDescriptions",
      true
    ),
    showIncludes: assertOptionalBoolean(
      rawOptions.showIncludes,
      "showIncludes",
      true
    ),
    groupByType: assertOptionalBoolean(
      rawOptions.groupByType,
      "groupByType",
      true
    ),
    customerName: assertSafeUserText(
      rawOptions.customerName,
      "customerName",
      MAX_CUSTOMER_NAME_CHARS
    ),
    comment: assertSafeUserText(
      rawOptions.comment,
      "comment",
      MAX_COMMENT_CHARS
    ),
    orientation: parseOrientation(
      rawOptions.orientation,
      meta.defaultOrientation
    ),
  };

  return { request: validatedRequest, options };
}
