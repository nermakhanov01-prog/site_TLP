import type { LeadStatus } from "@/lib/leads";
import type { OrderChannel, OrderStatus } from "@/lib/orders";
import type { ProductType } from "@/lib/product-utils";
import type { PdfLocale } from "./types";

export type PdfDictionary = {
  brandSubtitle: string;
  pageCounter: (current: number, total: number) => string;
  internalUseBadge: string;
  documentDate: string;
  orderDate: string;
  orderNumber: string;
  orderChannel: string;
  orderStatus: string;
  customer: string;
  customerPhone: string;
  commentTitle: string;
  notSpecified: string;
  needsClarification: string;
  orderTitle: string;
  orderItemsHeading: string;
  quoteTitle: string;
  quoteIntro: string;
  quotePreparedFor: string;
  quoteIncludes: string;
  quoteFormat: string;
  quoteDuration: string;
  quoteNote: string;
  priceListTitle: string;
  priceListActualAsOf: string;
  priceListNote: string;
  leadBriefTitle: string;
  leadBriefConfidentialNote: string;
  leadBriefNoLegalOpinionNote: string;
  leadSections: {
    general: string;
    contacts: string;
    debt: string;
    creditors: string;
    overdue: string;
    employment: string;
    goal: string;
    additional: string;
    managerComment: string;
  };
  leadFields: {
    id: string;
    createdAt: string;
    source: string;
    status: string;
    locale: string;
    name: string;
    phone: string;
    message: string;
  };
  ordersSummaryTitle: string;
  ordersSummaryCount: string;
  ordersSummaryActiveTotal: string;
  ordersSummaryCancelledTotal: string;
  ordersSummaryCancelledNote: string;
  ordersSummaryNotRevenueNote: string;
  columns: {
    num: string;
    title: string;
    description: string;
    format: string;
    duration: string;
    qty: string;
    price: string;
    sum: string;
    orderId: string;
    date: string;
    client: string;
    services: string;
    status: string;
  };
  totals: {
    heading: string;
    total: string;
    itemsCount: string;
    mixedCurrencyNote: string;
  };
  orderStatuses: Record<OrderStatus, string>;
  orderChannels: Record<OrderChannel, string>;
  leadStatuses: Record<LeadStatus, string>;
  productTypes: Record<ProductType, string>;
  invoice: {
    title: string;
    numberLabel: string;
    dateFrom: string;
    draftBadge: string;
    watermark: string;
    seller: string;
    buyer: string;
    binIin: string;
    address: string;
    phone: string;
    email: string;
    contactPerson: string;
    bankDetails: string;
    bank: string;
    bik: string;
    iban: string;
    kbe: string;
    knp: string;
    vatCertificate: string;
    vatPayerYes: string;
    vatPayerNo: string;
    issueDate: string;
    dueDate: string;
    currency: string;
    paymentPurpose: string;
    purposeDefault: (number: string | null) => string;
    columns: {
      num: string;
      name: string;
      unit: string;
      qty: string;
      price: string;
      sum: string;
    };
    subtotal: string;
    discount: string;
    discountPercent: (percent: string) => string;
    vatNone: string;
    vatIncluded: (rate: string) => string;
    vatAdded: (rate: string) => string;
    amountExVat: string;
    totalToPay: string;
    inWords: string;
    terms: string;
    note: string;
    director: string;
    signatureHint: string;
    notSpecified: string;
    itemsCountLine: (count: number) => string;
    draftNotice: string;
  };
  ui: {
    dialogTitle: string;
    templateLabel: string;
    languageLabel: string;
    languageRu: string;
    languageKk: string;
    orientationLabel: string;
    orientationPortrait: string;
    orientationLandscape: string;
    settingsLabel: string;
    optShowLogo: string;
    optShowPrices: string;
    optShowTotal: string;
    optShowCustomer: string;
    optShowCustomerPhone: string;
    optShowStatus: string;
    optShowDescriptions: string;
    optShowIncludes: string;
    optGroupByType: string;
    customerNameLabel: string;
    customerNamePlaceholder: string;
    commentLabel: string;
    commentPlaceholder: string;
    previewButton: string;
    refreshPreviewButton: string;
    downloadButton: string;
    printButton: string;
    shareButton: string;
    openNewTabButton: string;
    closeButton: string;
    generating: string;
    previewPlaceholder: string;
    previewOutdated: string;
    mobilePreviewHint: string;
    kkCatalogNotice: string;
    privacyNotice: string;
    errorGeneric: string;
    errorUnauthorized: string;
    errorRateLimited: string;
    errorBusy: string;
    errorNotFound: string;
    errorLimitExceeded: string;
    errorForbidden: string;
    printDialogOpenedNotice: string;
    printPopupBlockedNotice: string;
    printErrorNotice: string;
  };
};

const dictionaries: Record<PdfLocale, PdfDictionary> = {
  ru: {
    brandSubtitle: "Юридическая компания · Астана",
    pageCounter: (current, total) => `Страница ${current} из ${total}`,
    internalUseBadge: "ДЛЯ ВНУТРЕННЕГО ИСПОЛЬЗОВАНИЯ",
    documentDate: "Дата формирования",
    orderDate: "Дата оформления заказа",
    orderNumber: "Идентификатор заказа",
    orderChannel: "Канал обращения",
    orderStatus: "Статус заказа",
    customer: "Клиент",
    customerPhone: "Телефон клиента",
    commentTitle: "Комментарий",
    notSpecified: "Не указано",
    needsClarification: "Требуется уточнение",
    orderTitle: "Бланк заказа",
    orderItemsHeading: "Состав заказа",
    quoteTitle: "Коммерческое предложение",
    quoteIntro:
      "Благодарим за обращение в Turan Law Partners. Ниже представлен предварительный перечень юридических услуг и пакетов с учётом актуальных тарифов компании.",
    quotePreparedFor: "Подготовлено для",
    quoteIncludes: "Что входит в пакет",
    quoteFormat: "Формат",
    quoteDuration: "Ориентировочный срок",
    quoteNote:
      "Предложение носит информационный характер. Окончательный объём работ и порядок оплаты согласовываются с юристом после изучения документов.",
    priceListTitle: "Прайс-лист",
    priceListActualAsOf: "Актуально на дату",
    priceListNote:
      "Указаны базовые тарифы на типовые пакеты услуг. Индивидуальные условия определяются после первичной оценки ситуации.",
    leadBriefTitle: "Анкета клиента для юриста",
    leadBriefConfidentialNote:
      "Конфиденциально. Документ содержит персональные данные и предназначен исключительно для внутреннего использования сотрудниками Turan Law Partners.",
    leadBriefNoLegalOpinionNote:
      "Данные собраны со слов клиента при первичном обращении и не являются юридическим заключением.",
    leadSections: {
      general: "1. Общая информация",
      contacts: "2. Контактные данные",
      debt: "3. Информация о задолженности",
      creditors: "4. Информация о кредиторах",
      overdue: "5. Наличие и продолжительность просрочек",
      employment: "6. Официальное трудоустройство и доход",
      goal: "7. Цель обращения клиента",
      additional: "8. Дополнительная информация",
      managerComment: "9. Комментарий менеджера",
    },
    leadFields: {
      id: "Идентификатор заявки",
      createdAt: "Дата поступления",
      source: "Источник обращения",
      status: "Статус обработки",
      locale: "Язык обращения",
      name: "Имя клиента",
      phone: "Телефон",
      message: "Сообщение клиента",
    },
    ordersSummaryTitle: "Сводный реестр заказов",
    ordersSummaryCount: "Количество заказов",
    ordersSummaryActiveTotal: "Сумма по активным и завершённым заказам",
    ordersSummaryCancelledTotal: "Сумма по отменённым заказам (отдельно)",
    ordersSummaryCancelledNote:
      "Отменённые заказы не включены в основной итог и приведены отдельно.",
    ordersSummaryNotRevenueNote:
      "Указанные суммы отражают стоимость оформленных заказов и не являются подтверждением фактической оплаты или полученной выручки.",
    columns: {
      num: "№",
      title: "Наименование",
      description: "Описание",
      format: "Формат",
      duration: "Срок",
      qty: "Кол-во",
      price: "Цена",
      sum: "Сумма",
      orderId: "ID заказа",
      date: "Дата",
      client: "Клиент",
      services: "Перечень услуг",
      status: "Статус",
    },
    totals: {
      heading: "Итоговая стоимость",
      total: "Итого",
      itemsCount: "Позиций",
      mixedCurrencyNote:
        "Суммы по разным валютам сгруппированы отдельно без конвертации и не суммируются между собой.",
    },
    orderStatuses: {
      new: "Новый",
      processing: "В работе",
      done: "Готов",
      cancelled: "Отменён",
    },
    orderChannels: {
      whatsapp: "WhatsApp",
      telegram: "Telegram",
    },
    leadStatuses: {
      new: "Новая",
      contacted: "В работе",
      done: "Закрыта",
    },
    productTypes: {
      service: "Юридические услуги",
      product: "Цифровые продукты и комплекты",
    },
    invoice: {
      title: "Счёт на оплату",
      numberLabel: "№",
      dateFrom: "от",
      draftBadge: "ЧЕРНОВИК",
      watermark: "ЧЕРНОВИК",
      seller: "Поставщик",
      buyer: "Покупатель",
      binIin: "БИН/ИИН",
      address: "Адрес",
      phone: "Телефон",
      email: "E-mail",
      contactPerson: "Контактное лицо",
      bankDetails: "Банковские реквизиты поставщика",
      bank: "Банк",
      bik: "БИК",
      iban: "ИИК (IBAN)",
      kbe: "Кбе",
      knp: "КНП",
      vatCertificate: "Свидетельство о постановке на учёт по НДС",
      vatPayerYes: "Плательщик НДС",
      vatPayerNo: "Не является плательщиком НДС",
      issueDate: "Дата выставления",
      dueDate: "Оплатить до",
      currency: "Валюта",
      paymentPurpose: "Назначение платежа",
      purposeDefault: (number) =>
        number ? `Оплата по счёту № ${number}` : "Оплата по счёту",
      columns: {
        num: "№",
        name: "Наименование",
        unit: "Ед. изм.",
        qty: "Кол-во",
        price: "Цена",
        sum: "Сумма",
      },
      subtotal: "Итого по позициям",
      discount: "Скидка",
      discountPercent: (percent) => `Скидка (${percent} %)`,
      vatNone: "Без НДС",
      vatIncluded: (rate) => `В том числе НДС (${rate} %)`,
      vatAdded: (rate) => `НДС (${rate} %)`,
      amountExVat: "Сумма без НДС",
      totalToPay: "Всего к оплате",
      inWords: "Всего к оплате прописью",
      terms: "Условия оплаты",
      note: "Примечание",
      director: "Руководитель",
      signatureHint: "подпись",
      notSpecified: "—",
      itemsCountLine: (count) => `Всего наименований: ${count}`,
      draftNotice:
        "Черновик. Номер не присвоен, документ не является выставленным счётом.",
    },
    ui: {
      dialogTitle: "Формирование документа",
      templateLabel: "Тип документа",
      languageLabel: "Язык документа",
      languageRu: "Русский (RU)",
      languageKk: "Қазақша (KK)",
      orientationLabel: "Ориентация страницы",
      orientationPortrait: "Книжная (A4)",
      orientationLandscape: "Альбомная (A4)",
      settingsLabel: "Настройки отображения",
      optShowLogo: "Фирменный логотип",
      optShowPrices: "Показывать цены",
      optShowTotal: "Показывать итоговую сумму",
      optShowCustomer: "Показывать имя клиента",
      optShowCustomerPhone: "Показывать телефон клиента",
      optShowStatus: "Показывать статус заказа",
      optShowDescriptions: "Показывать описания услуг",
      optShowIncludes: "Показывать состав работ",
      optGroupByType: "Группировать по типу (услуги / продукты)",
      customerNameLabel: "Имя клиента (для шапки КП)",
      customerNamePlaceholder: "Необязательно",
      commentLabel: "Дополнительный комментарий (только для этого PDF)",
      commentPlaceholder: "Примечание, сроки или условия для документа...",
      previewButton: "Предпросмотр",
      refreshPreviewButton: "Обновить предпросмотр",
      downloadButton: "Скачать PDF",
      printButton: "Печать",
      shareButton: "Поделиться",
      openNewTabButton: "Открыть в новой вкладке",
      closeButton: "Закрыть",
      generating: "Формирование PDF...",
      previewPlaceholder:
        "Нажмите «Предпросмотр», чтобы увидеть итоговый PDF, или сразу «Скачать PDF».",
      previewOutdated:
        "Параметры изменились — нажмите «Обновить предпросмотр» или скачайте обновлённый PDF.",
      mobilePreviewHint:
        "На мобильных устройствах откройте PDF в новой вкладке или скачайте файл.",
      kkCatalogNotice:
        "Заголовки и интерфейс документа будут на казахском языке. Названия и описания услуг выводятся в том виде, как они сохранены в базе данных.",
      privacyNotice:
        "Внимание: документ может содержать персональные данные клиента. Передавайте файл только по защищённым внутренним каналам.",
      errorGeneric: "Не удалось сформировать PDF. Попробуйте ещё раз.",
      errorUnauthorized: "Сессия администратора истекла. Войдите снова.",
      errorRateLimited:
        "Слишком много запросов на генерацию PDF. Подождите минуту.",
      errorBusy: "Сервер сейчас формирует другие документы. Повторите через пару секунд.",
      errorNotFound: "Выбранная запись не найдена или была удалена.",
      errorLimitExceeded: "Превышены допустимые ограничения документа.",
      errorForbidden: "Доступ к формированию этого PDF запрещён.",
      printDialogOpenedNotice:
        "Диалог печати браузера открыт. Завершите печать в окне браузера (браузер не подтверждает завершение физической печати).",
      printPopupBlockedNotice:
        "Браузер заблокировал всплывающее окно печати. Откройте PDF в новой вкладке или скачайте файл для печати.",
      printErrorNotice:
        "Не удалось автоматически открыть диалог печати. Откройте PDF в новой вкладке или скачайте файл.",
    },
  },
  kk: {
    brandSubtitle: "Заң компаниясы · Астана",
    pageCounter: (current, total) => `${current} / ${total} бет`,
    internalUseBadge: "ІШКІ ПАЙДАЛАНУ ҮШІН",
    documentDate: "Құжатты жасау күні",
    orderDate: "Тапсырысты рәсімдеу күні",
    orderNumber: "Тапсырыс идентификаторы",
    orderChannel: "Байланыс арнасы",
    orderStatus: "Тапсырыс мәртебесі",
    customer: "Клиент",
    customerPhone: "Клиент телефоны",
    commentTitle: "Түсініктеме",
    notSpecified: "Көрсетілмеген",
    needsClarification: "Нақтылау қажет",
    orderTitle: "Тапсырыс бланкісі",
    orderItemsHeading: "Тапсырыс құрамы",
    quoteTitle: "Коммерциялық ұсыныс",
    quoteIntro:
      "Turan Law Partners компаниясына жүгінгеніңіз үшін рақмет. Төменде компанияның өзекті тарифтеріне сәйкес заң қызметтері мен пакеттерінің алдын ала тізбесі берілген.",
    quotePreparedFor: "Кімге дайындалды",
    quoteIncludes: "Пакет құрамына кіреді",
    quoteFormat: "Формат",
    quoteDuration: "Шамамен мерзім",
    quoteNote:
      "Бұл ұсыныс ақпараттық сипатқа ие. Жұмыстың түпкілікті көлемі мен төлем тәртібі құжаттарды зерделегеннен кейін заңгермен келісіледі.",
    priceListTitle: "Бағалар тізімі",
    priceListActualAsOf: "Өзекті күні",
    priceListNote:
      "Типтік қызмет пакеттерінің базалық тарифтері көрсетілген. Жеке шарттар жағдайды алдын ала бағалаудан кейін анықталады.",
    leadBriefTitle: "Заңгерге арналған клиент сауалнамасы",
    leadBriefConfidentialNote:
      "Құпия. Құжатта дербес деректер бар және тек Turan Law Partners қызметкерлерінің ішкі пайдалануына арналған.",
    leadBriefNoLegalOpinionNote:
      "Деректер бастапқы өтінім кезінде клиенттің сөзінен жиналған және заңдық қорытынды болып табылмайды.",
    leadSections: {
      general: "1. Жалпы ақпарат",
      contacts: "2. Байланыс деректері",
      debt: "3. Қарыз туралы ақпарат",
      creditors: "4. Кредиторлар туралы ақпарат",
      overdue: "5. Мерзімі өткен төлемдер",
      employment: "6. Ресми жұмыс және табыс көзі",
      goal: "7. Клиенттің өтінім мақсаты",
      additional: "8. Қосымша ақпарат",
      managerComment: "9. Менеджер түсініктемесі",
    },
    leadFields: {
      id: "Өтінім идентификаторы",
      createdAt: "Түскен күні",
      source: "Өтінім көзі",
      status: "Өңдеу мәртебесі",
      locale: "Өтінім тілі",
      name: "Клиенттің аты",
      phone: "Телефон",
      message: "Клиент хабарламасы",
    },
    ordersSummaryTitle: "Тапсырыстардың жиынтық тізілімі",
    ordersSummaryCount: "Тапсырыстар саны",
    ordersSummaryActiveTotal: "Белсенді және аяқталған тапсырыстар сомасы",
    ordersSummaryCancelledTotal: "Бас тартылған тапсырыстар сомасы (бөлек)",
    ordersSummaryCancelledNote:
      "Бас тартылған тапсырыстар негізгі қорытындыға кірмейді және бөлек көрсетілген.",
    ordersSummaryNotRevenueNote:
      "Көрсетілген сомалар рәсімделген тапсырыстардың құнын білдіреді және нақты төлем немесе түсімнің растауы емес.",
    columns: {
      num: "№",
      title: "Атауы",
      description: "Сипаттама",
      format: "Формат",
      duration: "Мерзім",
      qty: "Саны",
      price: "Бағасы",
      sum: "Сомасы",
      orderId: "Тапсырыс ID",
      date: "Күні",
      client: "Клиент",
      services: "Қызметтер тізбесі",
      status: "Мәртебесі",
    },
    totals: {
      heading: "Қорытынды құны",
      total: "Барлығы",
      itemsCount: "Позициялар",
      mixedCurrencyNote:
        "Әртүрлі валюталар бойынша сомалар айырбастаусыз бөлек топтастырылған және өзара қосылмайды.",
    },
    orderStatuses: {
      new: "Жаңа",
      processing: "Жұмыста",
      done: "Дайын",
      cancelled: "Бас тартылды",
    },
    orderChannels: {
      whatsapp: "WhatsApp",
      telegram: "Telegram",
    },
    leadStatuses: {
      new: "Жаңа",
      contacted: "Жұмыста",
      done: "Жабық",
    },
    productTypes: {
      service: "Заң қызметтері",
      product: "Цифрлық өнімдер мен жинақтар",
    },
    invoice: {
      title: "Төлемге арналған шот",
      numberLabel: "№",
      dateFrom: "күні",
      draftBadge: "ЖОБА",
      watermark: "ЖОБА",
      seller: "Жеткізуші",
      buyer: "Сатып алушы",
      binIin: "БСН/ЖСН",
      address: "Мекенжайы",
      phone: "Телефон",
      email: "E-mail",
      contactPerson: "Байланыс тұлғасы",
      bankDetails: "Жеткізушінің банк деректемелері",
      bank: "Банк",
      bik: "БСК",
      iban: "ЖСК (IBAN)",
      kbe: "Кбе",
      knp: "ТМК",
      vatCertificate: "ҚҚС бойынша тіркеу куәлігі",
      vatPayerYes: "ҚҚС төлеушісі",
      vatPayerNo: "ҚҚС төлеушісі емес",
      issueDate: "Шот берілген күні",
      dueDate: "Төлем мерзімі",
      currency: "Валюта",
      paymentPurpose: "Төлемнің мақсаты",
      purposeDefault: (number) =>
        number ? `№ ${number} шот бойынша төлем` : "Шот бойынша төлем",
      columns: {
        num: "№",
        name: "Атауы",
        unit: "Өлш. бірлігі",
        qty: "Саны",
        price: "Бағасы",
        sum: "Сомасы",
      },
      subtotal: "Позициялар бойынша барлығы",
      discount: "Жеңілдік",
      discountPercent: (percent) => `Жеңілдік (${percent} %)`,
      vatNone: "ҚҚС-сыз",
      vatIncluded: (rate) => `Оның ішінде ҚҚС (${rate} %)`,
      vatAdded: (rate) => `ҚҚС (${rate} %)`,
      amountExVat: "ҚҚС-сыз сома",
      totalToPay: "Төленуге тиісті барлығы",
      inWords: "Төленуге тиісті сома жазбаша",
      terms: "Төлем шарттары",
      note: "Ескертпе",
      director: "Басшы",
      signatureHint: "қолы",
      notSpecified: "—",
      itemsCountLine: (count) => `Барлық атаулар саны: ${count}`,
      draftNotice:
        "Жоба. Нөмір берілмеген, құжат берілген шот болып табылмайды.",
    },
    ui: {
      dialogTitle: "Құжатты қалыптастыру",
      templateLabel: "Құжат түрі",
      languageLabel: "Құжат тілі",
      languageRu: "Русский (RU)",
      languageKk: "Қазақша (KK)",
      orientationLabel: "Бет бағдары",
      orientationPortrait: "Тік (A4)",
      orientationLandscape: "Көлденең (A4)",
      settingsLabel: "Көрсету параметрлері",
      optShowLogo: "Фирмалық логотип",
      optShowPrices: "Бағаларды көрсету",
      optShowTotal: "Қорытынды соманы көрсету",
      optShowCustomer: "Клиент атын көрсету",
      optShowCustomerPhone: "Клиент телефонын көрсету",
      optShowStatus: "Тапсырыс мәртебесін көрсету",
      optShowDescriptions: "Қызмет сипаттамаларын көрсету",
      optShowIncludes: "Жұмыс құрамын көрсету",
      optGroupByType: "Түрі бойынша топтау (қызметтер / өнімдер)",
      customerNameLabel: "Клиент аты (КҰ тақырыбы үшін)",
      customerNamePlaceholder: "Міндетті емес",
      commentLabel: "Қосымша түсініктеме (тек осы PDF үшін)",
      commentPlaceholder: "Құжатқа арналған ескертпе, мерзім немесе шарттар...",
      previewButton: "Алдын ала қарау",
      refreshPreviewButton: "Алдын ала қарауды жаңарту",
      downloadButton: "PDF жүктеу",
      printButton: "Басып шығару",
      shareButton: "Бөлісу",
      openNewTabButton: "Жаңа қойындыда ашу",
      closeButton: "Жабу",
      generating: "PDF жасалуда...",
      previewPlaceholder:
        "Дайын PDF көру үшін «Алдын ала қарау» немесе бірден «PDF жүктеу» батырмасын басыңыз.",
      previewOutdated:
        "Параметрлер өзгерді — алдын ала қарауды жаңартыңыз немесе жаңартылған PDF жүктеңіз.",
      mobilePreviewHint:
        "Мобильді құрылғыда PDF файлын жаңа қойындыда ашыңыз немесе жүктеп алыңыз.",
      kkCatalogNotice:
        "Құжаттың тақырыптары мен интерфейсі қазақ тілінде болады. Қызмет атаулары мен сипаттамалары дерекқорда сақталған тілде көрсетіледі.",
      privacyNotice:
        "Назар аударыңыз: құжатта клиенттің дербес деректері болуы мүмкін. Файлды тек қорғалған ішкі арналар арқылы жіберіңіз.",
      errorGeneric: "PDF жасау мүмкін болмады. Қайта көріңіз.",
      errorUnauthorized: "Әкімші сессиясы аяқталды. Қайта кіріңіз.",
      errorRateLimited: "PDF жасау сұраулары тым көп. Бір минут күтіңіз.",
      errorBusy: "Сервер басқа құжаттарды жасауда. Бірнеше секундтан кейін қайталаңыз.",
      errorNotFound: "Таңдалған жазба табылмады немесе жойылған.",
      errorLimitExceeded: "Құжат шектеулері асып кетті.",
      errorForbidden: "Бұл PDF құжатын жасауға рұқсат жоқ.",
      printDialogOpenedNotice:
        "Браузердің басып шығару терезесі ашылды. Басып шығаруды браузер терезесінде аяқтаңыз (браузер нақты басып шығару аяқталғанын растамайды).",
      printPopupBlockedNotice:
        "Браузер қалқымалы терезені бұғаттады. Басып шығару үшін PDF файлын жаңа қойындыда ашыңыз немесе жүктеп алыңыз.",
      printErrorNotice:
        "Басып шығару терезесін автоматты түрде ашу мүмкін болмады. PDF файлын жаңа қойындыда ашыңыз немесе жүктеп алыңыз.",
    },
  },
};

export function getPdfDictionary(locale: PdfLocale): PdfDictionary {
  return dictionaries[locale] ?? dictionaries.ru;
}
