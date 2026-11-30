import type { Locale } from "@/lib/site";

export type PdfLocale = Locale;

export type PdfOrientation = "portrait" | "landscape";

export type PdfTemplateId =
  | "order"
  | "quote"
  | "price_list"
  | "lead_brief"
  | "orders_summary"
  | "invoice";

export type PdfCommonOptions = {
  locale?: PdfLocale;
  showLogo?: boolean;
  comment?: string;
  orientation?: PdfOrientation;
};

export type OrderPdfOptions = PdfCommonOptions & {
  showPrices?: boolean;
  showTotal?: boolean;
  showCustomer?: boolean;
  showCustomerPhone?: boolean;
  showStatus?: boolean;
};

export type QuotePdfOptions = PdfCommonOptions & {
  showPrices?: boolean;
  showTotal?: boolean;
  showDescriptions?: boolean;
  showIncludes?: boolean;
  customerName?: string;
};

export type PriceListPdfOptions = PdfCommonOptions & {
  showPrices?: boolean;
  showDescriptions?: boolean;
  groupByType?: boolean;
};

export type LeadBriefPdfOptions = PdfCommonOptions & {
  showCustomer?: boolean;
  showCustomerPhone?: boolean;
};

export type OrdersSummaryPdfOptions = PdfCommonOptions & {
  showPrices?: boolean;
  showTotal?: boolean;
  showCustomer?: boolean;
  showStatus?: boolean;
};

export type OrderPdfRequest = {
  templateId: "order";
  source: {
    type: "order";
    id: string;
  };
  options?: OrderPdfOptions;
};

export type QuotePdfRequest = {
  templateId: "quote";
  source: {
    type: "products";
    items: Array<{
      productId: string;
      qty: number;
    }>;
  };
  options?: QuotePdfOptions;
};

export type PriceListPdfRequest = {
  templateId: "price_list";
  source:
    | {
        type: "catalog";
        mode: "all_active";
      }
    | {
        type: "catalog";
        mode: "selected";
        productIds: string[];
      };
  options?: PriceListPdfOptions;
};

export type LeadBriefPdfRequest = {
  templateId: "lead_brief";
  source: {
    type: "lead";
    id: string;
  };
  options?: LeadBriefPdfOptions;
};

export type OrdersSummaryPdfRequest = {
  templateId: "orders_summary";
  source: {
    type: "orders";
    ids: string[];
  };
  options?: OrdersSummaryPdfOptions;
};

export type InvoicePdfOptions = PdfCommonOptions;

export type InvoicePdfRequest = {
  templateId: "invoice";
  source: {
    type: "invoice";
    id: string;
  };
  options?: InvoicePdfOptions;
};

export type PdfGenerateRequest =
  | InvoicePdfRequest
  | OrderPdfRequest
  | QuotePdfRequest
  | PriceListPdfRequest
  | LeadBriefPdfRequest
  | OrdersSummaryPdfRequest;

export type PdfNormalizedOptions = {
  locale: PdfLocale;
  showLogo: boolean;
  showPrices: boolean;
  showTotal: boolean;
  showCustomer: boolean;
  showCustomerPhone: boolean;
  showStatus: boolean;
  showDescriptions: boolean;
  showIncludes: boolean;
  groupByType: boolean;
  customerName: string;
  comment: string;
  orientation: PdfOrientation;
};

export type PdfRequestByTemplate<T extends PdfTemplateId> = Extract<
  PdfGenerateRequest,
  { templateId: T }
>;

export type PdfSourceType = PdfGenerateRequest["source"]["type"];

export type PdfOptionFlag =
  | "showLogo"
  | "showPrices"
  | "showTotal"
  | "showCustomer"
  | "showCustomerPhone"
  | "showStatus"
  | "showDescriptions"
  | "showIncludes"
  | "groupByType"
  | "customerName"
  | "comment"
  | "orientation";

export type PdfTemplateMeta = {
  id: PdfTemplateId;
  sourceType: PdfSourceType;
  requiresAdmin: true;
  title: Record<PdfLocale, string>;
  subtitle: Record<PdfLocale, string>;
  supportedOptions: readonly PdfOptionFlag[];
  defaultOrientation: PdfOrientation;
  privacyWarning?: boolean;
  catalogLanguageNotice?: boolean;
};

export type PdfActorContext = {
  isAdmin: boolean;
};

export type PdfGeneratedDocument = {
  buffer: Buffer;
  filename: string;
  contentType: "application/pdf";
  templateId: PdfTemplateId;
  byteLength: number;
};

export const PDF_TEMPLATE_CATALOG: Record<PdfTemplateId, PdfTemplateMeta> = {
  order: {
    id: "order",
    sourceType: "order",
    requiresAdmin: true,
    title: {
      ru: "Бланк заказа",
      kk: "Тапсырыс бланкісі",
    },
    subtitle: {
      ru: "Подтверждение состава и стоимости оформленного заказа",
      kk: "Рәсімделген тапсырыстың құрамы мен құнын растау",
    },
    supportedOptions: [
      "showLogo",
      "showPrices",
      "showTotal",
      "showCustomer",
      "showCustomerPhone",
      "showStatus",
      "comment",
      "orientation",
    ],
    defaultOrientation: "portrait",
    catalogLanguageNotice: true,
  },
  quote: {
    id: "quote",
    sourceType: "products",
    requiresAdmin: true,
    title: {
      ru: "Коммерческое предложение",
      kk: "Коммерциялық ұсыныс",
    },
    subtitle: {
      ru: "Индивидуальное предложение на выбранные услуги",
      kk: "Таңдалған қызметтерге арналған жеке ұсыныс",
    },
    supportedOptions: [
      "showLogo",
      "showPrices",
      "showTotal",
      "showDescriptions",
      "showIncludes",
      "customerName",
      "comment",
      "orientation",
    ],
    defaultOrientation: "portrait",
    catalogLanguageNotice: true,
  },
  price_list: {
    id: "price_list",
    sourceType: "catalog",
    requiresAdmin: true,
    title: {
      ru: "Прайс-лист",
      kk: "Бағалар тізімі",
    },
    subtitle: {
      ru: "Актуальный перечень услуг и пакетов компании",
      kk: "Компанияның өзекті қызметтері мен пакеттерінің тізімі",
    },
    supportedOptions: [
      "showLogo",
      "showPrices",
      "showDescriptions",
      "groupByType",
      "comment",
      "orientation",
    ],
    defaultOrientation: "portrait",
    catalogLanguageNotice: true,
  },
  lead_brief: {
    id: "lead_brief",
    sourceType: "lead",
    requiresAdmin: true,
    title: {
      ru: "Анкета клиента для юриста",
      kk: "Заңгерге арналған клиент сауалнамасы",
    },
    subtitle: {
      ru: "Внутренняя передача данных обращения",
      kk: "Өтінім деректерін ішкі беру құжаты",
    },
    supportedOptions: [
      "showLogo",
      "showCustomer",
      "showCustomerPhone",
      "comment",
      "orientation",
    ],
    defaultOrientation: "portrait",
    privacyWarning: true,
    catalogLanguageNotice: false,
  },
  orders_summary: {
    id: "orders_summary",
    sourceType: "orders",
    requiresAdmin: true,
    title: {
      ru: "Сводный реестр заказов",
      kk: "Тапсырыстардың жиынтық тізілімі",
    },
    subtitle: {
      ru: "Сводная таблица по выбранным заказам",
      kk: "Таңдалған тапсырыстар бойынша жиынтық кесте",
    },
    supportedOptions: [
      "showLogo",
      "showPrices",
      "showTotal",
      "showCustomer",
      "showStatus",
      "comment",
      "orientation",
    ],
    defaultOrientation: "landscape",
    catalogLanguageNotice: true,
  },
  invoice: {
    id: "invoice",
    sourceType: "invoice",
    requiresAdmin: true,
    title: {
      ru: "Счёт на оплату",
      kk: "Төлем шоты",
    },
    subtitle: {
      ru: "Коммерческий документ для оплаты услуг",
      kk: "Қызметтерге төлем жасауға арналған коммерциялық құжат",
    },
    supportedOptions: ["showLogo"],
    defaultOrientation: "portrait",
    privacyWarning: true,
    catalogLanguageNotice: false,
  },
};
