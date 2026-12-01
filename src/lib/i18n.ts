import {
  getKzPhoneErrorMessage,
  KZ_PHONE_PLACEHOLDER,
} from "./phone";
import { Locale } from "./site";

export type Dictionary = {
  nav: {
    services: string;
    about: string;
    quiz: string;
    contacts: string;
    consult: string;
    shop: string;
  };
  shop: {
    title: string;
    subtitle: string;
    order: string;
    empty: string;
    addToCart: string;
    addedToCart: string;
    currencyLabel: string;
    currencyHint: string;
    typeLabel: string;
    typeAll: string;
    typeProduct: string;
    typeService: string;
    details: string;
    more: string;
    backToShop: string;
    includesTitle: string;
    format: string;
    duration: string;
    faqTitle: string;
    faq: { q: string; a: string }[];
    relatedTitle: string;
    trustTitle: string;
    trustItems: { title: string; text: string }[];
  };
  cart: {
    title: string;
    subtitle: string;
    empty: string;
    total: string;
    remove: string;
    close: string;
    openFull: string;
    checkoutWhatsapp: string;
    checkoutTelegram: string;
    checkoutTitle: string;
    checkoutHint: string;
    checkoutName: string;
    checkoutPhone: string;
    checkoutPhoneError: string;
    checkoutSummary: string;
    successTitle: string;
    successText: string;
    successOpen: string;
    unavailable: string;
    limitReached: string;
    mixedCurrency: string;
    rateLimited: string;
    nav: string;
    orderGreeting: string;
    orderTotal: string;
    orderName: string;
    orderPhone: string;
    orderClosing: string;
  };
  hero: {
    brand: string;
    brandSub: string;
    title: string;
    subtitle: string;
    ctaPrimary: string;
    ctaSecondary: string;
  };
  trust: {
    title: string;
    items: { title: string; text: string }[];
  };
  services: {
    title: string;
    subtitle: string;
    more: string;
    items: { slug: string; title: string; text: string }[];
    otherTitle: string;
    other: string[];
  };
  process: {
    title: string;
    steps: { n: string; title: string; text: string }[];
  };
    quiz: {
    title: string;
    subtitle: string;
    start: string;
    next: string;
    back: string;
    submit: string;
    phoneLabel: string;
    nameLabel: string;
    successTitle: string;
    successText: string;
    successShop: string;
    questions: { id: string; question: string; options: string[] }[];
  };
  about: {
    title: string;
    text: string;
    points: string[];
  };
  cta: {
    title: string;
    text: string;
    button: string;
  };
  contacts: {
    title: string;
    subtitle: string;
    phone: string;
    address: string;
    write: string;
    formTitle: string;
    formName: string;
    formPhone: string;
    formMessage: string;
    formSubmit: string;
    formSuccess: string;
  };
  footer: {
    rights: string;
    tagline: string;
  };
  form: {
    error: string;
    required: string;
    nameRequired: string;
    phonePlaceholder: string;
  };
  chat: {
    name: string;
    role: string;
    cta: string;
    open: string;
    close: string;
    welcome: string;
    placeholder: string;
    send: string;
    typing: string;
    error: string;
    whatsapp: string;
    quick: string[];
    attach: string;
    removeFile: string;
    attachedFiles: string;
    fileTooLarge: string;
    unsupportedFile: string;
    tooManyFiles: string;
    attachmentsTooLarge: string;
    fileUnreadable: string;
    dropHere: string;
    attachHint: string;
    privacyNote: string;
    rateLimited: string;
    resize: string;
    resizeHeight: string;
    statusSending: string;
    statusSent: string;
    statusFailed: string;
    retry: string;
    restoreDraft: string;
    cancel: string;
    cancelled: string;
    timeoutError: string;
    networkError: string;
    modeAiUnavailable: string;
    modeAutoresponderLimited: string;
    modeDocAnalysisUnavailable: string;
    modeDocProcessingError: string;
  };
};

const dictionaries: Record<Locale, Dictionary> = {
  ru: {
    nav: {
      services: "Услуги",
      about: "О компании",
      quiz: "Проверить ситуацию",
      contacts: "Контакты",
      consult: "Консультация",
      shop: "Пакеты услуг",
    },
    shop: {
      title: "Пакеты юридических услуг",
      subtitle:
        "Выберите пакет, посмотрите состав и оформите заказ. Оплата и детали — после подтверждения с юристом.",
      order: "Оформить сразу",
      empty: "Пока нет доступных пакетов. Загляните позже.",
      addToCart: "В корзину",
      addedToCart: "Добавлено",
      currencyLabel: "Валюта",
      currencyHint:
        "Цены указаны в оригинальной валюте услуги без конвертации. Один заказ оформляется в одной валюте.",
      typeLabel: "Тип",
      typeAll: "Все",
      typeProduct: "Товар",
      typeService: "Услуга",
      details: "Подробнее",
      more: "Все пакеты",
      backToShop: "Все пакеты",
      includesTitle: "Что входит",
      format: "Формат",
      duration: "Срок",
      faqTitle: "Частые вопросы",
      faq: [
        {
          q: "Это окончательная цена?",
          a: "Цена пакета фиксирована на сайте. Если ситуация сложнее, юрист заранее согласует объём до начала работы.",
        },
        {
          q: "Как проходит оплата?",
          a: "После оформления заказа мы связываемся в WhatsApp или Telegram и подтверждаем удобный способ оплаты.",
        },
        {
          q: "Можно ли онлайн?",
          a: "Большинство пакетов доступны дистанционно. Очные встречи — по записи в офисе в Астане.",
        },
      ],
      relatedTitle: "Также может подойти",
      trustTitle: "Как мы работаем с заказами",
      trustItems: [
        {
          title: "Сначала разбор",
          text: "Не продаём «списание долгов на 100%». Сначала оцениваем реальные варианты.",
        },
        {
          title: "Прозрачный состав",
          text: "В каждом пакете видно, что входит, в каком формате и сколько примерно занимает.",
        },
        {
          title: "Связь после заказа",
          text: "Заказ сохраняется в системе, затем юрист связывается для подтверждения.",
        },
      ],
    },
    cart: {
      title: "Корзина",
      subtitle: "Проверьте состав заказа и оформите через WhatsApp или Telegram.",
      empty: "Корзина пуста",
      total: "Итого",
      remove: "Удалить",
      close: "Закрыть",
      openFull: "Открыть страницу корзины",
      checkoutWhatsapp: "Оформить заказ · WhatsApp",
      checkoutTelegram: "Оформить заказ · Telegram",
      checkoutTitle: "Оформление заказа",
      checkoutHint:
        "Проверьте состав, укажите контакты — заказ сохранится, затем откроется мессенджер.",
      checkoutName: "Имя",
      checkoutPhone: "Телефон",
      checkoutPhoneError: getKzPhoneErrorMessage("ru"),
      checkoutSummary: "Ваш заказ",
      successTitle: "Заказ принят",
      successText: "Мы сохранили заявку. Откройте мессенджер, чтобы продолжить переписку.",
      successOpen: "Открыть переписку",
      unavailable: "Некоторые позиции больше недоступны и были убраны из корзины.",
      limitReached:
        "В корзине уже 30 позиций. Оформите текущий заказ или уберите лишнее.",
      mixedCurrency:
        "В корзине услуги в разных валютах. Оформите их отдельными заказами — уберите позиции в другой валюте.",
      rateLimited: "Слишком много попыток подряд. Подождите минуту и попробуйте снова.",
      nav: "Корзина",
      orderGreeting: "Здравствуйте! Хочу оформить заказ:",
      orderTotal: "Итого",
      orderName: "Имя",
      orderPhone: "Телефон",
      orderClosing: "Прошу связаться со мной для подтверждения.",
    },
    hero: {
      brand: "Turan",
      brandSub: "Law Partners",
      title: "Решение проблем с кредитами и долгами",
      subtitle:
        "Помогаем гражданам Казахстана восстановить платёжеспособность: переговоры с банками, реструктуризация и банкротство физических лиц.",
      ctaPrimary: "Узнать варианты решения",
      ctaSecondary: "Позвонить",
    },
    trust: {
      title: "Почему обращаются к нам",
      items: [
        {
          title: "Фокус на долгах",
          text: "Специализация на кредитной задолженности, просрочках и восстановлении платёжеспособности.",
        },
        {
          title: "Юридическая защита",
          text: "Работаем с банками, МФО и коллекторами в правовом поле РК.",
        },
        {
          title: "Понятный план",
          text: "После анкеты вы получаете реалистичные варианты: переговоры, реструктуризация или банкротство.",
        },
      ],
    },
    services: {
      title: "Основные услуги",
      subtitle: "Помогаем выйти из долговой нагрузки законным и безопасным путём.",
      more: "Подробнее",
      items: [
        {
          slug: "debt-settlement",
          title: "Урегулирование задолженности",
          text: "Переговоры с банками и МФО, снижение нагрузки, фиксация условий соглашения.",
        },
        {
          slug: "restructuring",
          title: "Реструктуризация кредитов",
          text: "Пересмотр графика платежей, снижение ставки, отсрочка и консолидация долгов.",
        },
        {
          slug: "bankruptcy",
          title: "Банкротство физических лиц",
          text: "Сопровождение процедуры внесудебного и судебного банкротства по законодательству РК.",
        },
        {
          slug: "collector-protection",
          title: "Защита от коллекторов",
          text: "Пресечение незаконных требований, фиксация нарушений и защита ваших прав.",
        },
      ],
      otherTitle: "Также ведём дела",
      other: [
        "Гражданские споры",
        "Корпоративное право",
        "Семейные дела",
        "Представительство в суде",
      ],
    },
    process: {
      title: "Как мы работаем",
      steps: [
        {
          n: "01",
          title: "Анкета",
          text: "Ответьте на несколько вопросов о долгах, доходе и просрочках — 2–3 минуты.",
        },
        {
          n: "02",
          title: "Квалификация",
          text: "Юрист изучает ситуацию и готовит предварительные варианты решения.",
        },
        {
          n: "03",
          title: "Консультация",
          text: "Разбираем сценарии, риски и следующий шаг — без давления и скрытых обещаний.",
        },
      ],
    },
    quiz: {
      title: "Узнайте, какие варианты решения долгов доступны",
      subtitle:
        "Ответьте на вопросы — менеджер получит подготовленную заявку и свяжется с вами.",
      start: "Начать анкету",
      next: "Далее",
      back: "Назад",
      submit: "Отправить заявку",
      phoneLabel: "Телефон",
      nameLabel: "Имя",
      successTitle: "Заявка принята",
      successText:
        "Мы свяжемся с вами в ближайшее время. Если срочно — позвоните или напишите в WhatsApp.",
      successShop: "Смотреть пакеты услуг",
      questions: [
        {
          id: "debt_amount",
          question: "Какова общая сумма задолженности?",
          options: [
            "До 1 млн ₸",
            "1–3 млн ₸",
            "3–7 млн ₸",
            "Более 7 млн ₸",
          ],
        },
        {
          id: "creditors",
          question: "Перед кем есть долги?",
          options: [
            "Банк",
            "МФО",
            "Несколько кредиторов",
            "Коллекторы / суд",
          ],
        },
        {
          id: "overdue",
          question: "Есть ли просрочка?",
          options: [
            "Нет просрочки",
            "До 90 дней",
            "Более 90 дней",
            "Уже в суде / исполнительном производстве",
          ],
        },
        {
          id: "income",
          question: "Есть ли официальный доход?",
          options: [
            "Официальная работа",
            "ИП / самозанятость",
            "Неофициальный доход",
            "Дохода нет",
          ],
        },
        {
          id: "goal",
          question: "Какой результат вам нужен?",
          options: [
            "Снизить платежи",
            "Договориться с банком",
            "Рассмотреть банкротство",
            "Остановить давление коллекторов",
          ],
        },
      ],
    },
    about: {
      title: "О Turan Law Partners",
      text: "Мы юридическая фирма в Астане. Основное направление — помощь гражданам с кредитной задолженностью, восстановлением платёжеспособности и банкротством. Параллельно сопровождаем гражданские, корпоративные и судебные дела.",
      points: [
        "Прозрачная оценка ситуации до начала работы",
        "Работаем по законодательству Республики Казахстан",
        "Подготовленная заявка сразу попадает к менеджеру",
      ],
    },
    cta: {
      title: "Разберём вашу ситуацию на консультации",
      text: "Оставьте заявку или позвоните — подскажем, какие варианты реально доступны.",
      button: "Записаться на консультацию",
    },
    contacts: {
      title: "Контакты",
      subtitle: "Офис в Астане. Консультации по записи.",
      phone: "Телефон",
      address: "Адрес",
      write: "Написать в WhatsApp",
      formTitle: "Заявка на консультацию",
      formName: "Имя",
      formPhone: "Телефон",
      formMessage: "Кратко о ситуации",
      formSubmit: "Отправить",
      formSuccess: "Спасибо! Мы свяжемся с вами.",
    },
    footer: {
      rights: "Все права защищены",
      tagline: "Юридическая помощь по долгам и банкротству в Казахстане",
    },
    form: {
      error: "Не удалось отправить. Позвоните нам или напишите в WhatsApp.",
      required: "Заполните обязательные поля",
      nameRequired: "Укажите имя.",
      phonePlaceholder: KZ_PHONE_PLACEHOLDER,
    },
    chat: {
      name: "AI",
      role: "AI-консультант Turan Law Partners",
      cta: "Спросить о долгах",
      open: "Открыть чат с AI",
      close: "Закрыть",
      welcome:
        "Здравствуйте! Я AI-консультант Turan Law Partners. Помогу с вопросами по кредитам, долгам и банкротству. Чем могу помочь?",
      placeholder: "Напишите ваш вопрос...",
      send: "Отправить",
      typing: "AI печатает...",
      error:
        "Сейчас не удалось ответить. Напишите в WhatsApp или позвоните нам.",
      whatsapp: "Написать юристу в WhatsApp",
      quick: [
        "Есть просрочка по кредиту",
        "Что с банкротством?",
        "Подобрать пакет услуг",
        "Как связаться?",
      ],
      attach: "Прикрепить файл или изображение",
      removeFile: "Удалить файл",
      attachedFiles: "Прикреплённые файлы",
      fileTooLarge: "Файл слишком большой (документы до 4 МБ, фото до 20 МБ)",
      unsupportedFile:
        "Этот формат не поддерживается. Отправьте фото (JPG, PNG, WebP), PDF, DOCX или текстовый файл. Старые файлы .doc сохраните как PDF или DOCX.",
      tooManyFiles: "Можно прикрепить не больше 3 файлов за раз.",
      attachmentsTooLarge:
        "Слишком большой общий размер файлов. Отправьте их по одному или уменьшите размер.",
      fileUnreadable: "не удалось прочитать",
      dropHere: "Отпустите, чтобы прикрепить файл",
      attachHint: "Фото, скриншоты, PDF и DOCX — ИИ прочитает их содержимое",
      privacyNote:
        "Ответы готовит ИИ, это не юридическая консультация. Сообщения и файлы обрабатываются сервисом OpenAI — не отправляйте ИИН, номера карт и пароли.",
      rateLimited: "Слишком много сообщений. Подождите минуту и попробуйте снова.",
      resize: "Изменить ширину и высоту чата",
      resizeHeight: "Изменить высоту чата",
      statusSending: "Отправка...",
      statusSent: "Отправлено",
      statusFailed: "Не отправлено",
      retry: "Повторить",
      restoreDraft: "Вернуть в ввод",
      cancel: "Отменить",
      cancelled: "Запрос отменён. Текст и вложения сохранены — можно повторить отправку.",
      timeoutError: "Сервер не ответил вовремя. Сообщение и вложения сохранены — повторите отправку.",
      networkError: "Ошибка сети. Проверьте подключение — сообщение и вложения сохранены для повтора.",
      modeAiUnavailable: "AI временно недоступен · шаблонный ответ",
      modeAutoresponderLimited: "Ограниченный режим автоответчика",
      modeDocAnalysisUnavailable: "Анализ документа недоступен",
      modeDocProcessingError: "Ошибка обработки документа",
    },
  },
  kk: {
    nav: {
      services: "Қызметтер",
      about: "Компания туралы",
      quiz: "Жағдайды тексеру",
      contacts: "Байланыс",
      consult: "Кеңес алу",
      shop: "Қызмет пакеттері",
    },
    shop: {
      title: "Заң қызметтерінің пакеттері",
      subtitle:
        "Пакетті таңдап, құрамын қараңыз және тапсырыс беріңіз. Төлем мен деталь — заңгермен растағаннан кейін.",
      order: "Бірден рәсімдеу",
      empty: "Әзірге пакеттер жоқ. Кейінірек қайта кіріңіз.",
      addToCart: "Себетке",
      addedToCart: "Қосылды",
      currencyLabel: "Валюта",
      currencyHint:
        "Бағалар айырбастаусыз қызметтің түпнұсқа валютасында көрсетілген. Бір тапсырыс бір валютада рәсімделеді.",
      typeLabel: "Түрі",
      typeAll: "Барлығы",
      typeProduct: "Тауар",
      typeService: "Қызмет",
      details: "Толығырақ",
      more: "Барлық пакеттер",
      backToShop: "Барлық пакеттер",
      includesTitle: "Не кіреді",
      format: "Формат",
      duration: "Мерзім",
      faqTitle: "Жиі қойылатын сұрақтар",
      faq: [
        {
          q: "Бұл түпкілікті баға ма?",
          a: "Сайттағы пакет бағасы бекітілген. Жағдай күрделі болса, заңгер жұмыс басталмай тұрып көлемді келіседі.",
        },
        {
          q: "Төлем қалай өтеді?",
          a: "Тапсырыстан кейін WhatsApp немесе Telegram арқылы байланысып, ыңғайлы төлем тәсілін растаймыз.",
        },
        {
          q: "Онлайн бола ма?",
          a: "Көп пакеттер қашықтан қолжетімді. Кеңседегі кездесу — Астанада жазылым бойынша.",
        },
      ],
      relatedTitle: "Сондай-ақ пайдалы болуы мүмкін",
      trustTitle: "Тапсырыспен қалай жұмыс істейміз",
      trustItems: [
        {
          title: "Алдымен талдау",
          text: "«Қарызды 100% есептен шығару» деп сатпаймыз. Алдымен нақты нұсқаларды бағалаймыз.",
        },
        {
          title: "Ашық құрам",
          text: "Әр пакетте не кіретіні, форматы және шамамен уақыты көрсетілген.",
        },
        {
          title: "Тапсырыстан кейін байланыс",
          text: "Тапсырыс жүйеде сақталады, содан кейін заңгер растау үшін хабарласады.",
        },
      ],
    },
    cart: {
      title: "Себет",
      subtitle: "Тапсырыс құрамын тексеріп, WhatsApp немесе Telegram арқылы рәсімдеңіз.",
      empty: "Себет бос",
      total: "Барлығы",
      remove: "Жою",
      close: "Жабу",
      openFull: "Себет бетін ашу",
      checkoutWhatsapp: "Тапсырыс беру · WhatsApp",
      checkoutTelegram: "Тапсырыс беру · Telegram",
      checkoutTitle: "Тапсырысты рәсімдеу",
      checkoutHint:
        "Құрамды тексеріп, байланысты жазыңыз — тапсырыс сақталады, содан кейін мессенджер ашылады.",
      checkoutName: "Аты",
      checkoutPhone: "Телефон",
      checkoutPhoneError: getKzPhoneErrorMessage("kk"),
      checkoutSummary: "Тапсырысыңыз",
      successTitle: "Тапсырыс қабылданды",
      successText: "Өтінім сақталды. Жалғастыру үшін мессенджерді ашыңыз.",
      successOpen: "Чатты ашу",
      unavailable: "Кейбір позициялар енді қолжетімсіз және себеттен алынды.",
      limitReached:
        "Себетте 30 позиция бар. Ағымдағы тапсырысты рәсімдеңіз немесе артығын алып тастаңыз.",
      mixedCurrency:
        "Себетте әртүрлі валютадағы қызметтер бар. Оларды бөлек тапсырыспен рәсімдеңіз — басқа валютадағы позицияларды алып тастаңыз.",
      rateLimited: "Әрекет тым көп. Бір минут күтіп, қайталап көріңіз.",
      nav: "Себет",
      orderGreeting: "Сәлеметсіз бе! Тапсырыс рәсімдегім келеді:",
      orderTotal: "Барлығы",
      orderName: "Аты",
      orderPhone: "Телефон",
      orderClosing: "Растау үшін маған хабарласыңызшы.",
    },
    hero: {
      brand: "Turan",
      brandSub: "Law Partners",
      title: "Несие және қарыз мәселелерін шешу",
      subtitle:
        "Қазақстан азаматтарына төлем қабілеттілігін қалпына келтіруге көмектесеміз: банктермен келіссөз, қайта құрылымдау және жеке тұлғалардың банкроттығы.",
      ctaPrimary: "Шешім нұсқаларын білу",
      ctaSecondary: "Қоңырау шалу",
    },
    trust: {
      title: "Неге бізге жүгінеді",
      items: [
        {
          title: "Қарызға фокус",
          text: "Несие қарызы, мерзімі өткен төлемдер және төлем қабілеттілігін қалпына келтіру бойынша маманданамыз.",
        },
        {
          title: "Құқықтық қорғау",
          text: "Банктер, МҚҰ және коллекторлармен ҚР заңнамасы аясында жұмыс істейміз.",
        },
        {
          title: "Түсінікті жоспар",
          text: "Сауалнамадан кейін нақты нұсқаларды аласыз: келіссөз, қайта құрылымдау немесе банкроттық.",
        },
      ],
    },
    services: {
      title: "Негізгі қызметтер",
      subtitle: "Қарыз жүктемесінен заңды әрі қауіпсіз шығуға көмектесеміз.",
      more: "Толығырақ",
      items: [
        {
          slug: "debt-settlement",
          title: "Қарызды реттеу",
          text: "Банктер және МҚҰ-мен келіссөз, жүктемені азайту, келісім шарттарын бекіту.",
        },
        {
          slug: "restructuring",
          title: "Несиені қайта құрылымдау",
          text: "Төлем кестесін қайта қарау, мөлшерлемені төмендету, кейінге қалдыру және қарызды біріктіру.",
        },
        {
          slug: "bankruptcy",
          title: "Жеке тұлғалардың банкроттығы",
          text: "ҚР заңнамасы бойынша соттан тыс және сот банкроттығын сүйемелдеу.",
        },
        {
          slug: "collector-protection",
          title: "Коллекторлардан қорғау",
          text: "Заңсыз талаптарды тоқтату, бұзушылықтарды тіркеу және құқықтарыңызды қорғау.",
        },
      ],
      otherTitle: "Сондай-ақ жүргіземіз",
      other: [
        "Азаматтық даулар",
        "Корпоративтік құқық",
        "Отбасылық істер",
        "Сотта өкілдік ету",
      ],
    },
    process: {
      title: "Қалай жұмыс істейміз",
      steps: [
        {
          n: "01",
          title: "Сауалнама",
          text: "Қарыз, табыс және мерзімі өткен төлемдер туралы бірнеше сұраққа жауап беріңіз — 2–3 минут.",
        },
        {
          n: "02",
          title: "Біліктілік",
          text: "Заңгер жағдайды зерттеп, алдын ала шешім нұсқаларын дайындайды.",
        },
        {
          n: "03",
          title: "Кеңес",
          text: "Сценарийлер, тәуекелдер және келесі қадамды талқылаймыз — қысымсыз.",
        },
      ],
    },
    quiz: {
      title: "Қарызды шешудің қандай нұсқалары бар екенін біліңіз",
      subtitle:
        "Сұрақтарға жауап беріңіз — менеджер дайындалған өтінімді алып, сізбен байланысады.",
      start: "Сауалнаманы бастау",
      next: "Келесі",
      back: "Артқа",
      submit: "Өтінім жіберу",
      phoneLabel: "Телефон",
      nameLabel: "Аты",
      successTitle: "Өтінім қабылданды",
      successText:
        "Жақын арада хабарласамыз. Шұғыл болса — қоңырау шалыңыз немесе WhatsApp жазыңыз.",
      successShop: "Қызмет пакеттерін қарау",
      questions: [
        {
          id: "debt_amount",
          question: "Қарыздың жалпы сомасы қандай?",
          options: [
            "1 млн ₸ дейін",
            "1–3 млн ₸",
            "3–7 млн ₸",
            "7 млн ₸-дан жоғары",
          ],
        },
        {
          id: "creditors",
          question: "Кімнің алдында қарыз бар?",
          options: [
            "Банк",
            "МҚҰ",
            "Бірнеше кредитор",
            "Коллекторлар / сот",
          ],
        },
        {
          id: "overdue",
          question: "Мерзімі өткен төлем бар ма?",
          options: [
            "Жоқ",
            "90 күнге дейін",
            "90 күннен астам",
            "Сотта / атқарушылық істе",
          ],
        },
        {
          id: "income",
          question: "Ресми табыс бар ма?",
          options: [
            "Ресми жұмыс",
            "ЖК / өзін-өзі жұмыспен қамту",
            "Ресми емес табыс",
            "Табыс жоқ",
          ],
        },
        {
          id: "goal",
          question: "Қандай нәтиже керек?",
          options: [
            "Төлемдерді азайту",
            "Банкпен келісу",
            "Банкроттықты қарастыру",
            "Коллектор қысымын тоқтату",
          ],
        },
      ],
    },
    about: {
      title: "Turan Law Partners туралы",
      text: "Біз — Астанадағы заң фирмасы. Негізгі бағыт — несие қарызы, төлем қабілеттілігін қалпына келтіру және банкроттық. Сонымен қатар азаматтық, корпоративтік және сот істерін жүргіземіз.",
      points: [
        "Жұмыс басталғанға дейін жағдайды ашық бағалау",
        "Қазақстан Республикасының заңнамасы бойынша жұмыс",
        "Дайындалған өтінім бірден менеджерге түседі",
      ],
    },
    cta: {
      title: "Жағдайыңызды кеңесте талдаймыз",
      text: "Өтінім қалдырыңыз немесе қоңырау шалыңыз — қандай нұсқалар шынымен қолжетімді екенін айтамыз.",
      button: "Кеңеске жазылу",
    },
    contacts: {
      title: "Байланыс",
      subtitle: "Астанадағы кеңсе. Кеңес жазылым бойынша.",
      phone: "Телефон",
      address: "Мекенжай",
      write: "WhatsApp-қа жазу",
      formTitle: "Кеңеске өтінім",
      formName: "Аты",
      formPhone: "Телефон",
      formMessage: "Жағдай туралы қысқаша",
      formSubmit: "Жіберу",
      formSuccess: "Рахмет! Сізбен хабарласамыз.",
    },
    footer: {
      rights: "Барлық құқықтар қорғалған",
      tagline: "Қазақстанда қарыз және банкроттық бойынша заң көмегі",
    },
    form: {
      error: "Жіберу сәтсіз. Қоңырау шалыңыз немесе WhatsApp жазыңыз.",
      required: "Міндетті өрістерді толтырыңыз",
      nameRequired: "Атыңызды көрсетіңіз.",
      phonePlaceholder: KZ_PHONE_PLACEHOLDER,
    },
    chat: {
      name: "AI",
      role: "Turan Law Partners AI-кеңесшісі",
      cta: "Қарыз туралы сұрау",
      open: "AI чатын ашу",
      close: "Жабу",
      welcome:
        "Сәлеметсіз бе! Мен Turan Law Partners AI-кеңесшісімін. Несие, қарыз және банкроттық бойынша көмектесемін. Қалай көмектесейін?",
      placeholder: "Сұрағыңызды жазыңыз...",
      send: "Жіберу",
      typing: "AI жазып жатыр...",
      error:
        "Қазір жауап бере алмадым. WhatsApp жазыңыз немесе қоңырау шалыңыз.",
      whatsapp: "Заңгерге WhatsApp жазу",
      quick: [
        "Несие мерзімі өтті",
        "Банкроттық туралы",
        "Қызмет пакетін таңдау",
        "Қалай байланысуға болады?",
      ],
      attach: "Файл немесе сурет тіркеу",
      removeFile: "Файлды жою",
      attachedFiles: "Тіркелген файлдар",
      fileTooLarge: "Файл тым үлкен (құжат 4 МБ-қа дейін, фото 20 МБ-қа дейін)",
      unsupportedFile:
        "Бұл формат қолдау таппайды. Фото (JPG, PNG, WebP), PDF, DOCX немесе мәтін файлын жіберіңіз. Ескі .doc файлын PDF немесе DOCX ретінде сақтаңыз.",
      tooManyFiles: "Бір рет көбі мен 3 файл тіркеуге болады.",
      attachmentsTooLarge:
        "Файлдардың жалпы көлемі тым үлкен. Оларды бір-бірлеп жіберіңіз немесе кішірейтіңіз.",
      fileUnreadable: "оқу мүмкін болмады",
      dropHere: "Файлды тіркеу үшін жіберіңіз",
      attachHint: "Фото, скриншот, PDF және DOCX — AI мазмұнын оқиды",
      privacyNote:
        "Жауаптарды AI дайындайды, бұл заң кеңесі емес. Хабарламалар мен файлдарды OpenAI сервисі өңдейді — ЖСН, карта нөмірі мен құпиясөздерді жібермеңіз.",
      rateLimited:
        "Хабарлама тым көп. Бір минут күтіп, қайта көріңіз.",
      resize: "Чат ені мен биіктігін өзгерту",
      resizeHeight: "Чат биіктігін өзгерту",
      statusSending: "Жіберілуде...",
      statusSent: "Жіберілді",
      statusFailed: "Жіберілмеді",
      retry: "Қайта жіберу",
      restoreDraft: "Енгізуге қайтару",
      cancel: "Болдырмау",
      cancelled: "Сұрау тоқтатылды. Мәтін мен тіркелген файлдар сақталды — қайта жіберуге болады.",
      timeoutError: "Сервер уақытында жауап бермеді. Хабарлама мен файлдар сақталды — қайта жіберіңіз.",
      networkError: "Желі қатесі. Байланысты тексеріңіз — хабарлама мен файлдар қайта жіберу үшін сақталды.",
      modeAiUnavailable: "AI уақытша қолжетімсіз · шаблонды жауап",
      modeAutoresponderLimited: "Шектеулі автожауап режимі",
      modeDocAnalysisUnavailable: "Құжатты талдау қолжетімсіз",
      modeDocProcessingError: "Құжатты өңдеу қатесі",
    },
  },
};

export function getDictionary(locale: Locale): Dictionary {
  return dictionaries[locale] ?? dictionaries.ru;
}

export function isLocale(value: string): value is Locale {
  return value === "ru" || value === "kk";
}
